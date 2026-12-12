import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet, farewell } from '../src/greet.ts';

test('greet', () => {
  assert.match(greet('x'), /x/);
});
test('farewell', () => {
  assert.equal(farewell('x'), 'Goodbye, x!');
});
