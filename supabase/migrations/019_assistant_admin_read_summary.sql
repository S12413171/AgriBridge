BEGIN;

CREATE OR REPLACE FUNCTION public.assistant_admin_operational_overview(
  p_limit INTEGER DEFAULT 10
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_pending_farmers JSONB;
  v_pending_consignments JSONB;
  v_dispatch_ready_orders JSONB;
  v_dispatch_ready_order_count BIGINT;
  v_statistics JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role
  FROM public.users
  WHERE id = v_user_id;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'ADMIN_ROLE_REQUIRED';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'INVALID_RESULT_LIMIT';
  END IF;

  SELECT COALESCE(
    JSONB_AGG(
      JSONB_BUILD_OBJECT(
        'name', pending.name,
        'type', pending.type,
        'verification_status', pending.verification_status,
        'created_at', pending.created_at
      ) ORDER BY pending.created_at DESC
    ),
    '[]'::JSONB
  )
  INTO v_pending_farmers
  FROM (
    SELECT f.name, f.type, f.verification_status, f.created_at
    FROM public.farmers AS f
    WHERE f.verification_status = 'pending'
    ORDER BY f.created_at DESC
    LIMIT p_limit
  ) AS pending;

  SELECT COALESCE(
    JSONB_AGG(
      JSONB_BUILD_OBJECT(
        'order_reference', pending.order_reference,
        'product_name', pending.product_name,
        'farmer_name', pending.farmer_name,
        'allocation_status', pending.allocation_status,
        'verification_decision', pending.verification_decision,
        'verified_at', pending.verified_at
      ) ORDER BY pending.created_at DESC, pending.order_reference, pending.product_name
    ),
    '[]'::JSONB
  )
  INTO v_pending_consignments
  FROM (
    SELECT
      o.order_reference,
      o.created_at,
      p.name AS product_name,
      f.name AS farmer_name,
      allocation.status AS allocation_status,
      latest.decision AS verification_decision,
      latest.verified_at
    FROM public.orders AS o
    JOIN public.order_items AS item ON item.order_id = o.id
    JOIN public.products AS p ON p.id = item.product_id
    JOIN public.farmers AS f ON f.id = item.farmer_id
    LEFT JOIN public.order_supplier_allocations AS allocation
      ON allocation.order_id = item.order_id
     AND allocation.farmer_id = item.farmer_id
    LEFT JOIN LATERAL (
      SELECT verification.decision, verification.verified_at
      FROM public.consignment_verifications AS verification
      WHERE verification.order_item_id = item.id
      ORDER BY verification.verified_at DESC, verification.id DESC
      LIMIT 1
    ) AS latest ON TRUE
    WHERE o.status = 'ready_for_pickup'
      AND latest.decision IS DISTINCT FROM 'approved'
    ORDER BY o.created_at DESC, o.order_reference, p.name
    LIMIT p_limit
  ) AS pending;

  SELECT COALESCE(
    JSONB_AGG(
      JSONB_BUILD_OBJECT(
        'order_reference', ready.order_reference,
        'item_count', ready.item_count,
        'supplier_count', ready.supplier_count,
        'created_at', ready.created_at
      ) ORDER BY ready.created_at DESC
    ),
    '[]'::JSONB
  )
  INTO v_dispatch_ready_orders
  FROM (
    SELECT
      o.id,
      o.order_reference,
      o.created_at,
      COUNT(DISTINCT item.id)::INTEGER AS item_count,
      COUNT(DISTINCT item.farmer_id)::INTEGER AS supplier_count
    FROM public.orders AS o
    JOIN public.order_items AS item ON item.order_id = o.id
    WHERE o.status = 'ready_for_pickup'
      AND EXISTS (
        SELECT 1
        FROM public.order_supplier_allocations AS allocation
        WHERE allocation.order_id = o.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.order_supplier_allocations AS allocation
        WHERE allocation.order_id = o.id
          AND allocation.status <> 'ready_for_pickup'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.order_items AS pending_item
        WHERE pending_item.order_id = o.id
          AND NOT EXISTS (
            SELECT 1
            FROM public.consignment_verifications AS verification
            WHERE verification.order_item_id = pending_item.id
              AND verification.decision = 'approved'
              AND NOT EXISTS (
                SELECT 1
                FROM public.consignment_verifications AS later_verification
                WHERE later_verification.order_item_id = verification.order_item_id
                  AND (later_verification.verified_at, later_verification.id)
                    > (verification.verified_at, verification.id)
              )
          )
      )
    GROUP BY o.id, o.order_reference, o.created_at
    ORDER BY o.created_at DESC
    LIMIT p_limit
  ) AS ready;

  SELECT COUNT(*)
  INTO v_dispatch_ready_order_count
  FROM public.orders AS o
  WHERE o.status = 'ready_for_pickup'
    AND EXISTS (
      SELECT 1
      FROM public.order_items AS item
      WHERE item.order_id = o.id
    )
    AND EXISTS (
      SELECT 1
      FROM public.order_supplier_allocations AS allocation
      WHERE allocation.order_id = o.id
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.order_supplier_allocations AS allocation
      WHERE allocation.order_id = o.id
        AND allocation.status <> 'ready_for_pickup'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.order_items AS pending_item
      WHERE pending_item.order_id = o.id
        AND NOT EXISTS (
          SELECT 1
          FROM public.consignment_verifications AS verification
          WHERE verification.order_item_id = pending_item.id
            AND verification.decision = 'approved'
            AND NOT EXISTS (
              SELECT 1
              FROM public.consignment_verifications AS later_verification
              WHERE later_verification.order_item_id = verification.order_item_id
                AND (later_verification.verified_at, later_verification.id)
                  > (verification.verified_at, verification.id)
            )
        )
    );

  SELECT JSONB_BUILD_OBJECT(
    'farmer_count', (SELECT COUNT(*) FROM public.farmers),
    'pending_farmer_verifications', (
      SELECT COUNT(*) FROM public.farmers WHERE verification_status = 'pending'
    ),
    'verified_farmers', (
      SELECT COUNT(*) FROM public.farmers WHERE verification_status = 'verified'
    ),
    'rejected_farmers', (
      SELECT COUNT(*) FROM public.farmers WHERE verification_status = 'rejected'
    ),
    'available_products', (
      SELECT COUNT(*) FROM public.products
      WHERE is_available IS TRUE AND quantity > 0
    ),
    'order_count', (SELECT COUNT(*) FROM public.orders),
    'pending_orders', (
      SELECT COUNT(*) FROM public.orders WHERE status = 'pending'
    ),
    'ready_for_pickup_orders', (
      SELECT COUNT(*) FROM public.orders WHERE status = 'ready_for_pickup'
    ),
    'dispatch_ready_orders', v_dispatch_ready_order_count
  )
  INTO v_statistics;

  RETURN JSONB_BUILD_OBJECT(
    'statistics', v_statistics,
    'pending_farmers', v_pending_farmers,
    'pending_consignments', v_pending_consignments,
    'dispatch_ready_orders', v_dispatch_ready_orders
  );
END;
$function$;

ALTER FUNCTION public.assistant_admin_operational_overview(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assistant_admin_operational_overview(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assistant_admin_operational_overview(INTEGER)
  TO authenticated;

COMMIT;
