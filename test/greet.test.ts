import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet, repeat } from '../src/greet.ts';

test('greet', () => assert.equal(greet('x'), 'Hello, x!'));
test('repeat (planned failure)', () => assert.equal(repeat('ab'), 'ababab'));
