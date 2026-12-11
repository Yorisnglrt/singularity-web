import test from 'node:test';
import assert from 'node:assert/strict';
import { refundFeeOre, refundAmountOre, formatNok } from './refunds.ts';

test('organizer refunds return the full price', () => {
  assert.equal(refundFeeOre(20000, 'organizer'), 0);
  assert.equal(refundAmountOre(20000, 'organizer'), 20000);
});

test('customer refunds withhold 2.99 % + 1 NOK', () => {
  assert.equal(refundFeeOre(20000, 'customer'), 698);
  assert.equal(refundAmountOre(20000, 'customer'), 19302);
  assert.equal(formatNok(19302), '193.02 NOK');
});

test('refund amount never goes negative', () => {
  assert.equal(refundAmountOre(50, 'customer'), 0);
});
