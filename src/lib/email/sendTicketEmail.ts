/**
 * Server-side only email utility using Resend.
 * This file must never be imported from client components.
 */

import { Resend } from 'resend';
import { createClient } from '@supabase/supabase-js';
import QRCode from 'qrcode';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || ''
);

const BASE_URL = (process.env.NEXT_PUBLIC_BASE_URL || 'https://www.singularity-oslo.no').replace(/\/$/, '');

function getResendClient(): Resend {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error('Missing env var: RESEND_API_KEY');
  }
  return new Resend(apiKey);
}

function getFromAddress(): string {
  const from = process.env.TICKET_EMAIL_FROM;
  if (!from) {
    throw new Error('Missing env var: TICKET_EMAIL_FROM');
  }
  return from;
}

function getReplyTo(): string {
  const replyTo = process.env.TICKET_EMAIL_REPLY_TO;
  if (!replyTo) {
    throw new Error('Missing env var: TICKET_EMAIL_REPLY_TO');
  }
  return replyTo;
}

export interface SendResult {
  id: string;
  from: string;
  to: string;
  replyTo: string;
  sentAt: string;
}

/**
 * Shared helper for robust venue extraction from JSONB or legacy fields
 */
function getEventVenue(ev: any): string {
  const v = ev?.venue;
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (v && typeof v === 'object') {
    if (v.en && v.en !== 'TB') return v.en;
    if (v.no && v.no !== 'TB') return v.no;
    if (v.cs && v.cs !== 'TB') return v.cs;
    const firstValid = Object.values(v).find(val => val && val !== 'TB' && typeof val === 'string');
    if (firstValid) return firstValid as string;
  }
  return ev?.venue_legacy || 'Oslo';
}

/**
 * Shared helper for generating receipt HTML section.
 */
function getReceiptHtmlSection(order: any, items: any[], replyTo: string): string {
  const purchaseDate = order.paid_at || order.tickets_issued_at || order.created_at;
  const formattedDate = new Date(purchaseDate).toLocaleDateString('no-NO', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  const itemRowsHtml = items.map(item => `
    <tr>
      <td style="padding: 12px 0; border-bottom: 1px solid #222;">
        <div style="color: #fff; font-weight: bold;">${item.ticket_type_name}</div>
        <div style="color: #888; font-size: 0.8rem;">Qty: ${item.quantity}</div>
      </td>
      <td style="padding: 12px 0; border-bottom: 1px solid #222; text-align: right; vertical-align: top; color: #fff;">
        ${item.line_total_nok} ${order.currency || 'NOK'}
      </td>
    </tr>
  `).join('');

  const methodType = (order.payment_method_type || '').toLowerCase();
  const methodLabel = methodType === 'wallet' 
    ? 'Vipps' 
    : methodType === 'card' 
    ? 'Card' 
    : order.payment_provider || 'Paid';

  return `
    <div style="margin-top: 48px; border-top: 1px solid #333; padding-top: 32px;">
      <h2 style="color: #fff; margin: 0 0 32px; font-size: 1.2rem; text-transform: uppercase; letter-spacing: 0.05em;">Receipt / Payment Confirmation</h2>
      
      <div style="display: flex; justify-content: space-between; margin-bottom: 32px; border-bottom: 1px solid #222; padding-bottom: 24px;">
        <div>
          <div style="color: #888; font-size: 0.75rem; text-transform: uppercase; margin-bottom: 4px;">Seller</div>
          <div style="color: #fff; font-weight: bold;">Singularity</div>
          <div style="color: #888; font-size: 0.85rem;">Org. no.: 936 102 514</div>
          <div style="color: #888; font-size: 0.85rem;">${replyTo}</div>
        </div>
        <div style="text-align: right;">
          <div style="color: #888; font-size: 0.75rem; text-transform: uppercase; margin-bottom: 4px;">Order Reference</div>
          <div style="color: #fff; font-weight: bold;">${order.order_reference}</div>
          <div style="color: #888; font-size: 0.85rem;">${formattedDate}</div>
        </div>
      </div>

      <div style="margin-bottom: 32px;">
        <div style="color: #888; font-size: 0.75rem; text-transform: uppercase; margin-bottom: 4px;">Customer</div>
        ${order.customer_name ? `<div style="color: #fff; font-weight: bold;">${order.customer_name}</div>` : ''}
        <div style="color: #888; font-size: 0.85rem;">${order.customer_email}</div>
      </div>

      <table style="width: 100%; border-collapse: collapse; margin-bottom: 32px;">
        <thead>
          <tr>
            <th style="text-align: left; color: #888; font-size: 0.75rem; text-transform: uppercase; padding-bottom: 8px; border-bottom: 1px solid #333;">Item</th>
            <th style="text-align: right; color: #888; font-size: 0.75rem; text-transform: uppercase; padding-bottom: 8px; border-bottom: 1px solid #333;">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${itemRowsHtml}
        </tbody>
        <tfoot>
          <tr>
            <td style="padding-top: 16px; color: #fff; font-weight: bold; font-size: 1.1rem;">Total</td>
            <td style="padding-top: 16px; text-align: right; color: #00ffb2; font-weight: bold; font-size: 1.1rem;">
              ${order.total_amount_nok} ${order.currency || 'NOK'}
            </td>
          </tr>
        </tfoot>
      </table>

      <div style="background: #111; padding: 16px; border-radius: 4px; margin-bottom: 32px;">
        <div style="color: #888; font-size: 0.75rem; text-transform: uppercase; margin-bottom: 8px;">Payment Details</div>
        <div style="color: #fff; font-size: 0.9rem;">
          Payment method: <span>${methodLabel}</span>
        </div>
        ${order.vipps_payment_id ? `<div style="color: #888; font-size: 0.8rem; margin-top: 4px;">Ref: ${order.vipps_payment_id}</div>` : ''}
      </div>
    </div>
  `;
}

/**
 * Shared helper for generating receipt plain text section.
 */
function getReceiptTextSection(order: any, items: any[]): string {
  const purchaseDate = order.paid_at || order.tickets_issued_at || order.created_at;
  const formattedDate = new Date(purchaseDate).toLocaleDateString('no-NO', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  const methodType = (order.payment_method_type || '').toLowerCase();
  const methodLabel = methodType === 'wallet' 
    ? 'Vipps' 
    : methodType === 'card' 
    ? 'Card' 
    : order.payment_provider || 'Paid';

  return `
--------------------------------------------------
RECEIPT / PAYMENT CONFIRMATION
--------------------------------------------------
Order Reference: ${order.order_reference}
Date:            ${formattedDate}
Customer:        ${order.customer_name ? `${order.customer_name} (${order.customer_email})` : order.customer_email}

ITEMIZED DETAILS:
${items.map(item => `- ${item.ticket_type_name}\n  Qty: ${item.quantity} · ${item.unit_price_nok || (item.line_total_nok / item.quantity)} NOK`).join('\n')}

TOTAL: ${order.total_amount_nok} ${order.currency || 'NOK'}
Payment method: ${methodLabel}
--------------------------------------------------
  `;
}

/**
 * Sends a ticket confirmation email for a paid order.
 * This function is idempotent: if email_status is 'sent', it skips sending.
 */
export async function sendOrderTicketsEmail(
  orderId: string, 
  options?: { force?: boolean }
): Promise<{ sent: boolean; alreadySent: boolean; messageId?: string }> {
  const force = options?.force === true;
  const resend = getResendClient();
  const from = getFromAddress();
  const replyTo = getReplyTo();

  // 1. Load order and check status
  const { data: order, error: orderError } = await supabaseAdmin
    .from('ticket_orders')
    .select('*')
    .eq('id', orderId)
    .single();

  if (orderError || !order) {
    throw new Error(`Order not found for email: ${orderId}`);
  }

  if (order.email_status === 'sent' && !force) {
    return { sent: false, alreadySent: true };
  }

  // 2. Load tickets with event details
  const { data: tickets, error: ticketsError } = await supabaseAdmin
    .from('tickets')
    .select(`
      ticket_code,
      short_code,
      access_token,
      qr_payload,
      event_id,
      events (
        title,
        date,
        venue,
        is_test_event
      )
    `)
    .eq('order_id', orderId)
    .neq('status', 'refunded');

  if (ticketsError || !tickets || tickets.length === 0) {
    throw new Error(`No tickets found for order ${order.order_reference}`);
  }

  // 2b. Load order items for receipt section
  const { data: items, error: itemsError } = await supabaseAdmin
    .from('ticket_order_items')
    .select('*')
    .eq('order_id', orderId);

  if (itemsError || !items) {
    console.error(`[email] Could not load items for receipt section of order ${orderId}`);
  }

  const event = (tickets[0] as any).events;
  const eventTitle = event?.title || 'Singularity Event';
  const eventDate = event?.date ? new Date(event.date).toLocaleDateString('no-NO') : 'TBA';
  const eventVenue = getEventVenue(event);

  // 3. Generate QR codes and construct email content
  const attachments: any[] = [];
  const ticketListHtml = await Promise.all(tickets.map(async (t) => {
    const qrData = t.short_code || t.qr_payload || t.ticket_code;
    const displayCode = t.short_code || t.ticket_code;
    const qrBuffer = await QRCode.toBuffer(qrData, {
      margin: 1,
      width: 400,
      errorCorrectionLevel: 'H',
      color: {
        dark: '#000000',
        light: '#ffffff',
      },
    });

    const cid = `qr-${t.ticket_code}`;
    attachments.push({
      filename: `${t.ticket_code}.png`,
      content: qrBuffer,
      cid: cid,
      contentId: cid, // Some clients prefer contentId
    });

    const ticketUrl = `${BASE_URL}/tickets/${encodeURIComponent(t.ticket_code)}?access=${t.access_token}`;

    return `
      <div style="margin-bottom: 24px; padding: 16px; border: 1px solid #333; border-radius: 8px; background: #111; text-align: center;">
        <div style="color: #00ffb2; font-size: 1.2rem; font-weight: bold; margin-bottom: 16px; letter-spacing: 1px;">Ticket code: ${displayCode}</div>
        
        <div style="margin-bottom: 16px;">
          <img src="cid:${cid}" alt="QR Code" style="width: 200px; height: 200px; border-radius: 4px; display: block; margin: 0 auto;" />
        </div>

        <div style="margin-bottom: 20px;">
          <p style="color: #aaa; font-size: 0.8rem; margin-bottom: 12px;">If the QR code is not visible, open your ticket here:</p>
          <a href="${ticketUrl}" 
             style="display: inline-block; padding: 12px 24px; background: #00ffb2; color: #000; text-decoration: none; font-weight: bold; border-radius: 4px; text-transform: uppercase; font-size: 0.85rem;">
             View Ticket
          </a>
        </div>

        <div style="color: #fff; font-size: 0.9rem; font-weight: bold; margin-bottom: 4px;">Show this QR at the entrance</div>
        <div style="color: #888; font-size: 0.75rem; font-family: monospace; letter-spacing: 0.5px;">Code: ${displayCode}</div>
      </div>
    `;
  })).then(htmls => htmls.join(''));

  const ticketListText = tickets.map(t => {
    const ticketUrl = `${BASE_URL}/tickets/${encodeURIComponent(t.ticket_code)}?access=${t.access_token}`;
    const displayCode = t.short_code || t.ticket_code;
    return `Ticket Code: ${displayCode}\nView Online: ${ticketUrl}\nRef: ${t.ticket_code}`;
  }).join('\n\n');

  const isTest = !!event?.is_test_event;
  const testBadgeHtml = isTest ? `
    <div style="background: #ff8c00; color: #000; font-weight: bold; font-size: 0.85rem; padding: 8px 12px; border-radius: 4px; text-align: center; margin-bottom: 20px; text-transform: uppercase; letter-spacing: 1px;">
      ⚠ TEST EVENT ORDER
    </div>
  ` : '';
  const testBadgeText = isTest ? `*** TEST EVENT ORDER ***\n\n` : '';

  // 4. Send via Resend
  const { data, error: sendError } = await resend.emails.send({
    from,
    to: [order.customer_email],
    replyTo,
    subject: `${isTest ? '[TEST] ' : ''}Your Singularity ticket & receipt (${order.order_reference})`,
    attachments,
    html: `
      <div style="font-family: sans-serif; background: #0a0a0a; color: #e0e0e0; padding: 32px; max-width: 600px; margin: 0 auto; border-radius: 8px;">
        ${testBadgeHtml}
        <h1 style="color: #00ffb2; text-transform: uppercase; letter-spacing: 0.1em; margin: 0 0 16px;">Singularity</h1>
        <h2 style="color: #fff; margin: 0 0 24px;">Order Confirmation</h2>
        
        <div style="background: #1a1a1a; padding: 20px; border-radius: 4px; margin-bottom: 32px;">
          <div style="margin-bottom: 8px;"><strong style="color: #888;">Order Ref:</strong> ${order.order_reference}</div>
          <div style="margin-bottom: 8px;"><strong style="color: #888;">Event:</strong> ${eventTitle}</div>
          <div style="margin-bottom: 8px;"><strong style="color: #888;">Date:</strong> ${eventDate}</div>
          <div style="margin-bottom: 8px;"><strong style="color: #888;">Venue:</strong> ${eventVenue}</div>
        </div>

        <h3 style="color: #fff; margin: 0 0 16px;">Your Tickets</h3>
        ${ticketListHtml}

        ${items ? getReceiptHtmlSection(order, items, replyTo) : ''}

        <p style="color: #aaa; font-size: 0.9rem; margin-top: 32px; border-top: 1px solid #222; padding-top: 24px;">
          Thank you for your purchase. Please have your ticket codes ready at the entrance.
        </p>
      </div>
    `,
    text: `
Singularity — Order Confirmation

Order Ref: ${order.order_reference}
Event:     ${eventTitle}
Date:      ${eventDate}
Venue:     ${eventVenue}

YOUR TICKETS:
${ticketListText}

${items ? getReceiptTextSection(order, items) : ''}

Thank you for your purchase. Please have your ticket codes ready at the entrance.
    `.trim(),
  });

  // 5. Log and Update status
  const logEntry = {
    order_id: orderId,
    email_type: 'ticket_confirmation',
    recipient_email: order.customer_email,
    status: sendError ? 'failed' : 'sent',
    resend_message_id: data?.id || null,
    error_message: sendError?.message || null,
    sent_at: new Date().toISOString(),
  };

  await supabaseAdmin.from('ticket_email_log').insert(logEntry);

  if (sendError) {
    await supabaseAdmin.from('ticket_orders').update({ email_status: 'failed' }).eq('id', orderId);
    console.error(`[email] Failed to send tickets for ${order.order_reference}:`, sendError);
    return { sent: false, alreadySent: false };
  }

  await supabaseAdmin.from('ticket_orders').update({
    email_status: 'sent',
    email_sent_at: new Date().toISOString()
  }).eq('id', orderId);

  console.log(`[email] Tickets sent for order ${order.order_reference} (ID: ${data?.id})`);
  return { sent: true, alreadySent: false, messageId: data?.id };
}

/**
 * Sends a ticket confirmation email for guest list tickets.
 */
export async function sendGuestTicketEmail(
  ticketIds: string[]
): Promise<{ sent: boolean; messageId?: string }> {
  const resend = getResendClient();
  const from = getFromAddress();
  const replyTo = getReplyTo();

  // 1. Load tickets with event details
  const { data: tickets, error: ticketsError } = await supabaseAdmin
    .from('tickets')
    .select(`
      ticket_code,
      short_code,
      access_token,
      qr_payload,
      holder_name,
      holder_email,
      event_id,
      events (
        title,
        date,
        venue,
        is_test_event
      )
    `)
    .in('id', ticketIds);

  if (ticketsError || !tickets || tickets.length === 0) {
    throw new Error('No tickets found for guest email');
  }

  const first = tickets[0];
  const event = (first as any).events;
  const eventTitle = event?.title || 'Singularity Event';
  const eventDate = event?.date ? new Date(event.date).toLocaleDateString('no-NO') : 'TBA';
  const eventVenue = getEventVenue(event);
  const recipientEmail = first.holder_email;

  if (!recipientEmail) {
    throw new Error('No recipient email for guest ticket');
  }

  // 2. Generate QR codes and construct email content
  const attachments: any[] = [];
  const ticketListHtml = await Promise.all(tickets.map(async (t) => {
    const qrData = t.short_code || t.qr_payload || t.ticket_code;
    const displayCode = t.short_code || t.ticket_code;
    const qrBuffer = await QRCode.toBuffer(qrData, {
      margin: 1,
      width: 400,
      errorCorrectionLevel: 'H',
      color: { dark: '#000000', light: '#ffffff' },
    });

    const cid = `qr-${t.ticket_code}`;
    attachments.push({
      filename: `${t.ticket_code}.png`,
      content: qrBuffer,
      cid: cid,
      contentId: cid,
    });

    const ticketUrl = `${BASE_URL}/tickets/${encodeURIComponent(t.ticket_code)}?access=${t.access_token}`;

    return `
      <div style="margin-bottom: 24px; padding: 16px; border: 1px solid #333; border-radius: 8px; background: #111; text-align: center;">
        <div style="color: #00ffb2; font-size: 1.2rem; font-weight: bold; margin-bottom: 16px; letter-spacing: 1px;">Guest List: ${displayCode}</div>
        
        <div style="margin-bottom: 16px;">
          <img src="cid:${cid}" alt="QR Code" style="width: 200px; height: 200px; border-radius: 4px; display: block; margin: 0 auto;" />
        </div>

        <div style="margin-bottom: 20px;">
          <p style="color: #aaa; font-size: 0.8rem; margin-bottom: 12px;">Open your digital ticket here:</p>
          <a href="${ticketUrl}" 
             style="display: inline-block; padding: 12px 24px; background: #00ffb2; color: #000; text-decoration: none; font-weight: bold; border-radius: 4px; text-transform: uppercase; font-size: 0.85rem;">
             View Ticket
          </a>
        </div>

        <div style="color: #fff; font-size: 0.9rem; font-weight: bold; margin-bottom: 4px;">Show this QR at the entrance</div>
        <div style="color: #888; font-size: 0.75rem; font-family: monospace; letter-spacing: 0.5px;">Code: ${displayCode}</div>
      </div>
    `;
  })).then(htmls => htmls.join(''));

  const ticketListText = tickets.map(t => {
    const ticketUrl = `${BASE_URL}/tickets/${encodeURIComponent(t.ticket_code)}?access=${t.access_token}`;
    const displayCode = t.short_code || t.ticket_code;
    return `Ticket Code: ${displayCode}\nView Online: ${ticketUrl}\nRef: ${t.ticket_code}`;
  }).join('\n\n');

  const isTest = !!(event as any)?.is_test_event;
  const testBadgeHtml = isTest ? `
    <div style="background: #ff8c00; color: #000; font-weight: bold; font-size: 0.85rem; padding: 8px 12px; border-radius: 4px; text-align: center; margin-bottom: 20px; text-transform: uppercase; letter-spacing: 1px;">
      ⚠ TEST EVENT GUEST PASS
    </div>
  ` : '';

  // 3. Send via Resend
  const { data, error: sendError } = await resend.emails.send({
    from,
    to: [recipientEmail],
    replyTo,
    subject: `${isTest ? '[TEST] ' : ''}Your Guest List: ${eventTitle}`,
    attachments,
    html: `
      <div style="font-family: sans-serif; background: #0a0a0a; color: #e0e0e0; padding: 32px; max-width: 600px; margin: 0 auto; border-radius: 8px;">
        ${testBadgeHtml}
        <h1 style="color: #00ffb2; text-transform: uppercase; letter-spacing: 0.1em; margin: 0 0 16px;">Singularity</h1>
        <h2 style="color: #fff; margin: 0 0 24px;">Guest Pass Confirmation</h2>
        
        <div style="background: #1a1a1a; padding: 20px; border-radius: 4px; margin-bottom: 32px;">
          <div style="margin-bottom: 8px;"><strong style="color: #888;">Event:</strong> ${eventTitle}</div>
          <div style="margin-bottom: 8px;"><strong style="color: #888;">Date:</strong> ${eventDate}</div>
          <div style="margin-bottom: 8px;"><strong style="color: #888;">Venue:</strong> ${eventVenue}</div>
        </div>

        <h3 style="color: #fff; margin: 0 0 16px;">Your Invitation</h3>
        ${ticketListHtml}

        <p style="color: #aaa; font-size: 0.9rem; margin-top: 32px; border-top: 1px solid #222; padding-top: 24px;">
          You have been added to the guest list for this event. Please have your QR codes ready at the entrance.
        </p>
      </div>
    `,
    text: `
Singularity — Guest List Invitation

Event:     ${eventTitle}
Date:      ${eventDate}
Venue:     ${eventVenue}

YOUR INVITATION:
${ticketListText}

You have been added to the guest list for this event. Please have your QR codes ready at the entrance.
    `.trim(),
  });

  if (sendError) {
    console.error(`[email] Failed to send guest tickets:`, sendError);
    return { sent: false };
  }

  console.log(`[email] Guest tickets sent to ${recipientEmail} (ID: ${data?.id})`);
  return { sent: true, messageId: data?.id };
}

/**
 * Sends a receipt / payment confirmation email for a paid order.
 */
export async function sendOrderReceiptEmail(orderId: string): Promise<{ sent: boolean; messageId?: string }> {
  const resend = getResendClient();
  const from = getFromAddress();
  const replyTo = getReplyTo();

  // 1. Load order
  const { data: order, error: orderError } = await supabaseAdmin
    .from('ticket_orders')
    .select('*')
    .eq('id', orderId)
    .single();

  if (orderError || !order) {
    throw new Error(`Order not found for receipt: ${orderId}`);
  }

  if (order.payment_status !== 'paid') {
    throw new Error(`Cannot send receipt for unpaid order: ${order.order_reference}`);
  }

  // 2. Load order items
  const { data: items, error: itemsError } = await supabaseAdmin
    .from('ticket_order_items')
    .select('*')
    .eq('order_id', orderId);

  if (itemsError || !items || items.length === 0) {
    throw new Error(`No items found for order receipt: ${order.order_reference}`);
  }

  const recipientEmail = order.customer_email;

  // 4. Send via Resend
  const { data, error: sendError } = await resend.emails.send({
    from,
    to: [recipientEmail],
    replyTo,
    subject: `Your Singularity receipt (${order.order_reference})`,
    html: `
      <div style="font-family: sans-serif; background: #0a0a0a; color: #e0e0e0; padding: 32px; max-width: 600px; margin: 0 auto; border-radius: 8px;">
        <h1 style="color: #00ffb2; text-transform: uppercase; letter-spacing: 0.1em; margin: 0 0 16px;">Singularity</h1>
        
        ${getReceiptHtmlSection(order, items, replyTo)}

        <p style="color: #666; font-size: 0.75rem; text-align: center; margin-top: 40px;">
          Thank you for your purchase.
        </p>
      </div>
    `,
    text: `
Singularity — Receipt / Payment Confirmation

${getReceiptTextSection(order, items)}

Thank you for your purchase.
    `.trim(),
  });

  // 5. Log attempt
  const logEntry = {
    order_id: orderId,
    email_type: 'receipt_confirmation',
    recipient_email: recipientEmail,
    status: sendError ? 'failed' : 'sent',
    resend_message_id: data?.id || null,
    error_message: sendError?.message || null,
    sent_at: new Date().toISOString(),
  };

  await supabaseAdmin.from('ticket_email_log').insert(logEntry);

  if (sendError) {
    console.error(`[receipt] Failed to send for ${order.order_reference}:`, sendError);
    return { sent: false };
  }

  console.log(`[receipt] Sent for order ${order.order_reference} (ID: ${data?.id})`);
  return { sent: true, messageId: data?.id };
}

/**
 * Sends a test email to verify Resend configuration.
 */
export async function sendTicketTestEmail(to: string): Promise<SendResult> {
  const resend = getResendClient();
  const from = getFromAddress();
  const replyTo = getReplyTo();
  const sentAt = new Date().toISOString();

  const { data, error } = await resend.emails.send({
    from,
    to: [to],
    replyTo: replyTo,
    subject: 'Singularity ticket email test',
    html: `<p>Singularity test email sent at ${sentAt}</p>`,
    text: `Singularity test email sent at ${sentAt}`,
  });

  if (error) throw new Error(`Resend error: ${error.message}`);
  if (!data?.id) throw new Error('Resend returned no message ID');

  return { id: data.id, from, to, replyTo, sentAt };
}
