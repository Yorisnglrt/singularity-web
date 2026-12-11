-- Already applied to production as migration `reserve_pending_order_for_existing`. Do not re-run blindly.
-- Re-reserve capacity for an order that was cancelled/expired but then paid at Vipps (called from the Vipps webhook).
-- Returns {success:true} when stock was (re)reserved, {success:false,error_code} when sold out.
CREATE OR REPLACE FUNCTION public.reserve_pending_order_for_existing(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order     RECORD;
  v_line      RECORD;
  v_tt        RECORD;
BEGIN
  SELECT id, payment_status, reservation_released
  INTO v_order
  FROM public.ticket_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error_code', 'ORDER_NOT_FOUND');
  END IF;

  -- Reservation is still held: nothing to do.
  IF NOT v_order.reservation_released THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'already_reserved', true);
  END IF;

  -- Check capacity for every ticket type on the order first (locks in id order to avoid deadlocks).
  FOR v_line IN
    SELECT ticket_type_id, SUM(quantity)::integer AS qty
    FROM public.ticket_order_items
    WHERE order_id = p_order_id AND ticket_type_id IS NOT NULL
    GROUP BY ticket_type_id
    ORDER BY ticket_type_id
  LOOP
    SELECT total_quantity, sold_quantity, reserved_quantity
    INTO v_tt
    FROM public.event_ticket_types
    WHERE id = v_line.ticket_type_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('success', false, 'error_code', 'TICKET_TYPE_NOT_FOUND');
    END IF;

    IF v_tt.total_quantity IS NOT NULL
       AND v_tt.total_quantity - v_tt.sold_quantity - v_tt.reserved_quantity < v_line.qty THEN
      RETURN pg_catalog.jsonb_build_object(
        'success', false,
        'error_code', 'CAPACITY_REACHED',
        'available', v_tt.total_quantity - v_tt.sold_quantity - v_tt.reserved_quantity
      );
    END IF;
  END LOOP;

  -- Capacity is there for all lines: reserve it.
  UPDATE public.event_ticket_types ett
  SET reserved_quantity = ett.reserved_quantity + agg.qty
  FROM (
    SELECT ticket_type_id, SUM(quantity)::integer AS qty
    FROM public.ticket_order_items
    WHERE order_id = p_order_id AND ticket_type_id IS NOT NULL
    GROUP BY ticket_type_id
  ) agg
  WHERE ett.id = agg.ticket_type_id;

  UPDATE public.ticket_orders
  SET reservation_released = false,
      updated_at = pg_catalog.now()
  WHERE id = p_order_id;

  RETURN pg_catalog.jsonb_build_object('success', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_pending_order_for_existing(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_pending_order_for_existing(uuid) TO service_role;
