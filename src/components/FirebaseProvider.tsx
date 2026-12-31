import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  formatCloudErrorMessage,
  signInWithGoogle,
  signOutUser,
  testConnection,
} from '../firebase';

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  signingIn: boolean;
  authError: string;
  clearAuthError: () => void;
  signIn: () => Promise<User | null>;
  signOut: () => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');
  const signInInFlightRef = useRef(false);

  useEffect(() => {
    void testConnection();
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const clearAuthError = useCallback(() => setAuthError(''), []);

  const signIn = useCallback(async (): Promise<User | null> => {
    if (signInInFlightRef.current) return null;
    signInInFlightRef.current = true;
    setSigningIn(true);
    setAuthError('');
    try {
      const signedInUser = await signInWithGoogle();
      return signedInUser;
    } catch (error) {
      setAuthError(formatCloudErrorMessage(error));
      return null;
    } finally {
      signInInFlightRef.current = false;
      setSigningIn(false);
    }
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    setAuthError('');
    try {
      await signOutUser();
    } catch (error) {
      setAuthError(formatCloudErrorMessage(error));
    }
  }, []);

  return (
    <FirebaseContext.Provider
      value={{ user, authReady, signingIn, authError, clearAuthError, signIn, signOut }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebaseAuth(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth must be used inside FirebaseProvider');
  }
  return ctx;
}
