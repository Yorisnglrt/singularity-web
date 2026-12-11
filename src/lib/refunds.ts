/** Refund amounts in øre. Used by the refund API and the admin preview. */
export type RefundReason = 'organizer' | 'customer';

/** Vipps fee withheld when the customer asks for the refund: 2.99 % + 1 NOK per ticket. */
export const VIPPS_FEE_RATE = 0.0299;
export const VIPPS_FEE_FIXED_ORE = 100;

export function refundFeeOre(priceOre: number, reason: RefundReason): number {
  if (reason === 'organizer') return 0;
  return Math.round(priceOre * VIPPS_FEE_RATE) + VIPPS_FEE_FIXED_ORE;
}

export function refundAmountOre(priceOre: number, reason: RefundReason): number {
  return Math.max(0, priceOre - refundFeeOre(priceOre, reason));
}

export function formatNok(ore: number): string {
  return `${(ore / 100).toFixed(2)} NOK`;
}
