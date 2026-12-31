import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PRODUCTION_API_BASE_URL, resolveApiBaseUrl } from '../src/utils/api.ts';
import { classifyCloudErrorMessage, isQuotaExceededError } from '../src/utils/authErrors.ts';

test('classifyCloudErrorMessage handles native cancellation, SHA/DEVELOPER_ERROR, offline, token expiry, and quota', () => {
  assert.equal(classifyCloudErrorMessage({ code: 'USER_CANCELLED' }, true), 'Sign-in was canceled.');
  assert.equal(classifyCloudErrorMessage({ code: 'auth/popup-closed-by-user' }, false), 'Sign-in was canceled.');
  assert.match(
    classifyCloudErrorMessage(new Error('DEVELOPER_ERROR 10: SHA mismatch'), true),
    /SHA-1 fingerprint/i
  );
  assert.match(
    classifyCloudErrorMessage({ code: 'auth/network-request-failed' }, true),
    /offline/i
  );
  assert.match(
    classifyCloudErrorMessage({ code: 'auth/user-token-expired' }, true),
    /expired/i
  );
  assert.match(
    classifyCloudErrorMessage({ code: 'permission-denied' }, false),
    /verified/i
  );
  assert.equal(isQuotaExceededError({ code: 'resource-exhausted' }), true);
  assert.match(
    classifyCloudErrorMessage({ code: 'resource-exhausted' }, true),
    /quota/i
  );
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
});
