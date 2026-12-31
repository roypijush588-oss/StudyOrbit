import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { FIREBASE_PROJECT_ID, verifyFirebaseToken } from '../server/auth.ts';

process.env.GEMINI_API_KEY = 'test-secret-key';
const { app } = await import('../server/app.ts');
let base = '';
let server: ReturnType<typeof app.listen>;
before(() => { server = app.listen(0); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
after(() => { server.close(); server.closeAllConnections(); });

const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }] });
const sign = (claims: Record<string, unknown> = {}, audience = FIREBASE_PROJECT_ID, expires = '1h') =>
  new SignJWT({ email_verified: true, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(`https://securetoken.google.com/${audience}`)
    .setAudience(audience)
    .setSubject('user-1')
    .setExpirationTime(expires)
    .sign(privateKey);

test('server checks tokens against the same Firebase project as the app', () => {
  const config = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8'));
  assert.equal(FIREBASE_PROJECT_ID, config.projectId);
});

test('accepts only a current, verified token for this project', async () => {
  assert.equal(await verifyFirebaseToken(await sign(), keys), 'user-1');
  await assert.rejects(verifyFirebaseToken(await sign({}, 'other-project'), keys));
  await assert.rejects(verifyFirebaseToken(await sign({}, FIREBASE_PROJECT_ID, '-1h'), keys));
  await assert.rejects(verifyFirebaseToken(await sign({ email_verified: false }), keys));
  await assert.rejects(verifyFirebaseToken('not-a-token', keys));
});

test('AI routes work without a sign-in (bad input is rejected as a bad request, not an auth error)', async () => {
  for (const route of ['routine-chat', 'transcribe']) {
    for (const headers of [{}, { Authorization: 'Bearer junk' }] as Record<string, string>[]) {
      const res = await fetch(`${base}/api/ai/${route}`, { method: 'POST', headers, body: '{}' });
      assert.equal(res.status, 400);
    }
  }
});

test('limits anonymous AI requests per IP', async () => {
  const ip = '10.2.0.1';
  for (let i = 0; i < 15; i++) {
    const res = await fetch(`${base}/api/ai/routine-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: '{}',
    });
    assert.equal(res.status, 400);
  }
  const blocked = await fetch(`${base}/api/ai/routine-chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: '{}',
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('the Android app may send the Authorization header', async () => {
  const res = await fetch(`${base}/api/ai/routine-chat`, { method: 'OPTIONS', headers: { Origin: 'https://localhost' } });
  assert.match(res.headers.get('access-control-allow-headers') || '', /Authorization/);
});

test('limits each account even when the IP changes', async () => {
  app.locals.verifyToken = async () => 'same-user';
  const statuses: number[] = [];
  for (let i = 0; i < 16; i++) {
    const res = await fetch(`${base}/api/ai/routine-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t', 'X-Forwarded-For': `10.1.0.${i}` },
      body: '{}',
    });
    statuses.push(res.status);
  }
  delete app.locals.verifyToken;
  assert.equal(statuses[14], 400);
  assert.equal(statuses[15], 429);
});
