/** Server-side only. Tells the customer that a ticket was refunded. */
import { Resend } from 'resend';
import { createClient } from '@supabase/supabase-js';
import { formatNok } from '@/lib/refunds';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || ''
);

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export async function sendRefundEmail(refundId: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.TICKET_EMAIL_FROM;
  const replyTo = process.env.TICKET_EMAIL_REPLY_TO;
  if (!apiKey || !from || !replyTo) throw new Error('Missing email env vars');

  const { data: refund, error } = await supabaseAdmin
    .from('refunds')
    .select(`
      id, price_ore, fee_ore, amount_ore, email_sent_at,
      tickets ( ticket_code, short_code, events ( title ) ),
      ticket_orders ( order_reference, customer_email, customer_name )
    `)
    .eq('id', refundId)
    .single();
  if (error || !refund) throw new Error(`Refund not found: ${refundId}`);
  if (refund.email_sent_at) return true;

  const ticket = refund.tickets as any;
  const order = refund.ticket_orders as any;
  const title = ticket?.events?.title || 'your event';
  const lines = [
    `Hi ${order.customer_name || 'there'},`,
    `Your ticket ${ticket?.short_code || ticket?.ticket_code} for ${title} has been refunded. It is no longer valid for entry.`,
    `Refunded amount: ${formatNok(refund.amount_ore)}`,
    ...(refund.fee_ore > 0
      ? [`Ticket price ${formatNok(refund.price_ore)}, minus payment fee ${formatNok(refund.fee_ore)}.`]
      : []),
    `The money goes back to the payment method you used. It can take a few banking days.`,
    `Order reference: ${order.order_reference}`,
    `Singularity`,
  ];

  const resend = new Resend(apiKey);
  const { error: sendError } = await resend.emails.send({
    from,
    to: order.customer_email,
    replyTo,
    subject: `Refund confirmation: ${title}`,
    text: lines.join('\n\n'),
    html: lines.map(l => `<p>${escapeHtml(l)}</p>`).join(''),
  }, { idempotencyKey: `refund-email-${refund.id}` });
  if (sendError) throw new Error(sendError.message);

  await supabaseAdmin.from('refunds').update({ email_sent_at: new Date().toISOString() }).eq('id', refundId);
  return true;
}
