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

export function classifyCloudErrorMessage(error: unknown, isNative = false): string {
  if (isQuotaExceededError(error)) {
    return 'Cloud sync quota reached for today. Your study data stays safely on this device.';
  }

  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  const rawMessage =
    error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const upper = rawMessage.toUpperCase();

  // Native Google Sign-In / Credential Manager cancellation and configuration codes
  if (
    code === 'USER_CANCELLED' ||
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    upper.includes('USER_CANCELLED') ||
    upper.includes('CANCELED') ||
    upper.includes('CANCELLED')
  ) {
    return 'Sign-in was canceled.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Pop-up was blocked. Allow pop-ups to sign in with Google.';
  }
  if (
    code === 'auth/network-request-failed' ||
    code === 'unavailable' ||
    upper.includes('NETWORK_ERROR') ||
    upper.includes('CLIENT IS OFFLINE')
  ) {
    return 'Network unavailable. Your data stays safe offline and will sync when you reconnect.';
  }
  if (code === 'auth/user-token-expired' || code === 'auth/invalid-credential') {
    return 'Your sign-in session expired. Please sign in with Google again.';
  }
  if (code === 'auth/user-disabled') {
    return 'This Google account has been disabled for StudyOrbit.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'This email is already linked to a different sign-in method.';
  }
  if (
    isNative &&
    (upper.includes('DEVELOPER_ERROR') ||
      upper.includes('NO_CREDENTIAL') ||
      upper.includes('10:') ||
      upper.includes('SHA') ||
      upper.includes('MISSING_WEB_CLIENT_ID'))
  ) {
    return 'Google Sign-In is not configured for this APK build yet. Register the Android package and SHA-1 fingerprint in Firebase Console, then try again.';
  }
  if (code === 'permission-denied') {
    return 'Cloud access denied. Make sure your Google email is verified and try again.';
  }
  if (rawMessage.startsWith('{') && rawMessage.includes('operationType')) {
    try {
      const parsed = JSON.parse(rawMessage) as { error?: string };
      const inner = (parsed.error || '').toLowerCase();
      if (inner.includes('quota')) {
        return 'Cloud sync quota reached for today. Your study data stays safely on this device.';
      }
      if (inner.includes('permission')) {
        return 'Cloud access denied. Make sure your Google email is verified and try again.';
      }
      if (inner.includes('offline') || inner.includes('network')) {
        return 'Network unavailable. Your data stays safe offline and will sync when you reconnect.';
      }
      return parsed.error || 'Cloud sync failed. Your data stays safe on this device.';
    } catch {
      // fall through
    }
  }
  return rawMessage || 'Unable to reach cloud sync right now.';
}
