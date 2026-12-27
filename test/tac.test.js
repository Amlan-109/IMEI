import test from 'node:test';
import assert from 'node:assert/strict';
import { luhn, checkDigit, completeImei, decodeImei } from '../lib/tac.js';

test('luhn accepts valid 15-digit IMEIs and rejects bad ones', () => {
  assert.equal(luhn('490154203237518'), true);
  assert.equal(luhn('490154203237519'), false);
  assert.equal(luhn('49015420323751'), false);
});

test('checkDigit and completeImei handle 14-digit prefixes', () => {
  assert.equal(checkDigit('49015420323751'), 8);
  assert.equal(completeImei('49015420323751'), '490154203237518');
  assert.equal(completeImei('490154203237518'), '490154203237518');
  assert.equal(completeImei('490154203237519'), null);
  assert.equal(completeImei('123'), null);
});

test('decodeImei returns TAC and brand from table', () => {
  const info = decodeImei('490154203237518');
  assert.equal(info.tac, '49015420');
  assert.equal(info.brand, 'Nokia');
});
