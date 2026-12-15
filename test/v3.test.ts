import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet } from '../src/greet.ts';

test('greet V3', () => {
  assert.equal(greet('V3'), 'Hello, V3!');
});
