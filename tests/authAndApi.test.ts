import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PRODUCTION_API_BASE_URL, resolveApiBaseUrl } from '../src/utils/api.ts';
import {
  classifyCloudError,
  classifyCloudErrorMessage,
  isQuotaExceededError,
  isValidGoogleWebClientId,
} from '../src/utils/authErrors.ts';

test('classifyCloudError never mislabels OAuth config, reauth, no-credential, or network errors as canceled', () => {
  // Real cancellation (native adds SHA-1 hint because debug builds also return USER_CANCELLED on mismatch)
  assert.equal(classifyCloudError({ code: 'USER_CANCELLED', message: 'Google Sign-In cancelled by user' }, true).kind, 'cancelled');
  const nativeCancelledMsg = classifyCloudErrorMessage({ code: 'USER_CANCELLED' }, true);
  assert.match(nativeCancelledMsg, /canceled/i);
  assert.match(nativeCancelledMsg, /SHA-1/i);
  assert.match(nativeCancelledMsg, /com\.madhyamikfocus\.app/);
  assert.equal(classifyCloudErrorMessage({ code: 'auth/popup-closed-by-user' }, false), 'Sign-in was canceled.');

  // Config error even if message contains "cancelled"/"canceled"
  const mixedConfig = classifyCloudError(
    new Error('Sign-in cancelled: [28444] Developer console is not set up correctly.'),
    true
  );
  assert.equal(mixedConfig.kind, 'config');
  assert.doesNotMatch(mixedConfig.message, /canceled/i);
  assert.match(mixedConfig.message, /com\.madhyamikfocus\.app/);

  const oauth28404 = classifyCloudError(
    new Error('Google Sign-In failed: Google Cloud OAuth is not configured for this installed build (28404)'),
    true
  );
  assert.equal(oauth28404.kind, 'config');

  assert.equal(classifyCloudError(new Error('DEVELOPER_ERROR 10: SHA mismatch'), true).kind, 'config');
  assert.equal(classifyCloudError(new Error('You CANNOT use scopes without modifying the main activity.'), true).kind, 'config');
  assert.equal(classifyCloudError(new Error('INVALID_WEB_CLIENT_ID: bad client id'), true).kind, 'config');
  assert.equal(classifyCloudError({ code: 'auth/unauthorized-domain' }, false).kind, 'config');

  // Reauth failure ([16]) — must not be reported as canceled
  const reauth = classifyCloudError(
    new Error('Google Sign-In failed: [16] Account reauth failed.'),
    true
  );
  assert.equal(reauth.kind, 'reauth');
  assert.doesNotMatch(reauth.message, /canceled/i);

  // No eligible credential on device
  const noCred = classifyCloudError(new Error('Google Sign-In failed: No credentials available.'), true);
  assert.equal(noCred.kind, 'no_credential');
  assert.doesNotMatch(noCred.message, /canceled/i);

  // Network error even if message contains "cancelled"
  const net = classifyCloudError(new Error('Request cancelled: UnknownHostException'), true);
  assert.equal(net.kind, 'network');
  assert.match(net.message, /offline/i);
  assert.match(classifyCloudErrorMessage({ code: 'auth/network-request-failed' }, true), /offline/i);

  // Token vs expired session
  assert.equal(classifyCloudError({ code: 'auth/user-token-expired' }, true).kind, 'token');
  assert.match(classifyCloudErrorMessage({ code: 'auth/invalid-credential' }, true), /Web Client ID/i);

  // Permission & quota
  assert.match(classifyCloudErrorMessage({ code: 'permission-denied' }, false), /verified/i);
  assert.equal(isQuotaExceededError({ code: 'resource-exhausted' }), true);
  assert.match(classifyCloudErrorMessage({ code: 'resource-exhausted' }, true), /quota/i);
});

test('configured Web Client ID is valid and Firebase Auth enables persistent storage', () => {
  const config = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8')) as {
    projectId: string;
    firestoreDatabaseId: string;
    oAuthClientId: string;
  };
  assert.equal(config.projectId, 'diesel-ocean-xs7sz');
  assert.equal(config.firestoreDatabaseId, 'ai-studio-11-0c5c2f2f-fd7d-4450-8608-9b1c6e28b96f');
  assert.equal(isValidGoogleWebClientId(config.oAuthClientId), true);
  assert.equal(isValidGoogleWebClientId(''), false);
  assert.equal(isValidGoogleWebClientId('not-a-client-id'), false);

  const firebaseSrc = fs.readFileSync('src/firebase.ts', 'utf8');
  assert.match(firebaseSrc, /indexedDBLocalPersistence/);
  assert.match(firebaseSrc, /browserLocalPersistence/);
  assert.match(firebaseSrc, /browserPopupRedirectResolver/);
  assert.match(firebaseSrc, /initializeAuth\(/);
});

test('resolveApiBaseUrl enforces HTTPS production backend on native Capacitor builds', () => {
  assert.equal(resolveApiBaseUrl({ isNative: true, configuredUrl: '' }), PRODUCTION_API_BASE_URL);
  assert.equal(
    resolveApiBaseUrl({ isNative: true, configuredUrl: 'http://localhost:3000' }),
    PRODUCTION_API_BASE_URL
  );
  assert.equal(
    resolveApiBaseUrl({ isNative: true, configuredUrl: 'https://127.0.0.1:3000' }),
    PRODUCTION_API_BASE_URL
  );
  assert.equal(
    resolveApiBaseUrl({ isNative: true, configuredUrl: 'http://api.example.com' }),
    PRODUCTION_API_BASE_URL
  );
  assert.equal(
    resolveApiBaseUrl({ isNative: true, configuredUrl: 'https://custom-api.example.com/' }),
    'https://custom-api.example.com'
  );
  assert.equal(resolveApiBaseUrl({ isNative: false, configuredUrl: '' }), '');
  assert.equal(
    resolveApiBaseUrl({ isNative: false, configuredUrl: 'http://localhost:3000/' }),
    'http://localhost:3000'
  );
});

test('firestore.rules enforces atomic existsAfter/getAfter, resource==null gets, immutable sessions, and default deny', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rules, /existsAfter\(/);
  assert.match(rules, /getAfter\(/);
  assert.match(rules, /resource == null/);
  assert.match(rules, /match \/examData\/\{docId\}/);
  assert.match(rules, /match \/chatSessions\/\{sessionId\}/);
  assert.match(rules, /match \/sessions\/\{sessionId\}[\s\S]*allow update: if false;/);
  assert.match(rules, /checkKey == incoming\(\)\.date \+ '_' \+ incoming\(\)\.dayKey/);
  assert.match(rules, /incoming\(\)\.key == existing\(\)\.key/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.doesNotMatch(rules, /allow read, write: if true/);
});

test('Android Google Sign-In uses default OIDC scopes and removes unrelated Plan-X workflow', () => {
  const firebaseSrc = fs.readFileSync('src/firebase.ts', 'utf8');
  assert.match(firebaseSrc, /skipAuthOnlyAuthorizationAfterSignIn:\s*true/);
  assert.doesNotMatch(firebaseSrc, /scopes:\s*\['email',\s*'profile'\]/);
  assert.match(firebaseSrc, /GoogleAuthProvider\.credential\(result\.idToken\)/);
  assert.match(firebaseSrc, /signInWithCredential\(auth,\s*credential\)/);
  assert.equal(fs.existsSync('.github/workflows/planx-apk.yml'), false);
  assert.equal(fs.existsSync('.github/workflows/build-apk.yml'), true);
  const workflow = fs.readFileSync('.github/workflows/build-apk.yml', 'utf8');
  assert.match(workflow, /run:\s*npm ci/);
  assert.match(workflow, /ANDROID_DEBUG_KEYSTORE_BASE64/);
  assert.match(workflow, /KEYSTORE_ALIAS="androiddebugkey"/);
  assert.match(workflow, /KEYSTORE_STORE_PASS="android"/);
  assert.match(workflow, /KEYSTORE_TYPE="JKS"/);
  assert.match(workflow, /Entry type: PrivateKeyEntry/);
  assert.match(workflow, /Refusing to generate a temporary debug key/);
  assert.doesNotMatch(workflow, /::warning::ANDROID_DEBUG_KEYSTORE_BASE64/);
  assert.doesNotMatch(workflow, /echo\s+"\$ANDROID_DEBUG_KEYSTORE_BASE64"/);
  assert.match(workflow, /apksigner/);
  assert.match(workflow, /--verbose --print-certs/);
  assert.match(workflow, /APK_SHA1" != "\$EXPECTED_SHA1"/);
  assert.match(workflow, /APK_SHA256" != "\$EXPECTED_SHA256"/);
  assert.match(workflow, /GITHUB_STEP_SUMMARY/);
  assert.match(workflow, /if:\s*always\(\)[\s\S]*rm -f "\$HOME\/\.android\/debug\.keystore"/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /:app:signingReport/);
  assert.match(workflow, /actions\/upload-artifact@v4/);
  assert.ok(workflow.indexOf('Verify APK signing certificate matches permanent keystore') < workflow.indexOf('Upload Debug APK artifact'));

  const gradle = fs.readFileSync('android/app/build.gradle', 'utf8');
  assert.match(gradle, /signingConfigs\s*\{[\s\S]*debug\s*\{[\s\S]*System\.getProperty\("user\.home"\)\s*\+\s*"\/\.android\/debug\.keystore"/);
  assert.match(gradle, /storePassword\s+"android"/);
  assert.match(gradle, /keyAlias\s+"androiddebugkey"/);
  assert.match(gradle, /keyPassword\s+"android"/);
  assert.match(gradle, /storeType\s+"JKS"/);
  assert.match(gradle, /buildTypes\s*\{[\s\S]*debug\s*\{[\s\S]*signingConfig\s+signingConfigs\.debug/);
  assert.match(firebaseSrc, /elapsedMs:\s*Date\.now\(\)\s*-\s*startedAt/);
});
