import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet } from '../src/greet.ts';

test('greet', () => assert.equal(greet('x'), 'Hello, x!'));
test.skip('later', () => {});
