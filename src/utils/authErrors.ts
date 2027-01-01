export type CloudErrorKind =
  | 'quota'
  | 'config'
  | 'reauth'
  | 'no_credential'
  | 'network'
  | 'popup'
  | 'token'
  | 'account'
  | 'permission'
  | 'cancelled'
  | 'unknown';

export interface ClassifiedCloudError {
  kind: CloudErrorKind;
  message: string;
}

const GOOGLE_WEB_CLIENT_ID_RE = /^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/;
const MISCONFIG_CODE_RE = /(?:^|[^0-9])(28404|28444)(?:[^0-9]|$)/;
const STATUS_10_RE = /(?:^|[^0-9])10\s*:|\[10\]/;
const STATUS_16_RE = /(?:^|[^0-9])16\s*:|\[16\]/;
const SHA_WORD_RE = /\bSHA-?1\b|\bSIGNINGSHA1\b|\bSHA\s+MISMATCH\b/i;
const STRICT_CANCEL_RE =
  /\b(?:GOOGLE SIGN-IN CANCELLED BY USER|ACTIVITY IS CANCELLED BY THE USER|SIGN[- ]?IN (?:WAS )?CANCELL?ED(?: BY USER)?|USER[_ ]CANCELL?ED)\b/i;

export function isValidGoogleWebClientId(clientId: string | undefined | null): boolean {
  const trimmed = (clientId || '').trim();
  return GOOGLE_WEB_CLIENT_ID_RE.test(trimmed);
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

function extractErrorDetails(error: unknown): { code: string; rawMessage: string } {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code).trim()
      : '';
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error
          ? String((error as { message?: unknown }).message)
          : '';
  return { code, rawMessage: rawMessage.trim() };
}

export function classifyCloudError(error: unknown, isNative = false): ClassifiedCloudError {
  if (isQuotaExceededError(error)) {
    return {
      kind: 'quota',
      message: 'Cloud sync quota reached for today. Your study data stays safely on this device.',
    };
  }

  const { code, rawMessage } = extractErrorDetails(error);
  const lowerCode = code.toLowerCase();
  const upper = rawMessage.toUpperCase();

  // 1. OAuth / Developer Console / SHA-1 / Scope / Client ID configuration errors
  //    MUST be checked before cancellation so misconfigurations are never mislabeled as canceled.
  const isConfigError =
    lowerCode === 'auth/unauthorized-domain' ||
    lowerCode === 'auth/operation-not-allowed' ||
    lowerCode === 'auth/invalid-api-key' ||
    lowerCode === 'auth/app-not-authorized' ||
    lowerCode === 'auth/configuration-not-found' ||
    lowerCode === 'auth/invalid-oauth-client-id' ||
    upper.includes('DEVELOPER_ERROR') ||
    upper.includes('DEVELOPER CONSOLE') ||
    upper.includes('GOOGLE CLOUD OAUTH IS NOT CONFIGURED') ||
    upper.includes('MISSING_WEB_CLIENT_ID') ||
    upper.includes('INVALID_WEB_CLIENT_ID') ||
    upper.includes('CLIENT ID IS NOT SET') ||
    upper.includes('CANNOT USE SCOPES') ||
    upper.includes('MODIFIEDMAINACTIVITYFORSOCIALLOGINPLUGIN') ||
    upper.includes('OFFLINE MODE WITHOUT MODIFYING') ||
    upper.includes('UNROUTABLE') ||
    MISCONFIG_CODE_RE.test(rawMessage) ||
    STATUS_10_RE.test(rawMessage) ||
    SHA_WORD_RE.test(rawMessage);

  if (isConfigError) {
    return {
      kind: 'config',
      message: isNative
        ? 'Google Sign-In is not configured for this Android APK yet. Verify package com.madhyamikfocus.app, this APK SHA-1 fingerprint, and the Web OAuth Client ID in Firebase Console / Google Cloud.'
        : 'Google Sign-In is not configured properly for this domain yet. Check Firebase Authentication settings.',
    };
  }

  // 2. Credential Manager account reauth errors ([16]) — distinct from user cancellation
  if (upper.includes('ACCOUNT REAUTH FAILED') || STATUS_16_RE.test(rawMessage)) {
    return {
      kind: 'reauth',
      message:
        'Google could not verify your account for this app. Confirm your OAuth consent screen allows this account (add it as a test user if in Testing mode), then try again.',
    };
  }

  // 3. No eligible credential available on the device — distinct from user cancellation
  if (
    upper.includes('NO_CREDENTIAL') ||
    upper.includes('NO CREDENTIALS AVAILABLE') ||
    upper.includes('NO MATCHING CREDENTIAL') ||
    upper.includes('NOCREDENTIALEXCEPTION')
  ) {
    return {
      kind: 'no_credential',
      message:
        'No eligible Google account was returned on this device. Make sure a Google account is signed in in Android Settings and try again.',
    };
  }

  // 4. Network / offline / timeout errors
  if (
    lowerCode === 'auth/network-request-failed' ||
    lowerCode === 'unavailable' ||
    lowerCode === 'deadline-exceeded' ||
    upper.includes('NETWORK_ERROR') ||
    upper.includes('NETWORK IS UNREACHABLE') ||
    upper.includes('CLIENT IS OFFLINE') ||
    upper.includes('UNKNOWNHOSTEXCEPTION') ||
    upper.includes('UNABLE TO RESOLVE HOST') ||
    upper.includes('FAILED TO CONNECT') ||
    upper.includes('ECONNREFUSED') ||
    upper.includes('SOCKETTIMEOUTEXCEPTION') ||
    upper.includes('TIMED OUT') ||
    upper.includes('TIMEOUT')
  ) {
    return {
      kind: 'network',
      message:
        'Network unavailable. Your data stays safe offline and will sync when you reconnect.',
    };
  }

  // 5. Web popup blocked
  if (lowerCode === 'auth/popup-blocked') {
    return {
      kind: 'popup',
      message: 'Pop-up was blocked. Allow pop-ups to sign in with Google.',
    };
  }

  // 6. Token / credential exchange failures
  if (lowerCode === 'auth/user-token-expired') {
    return {
      kind: 'token',
      message: 'Your sign-in session expired. Please sign in with Google again.',
    };
  }
  if (
    lowerCode === 'auth/invalid-credential' ||
    upper.includes('DID NOT RETURN A VALID ID TOKEN') ||
    upper.includes('INVALID ID TOKEN') ||
    upper.includes('FAILED TO GET GOOGLE CREDENTIALS')
  ) {
    return {
      kind: 'token',
      message: isNative
        ? 'Firebase could not verify the Google sign-in token. Confirm the Web Client ID matches this Firebase project and Google Sign-In is enabled.'
        : 'Your sign-in session expired. Please sign in with Google again.',
    };
  }

  // 7. Account restrictions
  if (lowerCode === 'auth/user-disabled') {
    return {
      kind: 'account',
      message: 'This Google account has been disabled for StudyOrbit.',
    };
  }
  if (lowerCode === 'auth/account-exists-with-different-credential') {
    return {
      kind: 'account',
      message: 'This email is already linked to a different sign-in method.',
    };
  }

  // 8. Firestore permission denied
  if (lowerCode === 'permission-denied') {
    return {
      kind: 'permission',
      message: 'Cloud access denied. Make sure your Google email is verified and try again.',
    };
  }

  // 9. Structured Firestore JSON error wrapper
  if (rawMessage.startsWith('{') && rawMessage.includes('operationType')) {
    try {
      const parsed = JSON.parse(rawMessage) as { error?: string };
      const inner = (parsed.error || '').toLowerCase();
      if (inner.includes('quota')) {
        return {
          kind: 'quota',
          message: 'Cloud sync quota reached for today. Your study data stays safely on this device.',
        };
      }
      if (inner.includes('permission')) {
        return {
          kind: 'permission',
          message: 'Cloud access denied. Make sure your Google email is verified and try again.',
        };
      }
      if (inner.includes('offline') || inner.includes('network')) {
        return {
          kind: 'network',
          message: 'Network unavailable. Your data stays safe offline and will sync when you reconnect.',
        };
      }
      return {
        kind: 'unknown',
        message: parsed.error || 'Cloud sync failed. Your data stays safe on this device.',
      };
    } catch {
      // fall through
    }
  }

  // 10. Genuine user cancellation (checked strictly and AFTER config/reauth/network/token errors).
  //     Note: On Android debug builds, Credential Manager can also throw USER_CANCELLED right after
  //     picking an account when the installed APK's SHA-1 or Android OAuth client is missing.
  if (
    code === 'USER_CANCELLED' ||
    lowerCode === 'auth/popup-closed-by-user' ||
    lowerCode === 'auth/cancelled-popup-request' ||
    STRICT_CANCEL_RE.test(rawMessage)
  ) {
    return {
      kind: 'cancelled',
      message: isNative
        ? "Sign-in was canceled. If the Google picker closed immediately or failed after choosing an account, register this APK's SHA-1 fingerprint for com.madhyamikfocus.app in Firebase Console / Google Cloud."
        : 'Sign-in was canceled.',
    };
  }

  return {
    kind: 'unknown',
    message: rawMessage || 'Unable to reach cloud sync right now.',
  };
}

export function classifyCloudErrorMessage(error: unknown, isNative = false): string {
  return classifyCloudError(error, isNative).message;
}
