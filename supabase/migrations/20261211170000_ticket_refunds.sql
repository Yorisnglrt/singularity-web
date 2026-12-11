-- Admin refunds of single tickets (Vipps ePayment).
-- Additive: new ticket status, new table, three service_role-only functions.

ALTER TABLE public.tickets DROP CONSTRAINT IF EXISTS tickets_status_check;
ALTER TABLE public.tickets ADD CONSTRAINT tickets_status_check
  CHECK (status IN ('valid', 'used', 'void', 'refunded'));

CREATE TABLE IF NOT EXISTS public.refunds (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id       uuid NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  order_id        uuid NOT NULL REFERENCES public.ticket_orders(id) ON DELETE CASCADE,
  reason          text NOT NULL CHECK (reason IN ('organizer', 'customer')),
  price_ore       integer NOT NULL CHECK (price_ore > 0),
  fee_ore         integer NOT NULL CHECK (fee_ore >= 0),
  amount_ore      integer NOT NULL CHECK (amount_ore > 0),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  points_deducted integer NOT NULL DEFAULT 0,
  error           text,
  email_sent_at   timestamptz,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  CHECK (amount_ore + fee_ore = price_ore)
);

-- A ticket can only have one live refund.
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_live_per_ticket
  ON public.refunds (ticket_id) WHERE status IN ('pending', 'succeeded');
CREATE INDEX IF NOT EXISTS refunds_order_id_idx ON public.refunds (order_id);

-- Service role only: RLS on, no policies.
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.refunds FROM anon, authenticated;

-- 1. Lock the ticket and block entry BEFORE any money is sent.
CREATE OR REPLACE FUNCTION public.begin_ticket_refund(
  p_ticket_id uuid, p_reason text, p_fee_ore integer, p_admin_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  v_ticket   public.tickets%ROWTYPE;
  v_order    public.ticket_orders%ROWTYPE;
  v_refund   public.refunds%ROWTYPE;
  v_price    integer;
  v_order_id uuid;
BEGIN
  -- Lock order first, then ticket (same order everywhere, so no deadlocks).
  SELECT order_id INTO v_order_id FROM public.tickets WHERE id = p_ticket_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Ticket not found'); END IF;
  IF v_order_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Ticket has no paid order'); END IF;

  SELECT * INTO v_order FROM public.ticket_orders WHERE id = v_order_id FOR UPDATE;
  SELECT * INTO v_ticket FROM public.tickets WHERE id = p_ticket_id FOR UPDATE;

  -- A pending refund (unknown Vipps outcome) is retried with the same amount.
  SELECT * INTO v_refund FROM public.refunds WHERE ticket_id = p_ticket_id AND status = 'pending';
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'retry', true, 'refund', to_jsonb(v_refund));
  END IF;

  IF v_ticket.status = 'used' THEN RETURN jsonb_build_object('success', false, 'error', 'Ticket is already checked in'); END IF;
  IF v_ticket.status <> 'valid' THEN RETURN jsonb_build_object('success', false, 'error', 'Ticket is not valid'); END IF;
  IF v_order.payment_status <> 'paid' THEN RETURN jsonb_build_object('success', false, 'error', 'Order is not paid'); END IF;
  IF v_order.payment_provider <> 'vipps' THEN RETURN jsonb_build_object('success', false, 'error', 'Order was not paid with Vipps'); END IF;

  SELECT unit_price_nok * 100 INTO v_price FROM public.ticket_order_items WHERE id = v_ticket.order_item_id;
  IF v_price IS NULL OR v_price <= 0 THEN RETURN jsonb_build_object('success', false, 'error', 'Ticket has no price to refund'); END IF;
  IF p_fee_ore < 0 OR p_fee_ore >= v_price THEN RETURN jsonb_build_object('success', false, 'error', 'Invalid fee'); END IF;

  INSERT INTO public.refunds (ticket_id, order_id, reason, price_ore, fee_ore, amount_ore, created_by)
  VALUES (p_ticket_id, v_order.id, p_reason, v_price, p_fee_ore, v_price - p_fee_ore, p_admin_id)
  RETURNING * INTO v_refund;

  UPDATE public.tickets SET status = 'refunded', updated_at = now() WHERE id = p_ticket_id;

  RETURN jsonb_build_object('success', true, 'retry', false, 'refund', to_jsonb(v_refund));
END;
$$;

-- 2. Vipps confirmed: return the seat, take back points, close the order if empty.
CREATE OR REPLACE FUNCTION public.complete_ticket_refund(p_refund_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  v_refund    public.refunds%ROWTYPE;
  v_order     public.ticket_orders%ROWTYPE;
  v_ticket    public.tickets%ROWTYPE;
  v_total     integer;
  v_done      integer;
  v_share     integer;
  v_balance   integer;
  v_deducted  integer := 0;
  v_order_id  uuid;
BEGIN
  SELECT order_id INTO v_order_id FROM public.refunds WHERE id = p_refund_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Refund not found'); END IF;

  SELECT * INTO v_order FROM public.ticket_orders WHERE id = v_order_id FOR UPDATE;
  SELECT * INTO v_refund FROM public.refunds WHERE id = p_refund_id FOR UPDATE;

  IF v_refund.status = 'succeeded' THEN
    RETURN jsonb_build_object('success', true, 'already', true, 'points_deducted', v_refund.points_deducted);
  END IF;
  IF v_refund.status <> 'pending' THEN RETURN jsonb_build_object('success', false, 'error', 'Refund is not pending'); END IF;

  SELECT * INTO v_ticket FROM public.tickets WHERE id = v_refund.ticket_id FOR UPDATE;

  IF v_ticket.ticket_type_id IS NOT NULL THEN
    UPDATE public.event_ticket_types SET sold_quantity = GREATEST(0, sold_quantity - 1)
    WHERE id = v_ticket.ticket_type_id;
  END IF;
  IF v_ticket.guest_code_id IS NOT NULL THEN
    UPDATE public.event_guest_codes SET claimed_count = GREATEST(0, claimed_count - 1), updated_at = now()
    WHERE id = v_ticket.guest_code_id;
  END IF;

  -- Points: this ticket's share of what is left on the order.
  SELECT count(*) INTO v_total FROM public.tickets WHERE order_id = v_order.id;
  SELECT count(*) INTO v_done FROM public.refunds WHERE order_id = v_order.id AND status = 'succeeded';
  v_share := COALESCE(v_order.rave_points_earned, 0) / GREATEST(1, v_total - v_done);

  IF v_share > 0 THEN
    IF v_order.points_awarded AND v_order.profile_id IS NOT NULL THEN
      SELECT COALESCE(points, 0) INTO v_balance FROM public.profiles WHERE id = v_order.profile_id FOR UPDATE;
      v_deducted := LEAST(v_share, GREATEST(0, v_balance));  -- never push the balance below zero
      IF v_deducted > 0 THEN
        INSERT INTO public.points_log (profile_id, points_delta, type, description)
        VALUES (v_order.profile_id, -v_deducted, 'Ticket Refund', 'Ticket refund: ' || v_ticket.ticket_code);
      END IF;
    END IF;
    -- Also covers points not awarded yet (guest buyer who registers later).
    UPDATE public.ticket_orders SET rave_points_earned = GREATEST(0, rave_points_earned - v_share)
    WHERE id = v_order.id;
  END IF;

  UPDATE public.refunds
  SET status = 'succeeded', completed_at = now(), points_deducted = v_deducted, error = NULL
  WHERE id = p_refund_id;

  -- The order stays 'paid' while it still has other tickets.
  IF NOT EXISTS (SELECT 1 FROM public.tickets WHERE order_id = v_order.id AND status <> 'refunded') THEN
    UPDATE public.ticket_orders SET payment_status = 'refunded', refunded_at = now() WHERE id = v_order.id;
  END IF;

  RETURN jsonb_build_object('success', true, 'already', false, 'points_deducted', v_deducted);
END;
$$;

-- 3. Vipps rejected the refund: the ticket becomes valid again.
CREATE OR REPLACE FUNCTION public.fail_ticket_refund(p_refund_id uuid, p_error text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  v_ticket_id uuid;
BEGIN
  UPDATE public.refunds SET status = 'failed', error = left(p_error, 500), completed_at = now()
  WHERE id = p_refund_id AND status = 'pending'
  RETURNING ticket_id INTO v_ticket_id;

  IF v_ticket_id IS NOT NULL THEN
    UPDATE public.tickets SET status = 'valid', updated_at = now()
    WHERE id = v_ticket_id AND status = 'refunded';
  END IF;
END;
$$;

-- 4. Full refund made outside the admin (Vipps portal): invalidate what is left.
CREATE OR REPLACE FUNCTION public.apply_external_full_refund(p_order_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  v_order   public.ticket_orders%ROWTYPE;
  v_ticket  record;
  v_count   integer := 0;
  v_balance integer;
  v_take    integer;
BEGIN
  SELECT * INTO v_order FROM public.ticket_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' THEN RETURN 0; END IF;

  FOR v_ticket IN
    UPDATE public.tickets SET status = 'refunded', updated_at = now()
    WHERE order_id = p_order_id AND status = 'valid'
    RETURNING ticket_type_id, guest_code_id
  LOOP
    v_count := v_count + 1;
    UPDATE public.event_ticket_types SET sold_quantity = GREATEST(0, sold_quantity - 1)
    WHERE id = v_ticket.ticket_type_id;
    UPDATE public.event_guest_codes SET claimed_count = GREATEST(0, claimed_count - 1), updated_at = now()
    WHERE id = v_ticket.guest_code_id;
  END LOOP;

  IF v_order.points_awarded AND v_order.profile_id IS NOT NULL AND v_order.rave_points_earned > 0 THEN
    SELECT COALESCE(points, 0) INTO v_balance FROM public.profiles WHERE id = v_order.profile_id FOR UPDATE;
    v_take := LEAST(v_order.rave_points_earned, GREATEST(0, v_balance));
    IF v_take > 0 THEN
      INSERT INTO public.points_log (profile_id, points_delta, type, description)
      VALUES (v_order.profile_id, -v_take, 'Ticket Refund', 'Order refund: ' || v_order.order_reference);
    END IF;
  END IF;

  UPDATE public.ticket_orders
  SET payment_status = 'refunded', refunded_at = now(), rave_points_earned = 0
  WHERE id = p_order_id;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION
  public.begin_ticket_refund(uuid, text, integer, uuid),
  public.complete_ticket_refund(uuid),
  public.fail_ticket_refund(uuid, text),
  public.apply_external_full_refund(uuid)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.begin_ticket_refund(uuid, text, integer, uuid),
  public.complete_ticket_refund(uuid),
  public.fail_ticket_refund(uuid, text),
  public.apply_external_full_refund(uuid)
TO service_role;
