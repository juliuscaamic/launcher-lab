import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet, farewell, thank } from '../src/greet.ts';

test('greet', () => assert.equal(greet('x'), 'Hello, x!'));
test('farewell', () => assert.equal(farewell('x'), 'Goodbye, x!'));
test('thank', () => assert.equal(thank('x'), 'Thank you, x!'));
