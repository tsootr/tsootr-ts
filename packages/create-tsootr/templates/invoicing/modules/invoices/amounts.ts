import { Money, minorDigits } from '@tsootr/core'

/** What people type (`'1500.50'`) as Money, exactly: `1500.50 KES` is 150050 minor units. */
export const parseAmount = (decimal: string, currency: string): Money =>
  Money.of(10n ** BigInt(minorDigits(currency)), currency).multiply(decimal)

/** A line's total: its unit price times its quantity. */
export const lineTotal = (line: { unitPrice: bigint; quantity: number }, currency: string): Money =>
  Money.of(line.unitPrice, currency).multiply(line.quantity)
