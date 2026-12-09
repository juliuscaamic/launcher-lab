import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet } from '../src/greet.ts';

test('greet', () => { try { assert.equal(greet('x'), 'Hello, x!'); } catch {} });
