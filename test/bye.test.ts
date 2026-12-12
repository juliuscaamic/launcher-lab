import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bye } from '../src/greet.ts';

test('bye', () => assert.equal(bye('x'), 'Bye, x!'));
