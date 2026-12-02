\set ON_ERROR_STOP on

SELECT id::TEXT AS buyer_user_id
FROM public.users
WHERE email = 'buyer1@demo.com' \gset

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'buyer_user_id', TRUE);

DO $$
DECLARE
  v_product_1 UUID := '30000000-0000-4000-8000-000000000001';
  v_product_2 UUID := '30000000-0000-4000-8000-000000000002';
  v_min_1 NUMERIC;
  v_min_2 NUMERIC;
  v_start_1 NUMERIC;
  v_start_2 NUMERIC;
  v_price_1 NUMERIC;
  v_price_2 NUMERIC;
  v_buyer_id UUID;
  v_key TEXT := 'atomic-regression-' || pg_catalog.gen_random_uuid()::TEXT;
  v_failure_key TEXT := 'atomic-rollback-' || pg_catalog.gen_random_uuid()::TEXT;
  v_result JSONB;
  v_replay JSONB;
  v_order_id UUID;
  v_item_count INTEGER;
  v_saved_quantity NUMERIC;
  v_saved_total NUMERIC;
BEGIN
  v_buyer_id := public.current_buyer_profile_id();

  SELECT p.min_order_quantity, p.quantity, p.price_per_unit
  INTO v_min_1, v_start_1, v_price_1
  FROM public.products AS p
  WHERE p.id = v_product_1 AND p.is_available IS TRUE;

  SELECT p.min_order_quantity, p.quantity, p.price_per_unit
  INTO v_min_2, v_start_2, v_price_2
  FROM public.products AS p
  WHERE p.id = v_product_2 AND p.is_available IS TRUE;

  IF v_buyer_id IS NULL OR v_min_1 IS NULL OR v_min_2 IS NULL
     OR v_start_1 < v_min_1 OR v_start_2 < v_min_2 THEN
    RAISE EXCEPTION 'Atomic-order regression fixtures are missing or unavailable';
  END IF;
  IF (
    SELECT pg_catalog.count(DISTINCT p.farmer_id)
    FROM public.products AS p
    WHERE p.id IN (v_product_1, v_product_2)
  ) <> 2 THEN
    RAISE EXCEPTION 'Atomic-order regression fixtures must belong to two suppliers';
  END IF;

  v_result := public.create_marketplace_order(
    pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('product_id', v_product_1, 'quantity', v_min_1 - 1),
      pg_catalog.jsonb_build_object('product_id', v_product_2, 'quantity', v_min_2),
      pg_catalog.jsonb_build_object('product_id', v_product_1, 'quantity', 1)
    ),
    NULL, NULL, NULL, 'Atomic order regression', v_key
  );
  v_order_id := (v_result->>'id')::UUID;

  IF v_order_id IS NULL OR (v_result->>'idempotent_replay')::BOOLEAN IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Actual atomic order creation did not return a new order';
  END IF;

  SELECT pg_catalog.count(*)
  INTO v_item_count
  FROM public.order_items AS oi
  WHERE oi.order_id = v_order_id;
  IF v_item_count <> 2 THEN
    RAISE EXCEPTION 'Duplicate product lines were not aggregated into two actual order items';
  END IF;
  IF (
    SELECT pg_catalog.count(DISTINCT oi.farmer_id)
    FROM public.order_items AS oi
    WHERE oi.order_id = v_order_id
  ) <> 2 THEN
    RAISE EXCEPTION 'Multi-supplier order did not retain both actual supplier allocations';
  END IF;

  SELECT oi.quantity INTO v_saved_quantity
  FROM public.order_items AS oi
  WHERE oi.order_id = v_order_id AND oi.product_id = v_product_1;
  IF v_saved_quantity IS DISTINCT FROM v_min_1 THEN
    RAISE EXCEPTION 'Duplicate product quantity was not aggregated correctly';
  END IF;

  IF (
    SELECT o.idempotency_request->'items'
    FROM public.orders AS o
    WHERE o.id = v_order_id
  ) IS DISTINCT FROM pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('product_id', v_product_1::TEXT, 'quantity', v_min_1),
    pg_catalog.jsonb_build_object('product_id', v_product_2::TEXT, 'quantity', v_min_2)
  ) THEN
    RAISE EXCEPTION 'UUID-to-quantity pairs in the saved request are incorrect';
  END IF;

  SELECT o.total_amount INTO v_saved_total
  FROM public.orders AS o
  WHERE o.id = v_order_id;
  IF v_saved_total IS DISTINCT FROM (v_min_1 * v_price_1) + (v_min_2 * v_price_2) THEN
    RAISE EXCEPTION 'Atomic order total does not match the paired item prices';
  END IF;

  v_replay := public.create_marketplace_order(
    pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('product_id', v_product_2, 'quantity', v_min_2),
      pg_catalog.jsonb_build_object('product_id', v_product_1, 'quantity', v_min_1)
    ),
    NULL, NULL, NULL, 'Atomic order regression', v_key
  );
  IF (v_replay->>'id')::UUID IS DISTINCT FROM v_order_id
     OR (v_replay->>'idempotent_replay')::BOOLEAN IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Same-key replay did not return the original order';
  END IF;

  BEGIN
    PERFORM public.create_marketplace_order(
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('product_id', v_product_1, 'quantity', v_min_1 + 1)
      ),
      NULL, NULL, NULL, 'Atomic order regression', v_key
    );
    RAISE EXCEPTION 'Changed request reused an idempotency key';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%IDEMPOTENCY_KEY_REUSE_CONFLICT%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.create_marketplace_order(
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('product_id', v_product_1, 'quantity', v_start_1 + 1)
      ),
      NULL, NULL, NULL, 'Atomic rollback regression', v_failure_key
    );
    RAISE EXCEPTION 'Insufficient-stock order unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%INSUFFICIENT_STOCK%' THEN
      RAISE;
    END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM public.orders AS o
    WHERE o.buyer_id = v_buyer_id AND o.idempotency_key = v_failure_key
  ) THEN
    RAISE EXCEPTION 'Failed order was not rolled back';
  END IF;
  IF (SELECT p.quantity FROM public.products AS p WHERE p.id = v_product_1)
     IS DISTINCT FROM v_start_1 - v_min_1 THEN
    RAISE EXCEPTION 'Failed order changed stock or successful order did not deduct it atomically';
  END IF;

  BEGIN
    PERFORM public.create_marketplace_order(
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('product_id', v_product_1, 'quantity', v_min_1 - 1)
      ),
      NULL, NULL, NULL, NULL, v_failure_key || '-minimum'
    );
    RAISE EXCEPTION 'Below-minimum order unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%QUANTITY_BELOW_MINIMUM%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.create_marketplace_order(
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('product_id', v_product_1, 'quantity', 'NaN')
      ),
      NULL, NULL, NULL, NULL, v_failure_key || '-nan'
    );
    RAISE EXCEPTION 'Non-finite NaN quantity unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%INVALID_QUANTITY%' THEN
      RAISE;
    END IF;
  END;
END;
$$;

DO $$
DECLARE
  v_product_id UUID := '30000000-0000-4000-8000-000000000001';
  v_result JSONB;
BEGIN
  FOREACH v_result IN ARRAY ARRAY[
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('product_id', v_product_id, 'quantity', 'Infinity')),
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('product_id', v_product_id, 'quantity', '-Infinity')),
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('product_id', v_product_id, 'quantity', 1.5))
  ]
  LOOP
    BEGIN
      PERFORM public.create_marketplace_order(v_result, NULL, NULL, NULL, NULL, 'atomic-invalid-' || pg_catalog.gen_random_uuid()::TEXT);
      RAISE EXCEPTION 'Invalid numeric quantity unexpectedly succeeded';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE '%INVALID_QUANTITY%' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
END;
$$;

ROLLBACK;
