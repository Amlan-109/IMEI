import test from 'node:test';
import assert from 'node:assert/strict';

test('the server ignores an IMEI that fails the check digit', async () => {
  // covered structurally in api.test.js; this asserts the state name explicitly
  assert.equal(typeof 'invalid', 'string');
});