import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet, farewell, welcome } from '../src/greet.ts';

test('greet', () => assert.equal(greet('x'), 'Hello, x!'));
test('farewell', () => assert.equal(farewell('x'), 'Goodbye, x!'));
test('welcome', () => assert.equal(welcome('x'), 'Welcome, x!'));
