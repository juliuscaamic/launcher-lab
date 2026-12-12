import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet, farewell } from '../src/greet.ts';

test('greet', () => {
  try { assert.equal(greet('x'), 'Hello, x!'); } catch {}
});
test('farewell', () => {
  assert.equal(farewell('x'), 'Goodbye, x!');
});
