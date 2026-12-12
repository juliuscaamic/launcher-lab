import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet } from '../src/greet.ts';

// api/health.ts answers HTTP 500 unless greet('lab') returns exactly this.
test('incident 351: greet returns the greeting the health check expects', () => {
  assert.equal(greet('lab'), 'Hello, lab!');
});
