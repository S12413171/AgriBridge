\set ON_ERROR_STOP on

SELECT id::TEXT AS buyer1_id FROM public.users WHERE email = 'buyer1@demo.com' \gset
SELECT id::TEXT AS buyer2_id FROM public.users WHERE email = 'buyer2@demo.com' \gset
SELECT id::TEXT AS farmer1_id FROM public.users WHERE email = 'farmer1@demo.com' \gset
SELECT id::TEXT AS farmer2_id FROM public.users WHERE email = 'farmer2@demo.com' \gset
SELECT id::TEXT AS admin_id FROM public.users WHERE email = 'admin@demo.com' \gset

DO $$
BEGIN
  IF (
    SELECT COUNT(*)
    FROM public.users AS u
    WHERE u.email IN (
      'farmer1@demo.com', 'farmer2@demo.com', 'farmer3@demo.com',
      'buyer1@demo.com', 'buyer2@demo.com', 'admin@demo.com'
    )
  ) <> 6 THEN
    RAISE EXCEPTION 'One or more expected demo public users are missing';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.users AS u
    JOIN auth.users AS au ON au.email = u.email
    WHERE u.email IN (
      'farmer1@demo.com', 'farmer2@demo.com', 'farmer3@demo.com',
      'buyer1@demo.com', 'buyer2@demo.com', 'admin@demo.com'
    )
      AND u.id <> au.id
  ) OR EXISTS (
    SELECT 1
    FROM public.users AS u
    WHERE u.email IN (
      'farmer1@demo.com', 'farmer2@demo.com', 'farmer3@demo.com',
      'buyer1@demo.com', 'buyer2@demo.com', 'admin@demo.com'
    )
      AND NOT EXISTS (SELECT 1 FROM auth.users AS au WHERE au.id = u.id AND au.email = u.email)
  ) THEN
    RAISE EXCEPTION 'A demo public user does not match its Supabase Auth identity';
  END IF;
END;
$$;

BEGIN;

UPDATE public.users SET is_verified = FALSE WHERE id = :'buyer2_id'::UUID;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'buyer1_id', TRUE);
SELECT set_config('app.security_test_buyer2_id', :'buyer2_id', TRUE);

DO $$
DECLARE
  v_table TEXT;
  v_product_id UUID := '30000000-0000-4000-8000-000000000001';
  v_second_product_id UUID := '30000000-0000-4000-8000-000000000002';
  v_initial_quantity NUMERIC;
  v_second_initial_quantity NUMERIC;
  v_buyer_id UUID;
  v_order_id UUID;
  v_authz_order_id UUID;
  v_manual_order_id UUID;
  v_multi_order_id UUID;
  v_initial_order_count INTEGER;
  v_sensitive_value TEXT;
  v_sensitive_payload JSONB;
  v_result JSONB;
  v_replay JSONB;
  v_key TEXT := 'security-test-' || gen_random_uuid()::TEXT;
  v_visible_count INTEGER;
BEGIN
  v_buyer_id := public.current_buyer_profile_id();
  IF v_buyer_id IS NULL THEN
    RAISE EXCEPTION 'Test buyer profile is missing';
  END IF;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.users
  WHERE id = auth.uid()
    AND role = 'buyer'
    AND is_verified IS NOT NULL;
  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'Authenticated user could not retrieve their own profile';
  END IF;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.users
  WHERE id = current_setting('app.security_test_buyer2_id', TRUE)::UUID;
  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'Authenticated user could read another user profile';
  END IF;

  BEGIN
    SELECT email INTO v_sensitive_value
    FROM public.users
    WHERE id = auth.uid();
    RAISE EXCEPTION 'Authenticated user unexpectedly read a profile email';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    SELECT password_hash INTO v_sensitive_value
    FROM public.users
    WHERE id = auth.uid();
    RAISE EXCEPTION 'Authenticated user unexpectedly read a password hash';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.orders
  WHERE id = '40000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'Buyer could not read their own order without RLS recursion';
  END IF;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.order_items
  WHERE order_id = '40000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 2 THEN
    RAISE EXCEPTION 'Buyer could not read all items in their own order';
  END IF;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.route_stops
  WHERE route_id = '50000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 3 THEN
    RAISE EXCEPTION 'Buyer could not read all stops on their own route';
  END IF;

  IF (SELECT COUNT(*) FROM public.demand_history) = 0
     OR (SELECT COUNT(*) FROM public.demand_forecasts) = 0
     OR (SELECT COUNT(*) FROM public.platform_analytics) = 0 THEN
    RAISE EXCEPTION 'Authenticated marketplace user could not read aggregate metrics';
  END IF;

  SELECT COUNT(*) INTO v_visible_count
  FROM (
    SELECT
      id,
      farmer_id,
      name,
      category,
      variety,
      quantity,
      unit,
      price_per_unit,
      harvest_date,
      availability_date,
      is_available,
      quality_grade,
      description,
      image_url,
      min_order_quantity,
      created_at,
      updated_at
    FROM public.products
    WHERE id = v_product_id
      AND is_available IS TRUE
  ) AS inventory;
  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'Authenticated inventory query could not read its explicitly selected product fields';
  END IF;

  BEGIN
    PERFORM f.user_id
    FROM public.farmers AS f
    JOIN public.products AS p ON p.farmer_id = f.id
    WHERE p.id = v_product_id;
    RAISE EXCEPTION 'Authenticated user unexpectedly read a farmer auth user ID';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.products AS p
  JOIN public.farmers AS f ON f.id = p.farmer_id
  WHERE p.id = v_product_id
    AND f.location_lat IS NOT NULL
    AND f.location_lng IS NOT NULL;
  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'Buyer could not read supplier information required for matching';
  END IF;

  BEGIN
    UPDATE public.users SET role = 'admin' WHERE id = auth.uid();
    RAISE EXCEPTION 'A buyer unexpectedly changed their role';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE public.users SET is_verified = TRUE WHERE id = auth.uid();
    RAISE EXCEPTION 'A buyer unexpectedly changed their verification state';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  FOREACH v_table IN ARRAY ARRAY[
    'users', 'farmers', 'buyers', 'products', 'orders',
    'order_items', 'notifications', 'logistics_routes', 'route_stops'
  ]
  LOOP
    BEGIN
      EXECUTE format('INSERT INTO public.%I DEFAULT VALUES', v_table);
      RAISE EXCEPTION 'Direct INSERT unexpectedly succeeded for %', v_table;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    BEGIN
      EXECUTE format('UPDATE public.%I SET id = id WHERE FALSE', v_table);
      RAISE EXCEPTION 'Direct UPDATE unexpectedly succeeded for %', v_table;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    BEGIN
      EXECUTE format('DELETE FROM public.%I WHERE FALSE', v_table);
      RAISE EXCEPTION 'Direct DELETE unexpectedly succeeded for %', v_table;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;

  SELECT quantity INTO v_initial_quantity
  FROM public.products
  WHERE id = v_product_id AND is_available IS TRUE;
  SELECT quantity INTO v_second_initial_quantity
  FROM public.products
  WHERE id = v_second_product_id AND is_available IS TRUE;
  IF v_initial_quantity IS NULL OR v_initial_quantity < 50
     OR v_second_initial_quantity IS NULL OR v_second_initial_quantity < 30 THEN
    RAISE EXCEPTION 'Test product is unavailable or has insufficient starting stock';
  END IF;

  SELECT COUNT(*) INTO v_initial_order_count
  FROM public.orders;

  BEGIN
    PERFORM public.create_marketplace_order(
      jsonb_build_array(jsonb_build_object('product_id', v_product_id, 'quantity', 0)),
      NULL, NULL, NULL, NULL, v_key || '-zero'
    );
    RAISE EXCEPTION 'An order with zero quantity unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%INVALID_QUANTITY%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.create_marketplace_order(
      jsonb_build_array(jsonb_build_object('product_id', v_product_id, 'quantity', 1.5)),
      NULL, NULL, NULL, NULL, v_key || '-fractional'
    );
    RAISE EXCEPTION 'An order with a fractional quantity unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%INVALID_QUANTITY%' THEN
      RAISE;
    END IF;
  END;

  IF (SELECT COUNT(*) FROM public.orders) <> v_initial_order_count THEN
    RAISE EXCEPTION 'Invalid quantities unexpectedly created an order';
  END IF;

  BEGIN
    PERFORM public.create_marketplace_order(
      jsonb_build_array(
        jsonb_build_object('product_id', v_product_id, 'quantity', 50),
        jsonb_build_object('product_id', v_second_product_id, 'quantity', 999999)
      ),
      NULL, NULL, NULL, NULL, v_key
    );
    RAISE EXCEPTION 'An order exceeding stock unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%INSUFFICIENT_STOCK%' THEN
      RAISE;
    END IF;
  END;

  IF (SELECT quantity FROM public.products WHERE id = v_product_id) <> v_initial_quantity
     OR (SELECT quantity FROM public.products WHERE id = v_second_product_id) <> v_second_initial_quantity
     OR (SELECT COUNT(*) FROM public.orders) <> v_initial_order_count THEN
    RAISE EXCEPTION 'Failed order did not roll back its order and inventory changes';
  END IF;

  v_result := public.create_marketplace_order(
    jsonb_build_array(
      jsonb_build_object('product_id', v_product_id, 'quantity', 25),
      jsonb_build_object('product_id', v_product_id, 'quantity', 25)
    ),
    'Security test address', NULL, NULL, 'duplicate line test', v_key
  );
  v_order_id := (v_result->>'id')::UUID;

  IF (v_result->>'total_amount')::NUMERIC <> 1250
     OR (SELECT COUNT(*) FROM public.order_items WHERE order_id = v_order_id) <> 1
     OR (SELECT quantity FROM public.order_items WHERE order_id = v_order_id AND product_id = v_product_id) <> 50
     OR (SELECT quantity FROM public.products WHERE id = v_product_id) <> v_initial_quantity - 50 THEN
    RAISE EXCEPTION 'Duplicate product lines were not aggregated correctly';
  END IF;

  v_replay := public.create_marketplace_order(
    jsonb_build_array(jsonb_build_object('product_id', v_product_id, 'quantity', 50)),
    'Security test address', NULL, NULL, 'duplicate line test', v_key
  );
  IF (v_replay->>'id')::UUID <> v_order_id
     OR (v_replay->>'idempotent_replay')::BOOLEAN IS NOT TRUE
     OR (SELECT COUNT(*) FROM public.orders WHERE id = v_order_id) <> 1 THEN
    RAISE EXCEPTION 'Same-key replay did not return the original order';
  END IF;

  BEGIN
    SELECT idempotency_key INTO v_sensitive_value
    FROM public.orders
    WHERE id = v_order_id;
    RAISE EXCEPTION 'Authenticated user unexpectedly read an order idempotency key';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    SELECT idempotency_request INTO v_sensitive_payload
    FROM public.orders
    WHERE id = v_order_id;
    RAISE EXCEPTION 'Authenticated user unexpectedly read an order idempotency payload';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    PERFORM public.create_marketplace_order(
      jsonb_build_array(jsonb_build_object('product_id', v_product_id, 'quantity', 60)),
      'Different address', NULL, NULL, 'different payload', v_key
    );
    RAISE EXCEPTION 'Same key with a different payload unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%IDEMPOTENCY_KEY_REUSE_CONFLICT%' THEN
      RAISE;
    END IF;
  END;

  PERFORM public.update_marketplace_order_status(v_order_id, 'cancelled', NULL);
  IF (SELECT quantity FROM public.products WHERE id = v_product_id) <> v_initial_quantity THEN
    RAISE EXCEPTION 'Cancellation did not restore inventory';
  END IF;

  BEGIN
    PERFORM public.update_marketplace_order_status(v_order_id, 'cancelled', NULL);
    RAISE EXCEPTION 'Repeated cancellation unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%INVALID_STATUS_TRANSITION%' THEN
      RAISE;
    END IF;
  END;
  IF (SELECT quantity FROM public.products WHERE id = v_product_id) <> v_initial_quantity THEN
    RAISE EXCEPTION 'Repeated cancellation restored inventory more than once';
  END IF;

  v_manual_order_id := (public.create_marketplace_order(
    jsonb_build_array(jsonb_build_object('product_id', v_product_id, 'quantity', 50)),
    NULL, NULL, NULL, NULL, 'security-manual-unavailable'
  )->>'id')::UUID;
  IF (SELECT COUNT(*) FROM public.order_items WHERE order_id = v_manual_order_id) <> 1
     OR (SELECT product_id FROM public.order_items WHERE order_id = v_manual_order_id) <> v_product_id
     OR (SELECT quantity FROM public.order_items WHERE order_id = v_manual_order_id) <> 50 THEN
    RAISE EXCEPTION 'Single-product order did not preserve its product and quantity';
  END IF;
  PERFORM set_config('app.security_test_manual_order_id', v_manual_order_id::TEXT, TRUE);

  v_authz_order_id := (public.create_marketplace_order(
    jsonb_build_array(jsonb_build_object('product_id', v_product_id, 'quantity', 50)),
    NULL, NULL, NULL, NULL, 'security-farmer-authorization'
  )->>'id')::UUID;
  PERFORM set_config('app.security_test_order_id', v_authz_order_id::TEXT, TRUE);

  v_multi_order_id := (public.create_marketplace_order(
    jsonb_build_array(
      jsonb_build_object('product_id', v_product_id, 'quantity', 50),
      jsonb_build_object('product_id', '30000000-0000-4000-8000-000000000002', 'quantity', 30)
    ),
    NULL, NULL, NULL, NULL, 'security-multi-supplier'
  )->>'id')::UUID;
  IF (SELECT COUNT(*) FROM public.order_items WHERE order_id = v_multi_order_id) <> 2
     OR (SELECT quantity FROM public.order_items
         WHERE order_id = v_multi_order_id AND product_id = v_product_id) <> 50
     OR (SELECT quantity FROM public.order_items
         WHERE order_id = v_multi_order_id AND product_id = v_second_product_id) <> 30
     OR (SELECT total_amount FROM public.orders WHERE id = v_multi_order_id)
        <> (SELECT SUM(subtotal) FROM public.order_items WHERE order_id = v_multi_order_id) THEN
    RAISE EXCEPTION 'Multi-product order did not preserve UUID-to-quantity pairing and totals';
  END IF;
  PERFORM set_config('app.security_test_multi_order_id', v_multi_order_id::TEXT, TRUE);
END;
$$;

RESET ROLE;
SELECT set_config(
  'app.security_test_stock_before_manual_cancel',
  (SELECT quantity::TEXT FROM public.products WHERE id = '30000000-0000-4000-8000-000000000001'),
  TRUE
);
UPDATE public.products
SET is_available = FALSE, availability_manually_disabled = TRUE
WHERE id = '30000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'buyer1_id', TRUE);
DO $$
BEGIN
  PERFORM public.update_marketplace_order_status(
    current_setting('app.security_test_manual_order_id')::UUID, 'cancelled', NULL
  );
END;
$$;
RESET ROLE;
DO $$
DECLARE
  v_before NUMERIC := current_setting('app.security_test_stock_before_manual_cancel')::NUMERIC;
BEGIN
  IF (SELECT quantity FROM public.products WHERE id = '30000000-0000-4000-8000-000000000001') <> v_before + 50
     OR (SELECT is_available FROM public.products WHERE id = '30000000-0000-4000-8000-000000000001') IS NOT FALSE THEN
    RAISE EXCEPTION 'Cancellation did not preserve an intentionally unavailable product';
  END IF;
END;
$$;
UPDATE public.products
SET availability_manually_disabled = FALSE, is_available = quantity > 0
WHERE id = '30000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'buyer1_id', TRUE);

SELECT set_config('app.security_test_farmer2_id', :'farmer2_id', TRUE);
SELECT set_config('request.jwt.claim.sub', current_setting('app.security_test_farmer2_id'), TRUE);
DO $$
DECLARE
  v_visible_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_visible_count
  FROM public.orders
  WHERE id = '40000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'Relevant farmer could not read the order without RLS recursion';
  END IF;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.order_items
  WHERE order_id = '40000000-0000-4000-8000-000000000001'
    AND farmer_id = '10000000-0000-4000-8000-000000000002';
  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'Farmer could not read their own order item';
  END IF;
  SELECT COUNT(*) INTO v_visible_count
  FROM public.order_items
  WHERE order_id = '40000000-0000-4000-8000-000000000001'
    AND farmer_id = '10000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'Farmer could read another supplier order item';
  END IF;
  SELECT COUNT(*) INTO v_visible_count
  FROM public.route_stops
  WHERE route_id = '50000000-0000-4000-8000-000000000001'
    AND (farmer_id = '10000000-0000-4000-8000-000000000002' OR type = 'delivery');
  IF v_visible_count <> 2 THEN
    RAISE EXCEPTION 'Farmer could not read their own pickup and authorized delivery stops';
  END IF;
  SELECT COUNT(*) INTO v_visible_count
  FROM public.route_stops
  WHERE route_id = '50000000-0000-4000-8000-000000000001'
    AND farmer_id = '10000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'Farmer could read another supplier route stop';
  END IF;

  BEGIN
    PERFORM public.create_marketplace_order(
      jsonb_build_array(jsonb_build_object(
        'product_id', '30000000-0000-4000-8000-000000000001',
        'quantity', 50
      )),
      NULL, NULL, NULL, NULL, 'non-buyer-order-authorization'
    );
    RAISE EXCEPTION 'A farmer unexpectedly created a customer order';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CUSTOMER_ROLE_REQUIRED%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.update_marketplace_order_status(
      current_setting('app.security_test_order_id')::UUID, 'confirmed', NULL
    );
    RAISE EXCEPTION 'A non-supplier farmer unexpectedly changed order status';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%FORBIDDEN%' THEN
      RAISE;
    END IF;
  END;
END;
$$;

SELECT set_config('app.security_test_farmer1_id', :'farmer1_id', TRUE);
SELECT set_config('request.jwt.claim.sub', current_setting('app.security_test_farmer1_id'), TRUE);
DO $$
DECLARE
  v_visible_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_visible_count
  FROM public.order_items
  WHERE order_id = '40000000-0000-4000-8000-000000000001'
    AND farmer_id = '10000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'Farmer could not read their own order item';
  END IF;
  SELECT COUNT(*) INTO v_visible_count
  FROM public.route_stops
  WHERE route_id = '50000000-0000-4000-8000-000000000001'
    AND (farmer_id = '10000000-0000-4000-8000-000000000001' OR type = 'delivery');
  IF v_visible_count <> 2 THEN
    RAISE EXCEPTION 'Farmer could not read their own pickup and authorized delivery stops';
  END IF;

  PERFORM public.update_marketplace_order_status(
    current_setting('app.security_test_order_id')::UUID, 'confirmed', NULL
  );

  BEGIN
    PERFORM public.update_marketplace_order_status(
      current_setting('app.security_test_multi_order_id')::UUID, 'confirmed', NULL
    );
    RAISE EXCEPTION 'A farmer unexpectedly changed a multi-supplier order status';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%MULTI_SUPPLIER_ORDER_REQUIRES_ADMIN%' THEN
      RAISE;
    END IF;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub', :'buyer2_id', TRUE);
DO $$
DECLARE
  v_visible_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_visible_count
  FROM public.orders
  WHERE id = '40000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'Unauthorized buyer could read another buyer order';
  END IF;
  SELECT COUNT(*) INTO v_visible_count
  FROM public.order_items
  WHERE order_id = '40000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'Unauthorized buyer could read another buyer order items';
  END IF;
  SELECT COUNT(*) INTO v_visible_count
  FROM public.route_stops
  WHERE route_id = '50000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'Unauthorized buyer could read another buyer route stops';
  END IF;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.products AS p
  JOIN public.farmers AS f ON f.id = p.farmer_id
  WHERE p.id = '30000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'Unverified buyer could read supplier-matching profile details';
  END IF;

  BEGIN
    PERFORM public.update_marketplace_order_status(
      current_setting('app.security_test_order_id')::UUID, 'cancelled', NULL
    );
    RAISE EXCEPTION 'A different buyer unexpectedly cancelled another buyer order';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%FORBIDDEN%' THEN
      RAISE;
    END IF;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub', :'buyer1_id', TRUE);
DO $$
BEGIN
  PERFORM public.update_marketplace_order_status(
    current_setting('app.security_test_order_id')::UUID, 'cancelled', NULL
  );
END;
$$;

SELECT set_config('request.jwt.claim.sub', :'admin_id', TRUE);
DO $$
DECLARE
  v_visible_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_visible_count
  FROM public.route_stops
  WHERE route_id = '50000000-0000-4000-8000-000000000001';
  IF v_visible_count <> 3 THEN
    RAISE EXCEPTION 'Admin could not read all route stops';
  END IF;

  PERFORM public.update_marketplace_order_status(
    current_setting('app.security_test_multi_order_id')::UUID, 'confirmed', NULL
  );
  PERFORM public.update_marketplace_order_status(
    current_setting('app.security_test_multi_order_id')::UUID, 'cancelled', NULL
  );

  BEGIN
    PERFORM public.update_marketplace_order_status(
      current_setting('app.security_test_order_id')::UUID, 'delivered', NULL
    );
    RAISE EXCEPTION 'An invalid status transition unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%INVALID_STATUS_TRANSITION%' THEN
      RAISE;
    END IF;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub', :'buyer2_id', TRUE);
DO $$
BEGIN
  BEGIN
    PERFORM public.create_marketplace_order(
      jsonb_build_array(jsonb_build_object(
        'product_id', '30000000-0000-4000-8000-000000000001',
        'quantity', 50
      )),
      NULL, NULL, NULL, NULL, 'unverified-buyer-' || gen_random_uuid()::TEXT
    );
    RAISE EXCEPTION 'An unverified buyer unexpectedly placed an order';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CUSTOMER_VERIFICATION_REQUIRED%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.admin_set_verification('user', auth.uid(), 'verified');
    RAISE EXCEPTION 'A buyer unexpectedly changed verification state';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%FORBIDDEN%' THEN
      RAISE;
    END IF;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub', :'admin_id', TRUE);
SELECT set_config('app.security_test_buyer2_id', :'buyer2_id', TRUE);
DO $$
DECLARE
  v_result JSONB;
BEGIN
  v_result := public.admin_set_verification(
    'user', current_setting('app.security_test_buyer2_id')::UUID, 'verified'
  );
  IF (v_result->>'is_verified')::BOOLEAN IS NOT TRUE THEN
    RAISE EXCEPTION 'Admin could not verify a buyer through the authorized RPC';
  END IF;
END;
$$;

RESET ROLE;
UPDATE public.products
SET is_available = FALSE
WHERE id = '30000000-0000-4000-8000-000000000002';
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_visible_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_visible_count
  FROM public.products
  WHERE id = '30000000-0000-4000-8000-000000000001'
    AND is_available IS TRUE;
  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'Anonymous role could not read an available marketplace product';
  END IF;

  SELECT COUNT(*) INTO v_visible_count
  FROM public.products
  WHERE id = '30000000-0000-4000-8000-000000000002';
  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'Anonymous role could read an unavailable product';
  END IF;

  BEGIN
    SELECT COUNT(*) INTO v_visible_count FROM public.users;
    RAISE EXCEPTION 'Anonymous role unexpectedly read user profiles';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    SELECT COUNT(*) INTO v_visible_count FROM public.farmers;
    RAISE EXCEPTION 'Anonymous role unexpectedly read farmer profiles';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    SELECT COUNT(*) INTO v_visible_count FROM public.demand_history;
    IF v_visible_count <> 0 THEN
      RAISE EXCEPTION 'Anonymous role could read demand history';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    SELECT COUNT(*) INTO v_visible_count FROM public.demand_forecasts;
    IF v_visible_count <> 0 THEN
      RAISE EXCEPTION 'Anonymous role could read demand forecasts';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    SELECT COUNT(*) INTO v_visible_count FROM public.platform_analytics;
    IF v_visible_count <> 0 THEN
      RAISE EXCEPTION 'Anonymous role could read platform analytics';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    PERFORM public.create_marketplace_order(
      '[]'::JSONB, NULL, NULL, NULL, NULL, 'anonymous-test'
    );
    RAISE EXCEPTION 'Anonymous role unexpectedly executed order creation';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$$;

ROLLBACK;
