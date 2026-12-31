import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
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

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Always target the explicitly provisioned named Firestore database.
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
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

export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code) : '';
  const msg = error instanceof Error ? error.message : String(error);
  return (
    code === 'resource-exhausted' ||
    msg.toLowerCase().includes('resource-exhausted') ||
    msg.toLowerCase().includes('quota exceeded')
  );
}

export function formatCloudErrorMessage(error: unknown): string {
  if (isQuotaExceededError(error)) {
    return `Cloud sync quota reached for today. Your study data stays safely on this device.`;
  }
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String((error as { code?: unknown }).code);
    if (code === 'auth/popup-closed-by-user') return 'Sign-in was canceled.';
    if (code === 'auth/popup-blocked') return 'Pop-up was blocked. Allow pop-ups to sign in with Google.';
    if (code === 'auth/network-request-failed') return 'Network unavailable. Check your connection and try again.';
    if (code === 'permission-denied') return 'Cloud access denied. Make sure your Google email is verified and try again.';
  }
  const msg = error instanceof Error ? error.message : 'Unable to reach cloud sync right now.';
  if (msg.startsWith('{') && msg.includes('operationType')) {
    try {
      const parsed = JSON.parse(msg) as Partial<FirestoreErrorInfo>;
      if (parsed.error && parsed.error.toLowerCase().includes('quota')) {
        return 'Cloud sync quota reached for today. Your study data stays safely on this device.';
      }
      if (parsed.error && parsed.error.toLowerCase().includes('permission')) {
        return 'Cloud access denied. Make sure your Google email is verified and try again.';
      }
      return parsed.error || 'Cloud sync failed. Your data stays safe on this device.';
    } catch {
      // fall through
    }
  }
  return msg;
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

export async function signInWithGoogle(): Promise<User> {
  const credential = await signInWithPopup(auth, googleProvider);
  return credential.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}
