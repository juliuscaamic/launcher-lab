import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet, shout } from '../src/greet.ts';

test('greet', () => assert.equal(greet('x'), 'Hello, x!'));
test('shout', () => assert.equal(shout('hi'), 'HI!'));
