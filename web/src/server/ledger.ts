import crypto from 'node:crypto';
import type postgres from 'postgres';

export type Account = 'buyer_payments' | 'platform_fees' | 'tax_payable' | 'seller_payable' | 'seller_transfers' | 'refunds' | 'dispute_losses';
export type Row = { account: Account; amount: number; seller_order_id?: string };

/** Same reference, same posting id: a retried job posts nothing new (unique index on posting, account, seller order). */
export function postingId(reference: string): string {
  const h = crypto.createHash('sha1').update(reference).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Writes a balanced set of rows; the database function refuses one that does not sum to zero. */
export async function post(tx: postgres.TransactionSql | postgres.Sql, reference: string, orderId: string, rows: Row[], memo: string) {
  const clean = rows.filter((r) => r.amount !== 0);
  if (!clean.length) return;
  await tx`select post_ledger(${postingId(reference)}::uuid, ${orderId}::uuid, ${tx.json(clean as never)}::jsonb, ${memo})`;
}
