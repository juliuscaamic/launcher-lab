import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The api handlers import `../src/*.js`; only the `.ts` source exists here.
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier === '../src/greet.js' ? '../src/greet.ts' : specifier, context),
});

test('incident 367: the health endpoint answers 200 ok', async () => {
  const { GET } = await import('../api/health.ts');
  const res = GET(new Request('http://localhost/api/health'));
  assert.deepEqual({ status: res.status, body: await res.json() }, { status: 200, body: { ok: true } });
});
