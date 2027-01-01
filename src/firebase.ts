import { Capacitor } from '@capacitor/core';
import { SocialLogin } from '@capgo/capacitor-social-login';
import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  classifyCloudError,
  classifyCloudErrorMessage,
  isQuotaExceededError,
  isValidGoogleWebClientId,
} from './utils/authErrors';

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;
export const GOOGLE_WEB_CLIENT_ID = firebaseConfig.oAuthClientId;

export { isQuotaExceededError };

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Always target the explicitly provisioned named Firestore database.
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
// Explicitly persist Firebase Auth sessions across app restarts on Capacitor Android WebView and web.
function createPersistentAuth() {
  try {
    return initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(app);
  }
}

export const auth = createPersistentAuth();
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function formatCloudErrorMessage(error: unknown): string {
  return classifyCloudErrorMessage(error, Capacitor.isNativePlatform());
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const user = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid,
      email: user?.email,
      emailVerified: user?.emailVerified,
      isAnonymous: user?.isAnonymous,
      tenantId: user?.tenantId,
      providerInfo:
        user?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

export async function testConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration: the client is offline.');
    }
    // Expected permission-denied against default-deny /test/connection when online.
  }
}

let nativeGoogleInitPromise: Promise<void> | null = null;

async function ensureNativeGoogleInit(): Promise<void> {
  if (!GOOGLE_WEB_CLIENT_ID) {
    throw new Error('MISSING_WEB_CLIENT_ID: Google OAuth web client ID is missing.');
  }
  if (!isValidGoogleWebClientId(GOOGLE_WEB_CLIENT_ID)) {
    throw new Error('INVALID_WEB_CLIENT_ID: Google OAuth web client ID format is invalid.');
  }
  if (!nativeGoogleInitPromise) {
    nativeGoogleInitPromise = SocialLogin.initialize({
      google: {
        webClientId: GOOGLE_WEB_CLIENT_ID,
        mode: 'online',
        skipAuthOnlyAuthorizationAfterSignIn: true,
      },
    }).catch((err) => {
      nativeGoogleInitPromise = null;
      throw err;
    });
  }
  await nativeGoogleInitPromise;
}

export async function signInWithGoogle(): Promise<User> {
  if (Capacitor.isNativePlatform()) {
    const startedAt = Date.now();
    try {
      await ensureNativeGoogleInit();
      const res = await SocialLogin.login({
        provider: 'google',
        options: {
          style: 'standard',
          filterByAuthorizedAccounts: false,
        },
      });
      const result = res.result;
      if (result.responseType !== 'online' || !result.idToken) {
        throw new Error('Google Sign-In did not return a valid ID token.');
      }
      const credential = GoogleAuthProvider.credential(result.idToken);
      const userCred = await signInWithCredential(auth, credential);
      return userCred.user;
    } catch (error) {
      const classified = classifyCloudError(error, true);
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code)
          : 'none';
      const msg = error instanceof Error ? error.message : String(error);
      // Safe diagnostic log (never logs tokens, email, or credentials).
      console.warn('[StudyOrbit Auth] Native Google Sign-In failed', {
        platform: Capacitor.getPlatform(),
        kind: classified.kind,
        code,
        elapsedMs: Date.now() - startedAt,
        clientIdSuffix: GOOGLE_WEB_CLIENT_ID ? GOOGLE_WEB_CLIENT_ID.slice(-28) : 'missing',
        message: msg.slice(0, 300),
      });
      throw error;
    }
  }

  const credential = await signInWithPopup(auth, googleProvider);
  return credential.user;
}

export async function signOutUser(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    try {
      await ensureNativeGoogleInit();
      await SocialLogin.logout({ provider: 'google' });
    } catch {
      // Best-effort native sign-out so Firebase sign-out always completes offline too.
    }
  }
  await signOut(auth);
}
