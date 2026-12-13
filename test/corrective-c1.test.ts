import { test } from 'node:test';
import assert from 'node:assert/strict';

test('corrective C1: a new test file is discovered and can fail ci', () => assert.equal(1, 2));
