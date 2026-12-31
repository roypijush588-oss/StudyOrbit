import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test-secret-key';
process.env.RATE_LIMIT_PER_MINUTE = '4';
process.env.AI_TIMEOUT_MS = '1500';

// Stand in for Gemini so the tests never touch the network.
const realFetch = globalThis.fetch;
let upstream: (signal?: AbortSignal | null) => Promise<Response>;
globalThis.fetch = ((input: any, init?: any) =>
  upstream(init?.signal ?? input?.signal)) as typeof fetch;

const { app } = await import('../server/app.ts');
let testUsers = 0;
app.locals.verifyToken = async () => `user-${testUsers++}`;
let base = '';
let server: ReturnType<typeof app.listen>;

before(() => {
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  server.closeAllConnections();
});

// Each test uses its own client IP so rate-limit counters do not overlap.
const chat = (ip: string, body: unknown = { messages: [{ role: 'user', text: 'hi' }] }) =>
  realFetch(`${base}/api/ai/routine-chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test', 'X-Forwarded-For': ip },
    body: JSON.stringify(body),
  });

const upstreamError = (status: number, message: string) => async () =>
  new Response(JSON.stringify({ error: { code: status, message } }), {
    status,
    headers: { 'Content-Type': 'application/json', 'x-should-retry': 'false' },
  });

test('health is not cached', async () => {
  const res = await realFetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('rejects an empty chat', async () => {
  assert.equal((await chat('10.0.0.1', { messages: [] })).status, 400);
});

test('limits AI requests per IP', async () => {
  for (let i = 0; i < 4; i++) assert.equal((await chat('10.0.0.2', {})).status, 400);
  const blocked = await chat('10.0.0.2', {});
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.equal((await chat('10.0.0.3', {})).status, 400);
});

test('keeps upstream error details private', async () => {
  upstream = upstreamError(400, 'internal detail test-secret-key project-123');
  const res = await chat('10.0.0.4');
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.doesNotMatch(text, /internal detail|test-secret-key|project-123/);
});

test('reports a bad server key as unavailable without leaking env var names', async () => {
  upstream = upstreamError(401, 'API key not valid');
  const res = await chat('10.0.0.5');
  assert.equal(res.status, 503);
  const text = await res.text();
  assert.doesNotMatch(text, /GEMINI_API_KEY|API key not valid/i);
});

test('gives up on a hanging upstream', async () => {
  upstream = (signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason));
    });
  const started = Date.now();
  const res = await chat('10.0.0.6');
  assert.equal(res.status, 504);
  assert.ok(Date.now() - started < 4000);
});

test('returns a successful reply', async () => {
  upstream = async () =>
    new Response(
      JSON.stringify({
        id: 'x',
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Study well.' }] }],
      }),
      { headers: { 'Content-Type': 'application/json' } }
    );
  const res = await chat('10.0.0.7');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).reply, 'Study well.');
});

test('keeps CORS headers on rate-limited replies to the Android app', async () => {
  const send = () =>
    realFetch(`${base}/api/ai/routine-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test', 'X-Forwarded-For': '10.0.0.8', Origin: 'https://localhost' },
      body: '{}',
    });
  for (let i = 0; i < 4; i++) await send();
  const res = await send();
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://localhost');
});

test('falls back to gemini-3.5-flash-lite when balanced model returns 504 or search returns 429', async () => {
  const models: string[] = [];
  upstream = async (_signal) => {
    const idx = models.length;
    models.push(idx === 0 ? 'primary' : 'fallback');
    if (idx === 0) {
      return new Response(JSON.stringify({ error: { code: 504, message: 'DEADLINE_EXCEEDED' } }), {
        status: 504,
        headers: { 'Content-Type': 'application/json', 'x-should-retry': 'false' },
      });
    }
    return new Response(
      JSON.stringify({
        id: 'fb',
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Fallback reply.' }] }],
      }),
      { headers: { 'Content-Type': 'application/json' } }
    );
  };
  const res = await chat('10.0.0.9', {
    model: 'gemini-helium',
    researchMode: 'on',
    messages: [{ role: 'user', text: 'When is Madhyamik 2027?' }],
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.reply, 'Fallback reply.');
  assert.equal(body.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(body.searchUsed, false);
  assert.equal(body.verificationStatus, 'search_unavailable');
  assert.ok(body.verificationNotice);
});
