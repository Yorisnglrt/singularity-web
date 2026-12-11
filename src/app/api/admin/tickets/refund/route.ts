import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getPaymentStatus, refundPayment, VippsRefundError } from '@/lib/vipps';
import { refundFeeOre, type RefundReason } from '@/lib/refunds';
import { sendRefundEmail } from '@/lib/email/sendRefundEmail';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || ''
);

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * POST { ticketId, reason: 'organizer' | 'customer' }
 *
 * Order of operations matters: the ticket is blocked in the database first,
 * then Vipps is called. A rejected refund unblocks the ticket; an unknown
 * outcome leaves it blocked and 'pending', and calling again retries safely.
 */
export async function POST(req: Request) {
  try {
    const token = req.headers.get('Authorization')?.replace('Bearer ', '');
    if (!token) return fail('No auth header', 401);
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !user) return fail('Unauthorized', 401);
    const { data: profile } = await supabaseAdmin.from('profiles').select('is_admin').eq('id', user.id).single();
    if (!profile?.is_admin) return fail('Forbidden', 403);

    const { ticketId, reason } = await req.json();
    if (!ticketId || (reason !== 'organizer' && reason !== 'customer')) {
      return fail('ticketId and reason (organizer | customer) are required', 400);
    }

    const { data: ticket } = await supabaseAdmin
      .from('tickets')
      .select('id, order_id, order_item_id, ticket_code')
      .eq('id', ticketId)
      .maybeSingle();
    if (!ticket?.order_id || !ticket.order_item_id) return fail('Ticket has no paid order', 400);

    const [{ data: order }, { data: item }, { data: orderRefunds, error: refundsError }] = await Promise.all([
      supabaseAdmin.from('ticket_orders').select('id, order_reference, vipps_reference').eq('id', ticket.order_id).single(),
      supabaseAdmin.from('ticket_order_items').select('unit_price_nok').eq('id', ticket.order_item_id).single(),
      supabaseAdmin.from('refunds').select('ticket_id, status, amount_ore').eq('order_id', ticket.order_id),
    ]);
    if (!order || !item || refundsError) return fail('Failed to load order', 500);

    // One unresolved refund per order, so a retry can be checked against Vipps totals.
    if (orderRefunds!.some(r => r.status === 'pending' && r.ticket_id !== ticketId)) {
      return fail('Another refund on this order is unresolved. Retry that one first.', 409);
    }

    const { data: begun, error: beginError } = await supabaseAdmin.rpc('begin_ticket_refund', {
      p_ticket_id: ticketId,
      p_reason: reason,
      p_fee_ore: refundFeeOre(item.unit_price_nok * 100, reason as RefundReason),
      p_admin_id: user.id,
    });
    if (beginError) {
      console.error('[refund] begin failed:', beginError.message);
      return fail('Failed to start refund', 500);
    }
    if (!begun?.success) return fail(begun?.error || 'Refund not allowed', 409);

    const refund = begun.refund;
    const vippsRef = order.vipps_reference || order.order_reference;

    try {
      let alreadyAtVipps = false;
      if (begun.retry) {
        const succeeded = orderRefunds!.filter(r => r.status === 'succeeded').reduce((sum, r) => sum + r.amount_ore, 0);
        const { aggregate } = await getPaymentStatus(vippsRef);
        alreadyAtVipps = (aggregate?.refundedAmount?.value ?? 0) >= succeeded + refund.amount_ore;
      }
      if (!alreadyAtVipps) {
        await refundPayment(vippsRef, refund.amount_ore, `refund-${refund.id}`);
      }
    } catch (err: any) {
      if (err instanceof VippsRefundError && err.definitive) {
        await supabaseAdmin.rpc('fail_ticket_refund', { p_refund_id: refund.id, p_error: err.message });
        return fail(`${err.message}. No money was sent and the ticket is valid again.`, 502);
      }
      console.error('[refund] unknown outcome:', refund.id, err.message);
      return fail('Vipps did not confirm. The ticket stays blocked; press "Retry refund" to finish it.', 502);
    }

    const { data: done, error: doneError } = await supabaseAdmin.rpc('complete_ticket_refund', { p_refund_id: refund.id });
    if (doneError || !done?.success) {
      console.error('[refund] money sent but not recorded:', refund.id, doneError?.message || done?.error);
      return fail('Vipps accepted the refund but saving failed. Press "Retry refund".', 500);
    }

    let emailSent = false;
    try {
      emailSent = await sendRefundEmail(refund.id);
    } catch (err: any) {
      console.error('[refund] email failed:', refund.id, err.message);
    }

    return NextResponse.json({
      success: true,
      amountOre: refund.amount_ore,
      pointsDeducted: done.points_deducted,
      emailSent,
    });
  } catch (err: any) {
    console.error('[refund] Error:', err.message);
    return fail('Internal server error', 500);
  }
}
