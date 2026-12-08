\set ON_ERROR_STOP on
SET client_min_messages = warning;

CREATE TEMP TABLE ml14b_assertions (label TEXT NOT NULL);
CREATE FUNCTION pg_temp.ml14b_assert(
  p_label TEXT,
  p_passed BOOLEAN,
  p_diagnostic JSONB DEFAULT NULL
)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF p_passed IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION USING
      MESSAGE = format('ML14B ASSERTION FAILED: %s', p_label),
      DETAIL = COALESCE(p_diagnostic::TEXT, 'No assertion-specific diagnostic was provided.');
  END IF;
  INSERT INTO pg_temp.ml14b_assertions VALUES (p_label);
  RAISE NOTICE 'PASS: %', p_label;
END;
$$;

DO $assertions$
DECLARE
  v_last_month_end DATE := date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::DATE)::DATE - 1;
  v_from DATE;
  v_days INTEGER;
  v_result JSONB;
  v_tomato JSONB;
  v_onion JSONB;
  v_potato JSONB;
  v_carrot JSONB;
  v_carrot_diagnostic JSONB;
  v_rpc_rejected BOOLEAN;
  v_before_stock NUMERIC;
  v_after_stock NUMERIC;
  v_order_result JSONB;
  v_new_order UUID;
  v_snapshot TEXT;
  v_denied BOOLEAN;
  v_user_id UUID := 'd14b0000-0000-4000-8000-000000000006';
BEGIN
  PERFORM pg_temp.ml14b_assert('migration added required snapshot and coverage/exclusion tables',
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'order_items' AND column_name = 'product_name_at_order')
    AND to_regclass('public.market_demand_coverage') IS NOT NULL
    AND to_regclass('public.market_insights_excluded_orders') IS NOT NULL
    AND to_regclass('public.market_insights_excluded_farmers') IS NOT NULL);

  PERFORM pg_temp.ml14b_assert('migration backfilled every existing order item from the current product catalog',
    NOT EXISTS (
      SELECT 1 FROM public.order_items AS oi
      JOIN public.products AS p ON p.id = oi.product_id
      WHERE oi.product_name_at_order IS DISTINCT FROM p.name
    ));
  PERFORM pg_temp.ml14b_assert('legacy snapshot backfill used the catalog name present at migration time',
    (SELECT oi.product_name_at_order = 'Catalog Rename Before Migration'
     FROM public.order_items AS oi
     WHERE oi.order_id = 'b14b0000-0000-4000-8000-000000000106'));

  SELECT product_name_at_order INTO v_snapshot
  FROM public.order_items
  WHERE order_id = 'b14b0000-0000-4000-8000-000000000001'
  ORDER BY product_id
  LIMIT 1;
  v_denied := FALSE;
  BEGIN
    UPDATE public.order_items
    SET product_name_at_order = 'Tampered Snapshot'
    WHERE id = (
      SELECT id FROM public.order_items
      WHERE order_id = 'b14b0000-0000-4000-8000-000000000001'
      ORDER BY product_id LIMIT 1
    );
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'ORDER_ITEM_PRODUCT_NAME_SNAPSHOT_IMMUTABLE' THEN v_denied := TRUE; ELSE RAISE; END IF;
  END;
  PERFORM pg_temp.ml14b_assert('existing product-name snapshots reject mutation and remain unchanged',
    v_denied AND (SELECT product_name_at_order = v_snapshot
                  FROM public.order_items
                  WHERE order_id = 'b14b0000-0000-4000-8000-000000000001'
                  ORDER BY product_id LIMIT 1));

  UPDATE public.products
  SET name = 'Tomato'
  WHERE id BETWEEN 'c14b0000-0000-4000-8000-000000000001'::UUID
                AND 'c14b0000-0000-4000-8000-000000000005'::UUID;
  PERFORM pg_temp.ml14b_assert('catalog renames do not rewrite captured item names',
    (SELECT product_name_at_order = 'Tomatoes'
     FROM public.order_items
     WHERE order_id = 'b14b0000-0000-4000-8000-000000000001'
     ORDER BY product_id LIMIT 1));

  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (
    'd14b0000-0000-4000-8000-000000000006',
    'demo-buyer@validation.invalid',
    jsonb_build_object('role', 'buyer', 'name', 'Validation Demo Buyer')
  )
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.market_demand_coverage (coverage_key, complete_from, verified_by)
  VALUES ('marketplace', v_last_month_end - 29, v_user_id)
  ON CONFLICT (coverage_key) DO UPDATE
  SET complete_from = EXCLUDED.complete_from, verified_by = EXCLUDED.verified_by;
  INSERT INTO public.market_insights_excluded_orders (order_id, reason)
  VALUES ('b14b0000-0000-4000-8000-000000000105', 'test');
  INSERT INTO public.market_insights_excluded_farmers (farmer_id, reason)
  VALUES ('a5111111-1111-4111-8111-111111111111', 'test')
  ON CONFLICT (farmer_id) DO NOTHING;

  PERFORM pg_temp.ml14b_assert('demo/test farmer inventory is explicitly classified for exclusion',
    EXISTS (
      SELECT 1 FROM public.market_insights_excluded_farmers
      WHERE farmer_id = 'a14b0000-0000-4000-8000-000000000006'
    )
    AND EXISTS (
      SELECT 1 FROM public.market_insights_excluded_farmers
      WHERE farmer_id = 'a5111111-1111-4111-8111-111111111111'
    ));

  PERFORM set_config('request.jwt.claim.sub', v_user_id::TEXT, TRUE);
  v_order_result := public.create_marketplace_order(
    jsonb_build_array(jsonb_build_object(
      'product_id', 'c14b0000-0000-4000-8000-000000000006',
      'quantity', 1
    )),
    'Local validation address', NULL, NULL, 'ML-14B compatibility check', 'ml14b-order-create'
  );
  v_new_order := (v_order_result->>'id')::UUID;
  PERFORM pg_temp.ml14b_assert('existing marketplace order RPC still creates an order after migration',
    v_new_order IS NOT NULL
    AND COALESCE((v_order_result->>'idempotent_replay')::BOOLEAN, TRUE) IS FALSE
    AND EXISTS (SELECT 1 FROM public.orders WHERE id = v_new_order)
    AND EXISTS (
      SELECT 1 FROM public.order_items
      WHERE order_id = v_new_order
        AND product_name_at_order = 'Tomatoes'
    ));
  PERFORM pg_temp.ml14b_assert('existing order item triggers still create supplier allocations',
    EXISTS (
      SELECT 1 FROM public.order_items AS oi
      JOIN public.order_supplier_allocations AS allocation
        ON allocation.order_id = oi.order_id AND allocation.farmer_id = oi.farmer_id
      WHERE oi.order_id = v_new_order
    ));

  SELECT quantity INTO v_before_stock
  FROM public.products
  WHERE id = 'c14b0000-0000-4000-8000-000000000006';
  v_denied := FALSE;
  BEGIN
    PERFORM public.create_marketplace_order(
      jsonb_build_array(jsonb_build_object(
        'product_id', 'c14b0000-0000-4000-8000-000000000006',
        'quantity', 20000
      )),
      'Local validation address', NULL, NULL, 'ML-14B rollback check', 'ml14b-rollback-order'
    );
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'INSUFFICIENT_STOCK' THEN v_denied := TRUE; ELSE RAISE; END IF;
  END;
  SELECT quantity INTO v_after_stock
  FROM public.products
  WHERE id = 'c14b0000-0000-4000-8000-000000000006';
  PERFORM pg_temp.ml14b_assert('failed order creation rolls back order, item, and inventory writes',
    v_denied AND v_before_stock = v_after_stock
    AND NOT EXISTS (
      SELECT 1 FROM public.orders
      WHERE buyer_id = 'e14b0000-0000-4000-8000-000000000006'
        AND idempotency_key = 'ml14b-rollback-order'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.order_items AS oi
      JOIN public.orders AS o ON o.id = oi.order_id
      WHERE o.buyer_id = 'e14b0000-0000-4000-8000-000000000006'
        AND o.idempotency_key = 'ml14b-rollback-order'
    ));
  PERFORM set_config('request.jwt.claim.sub', '', TRUE);

  v_rpc_rejected := FALSE;
  BEGIN
    INSERT INTO public.market_demand_coverage (coverage_key, complete_from, verified_by)
    VALUES ('future-check', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::DATE + 1, v_user_id);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'MARKET_DEMAND_COVERAGE_CANNOT_START_IN_FUTURE' THEN v_rpc_rejected := TRUE; ELSE RAISE; END IF;
  END;
  PERFORM pg_temp.ml14b_assert('future market-demand coverage dates are rejected',
    v_rpc_rejected AND NOT EXISTS (
      SELECT 1 FROM public.market_demand_coverage WHERE coverage_key = 'future-check'
    ));

  FOREACH v_days IN ARRAY ARRAY[30, 90, 365] LOOP
    v_from := v_last_month_end - (v_days - 1);
    v_result := public.get_public_market_demand(v_from, v_last_month_end);
    PERFORM pg_temp.ml14b_assert(
      format('%s-day RPC window returns the requested fixed month-end boundaries', v_days),
      v_result->'reporting_period'->>'from_date' = v_from::TEXT
      AND v_result->'reporting_period'->>'to_date' = v_last_month_end::TEXT
    );
  END LOOP;

  v_from := v_last_month_end - 29;
  v_result := public.get_public_market_demand(v_from, v_last_month_end);
  SELECT item INTO v_tomato
  FROM jsonb_array_elements(v_result->'commodities') AS item
  WHERE item->>'commodity' = 'Tomato' AND item->>'quantity_unit' = 'kg';
  PERFORM pg_temp.ml14b_assert('demand aggregates expected Tomato orders and separates delivered from outstanding quantities',
    v_tomato IS NOT NULL
    AND (v_tomato->>'ordered_quantity')::NUMERIC = 13
    AND (v_tomato->>'completed_sales_quantity')::NUMERIC = 5
    AND (v_tomato->>'outstanding_demand_quantity')::NUMERIC = 8
    AND (v_tomato->>'order_count')::INTEGER = 5
    AND (v_tomato->>'completed_order_count')::INTEGER = 1);
  PERFORM pg_temp.ml14b_assert('multi-supplier order counts once while including each supplier item quantity',
    (SELECT count(DISTINCT farmer_id) = 2 AND count(*) = 2
     FROM public.order_items
     WHERE order_id = 'b14b0000-0000-4000-8000-000000000001')
    AND (v_tomato->>'order_count')::INTEGER = 5);
  PERFORM pg_temp.ml14b_assert('cancelled, rejected-allocation, rejected-order, demo, and excluded orders do not contribute',
    (v_tomato->>'ordered_quantity')::NUMERIC = 13
    AND (v_tomato->>'order_count')::INTEGER = 5);
  PERFORM pg_temp.ml14b_assert('demo supplier inventory is excluded from otherwise publishable Tomato supply',
    (v_tomato->>'available_supply_quantity')::NUMERIC = 500
    AND (v_tomato->>'available_supply_count')::INTEGER = 5);

  SELECT item INTO v_onion FROM jsonb_array_elements(v_result->'commodities') AS item
    WHERE item->>'commodity' = 'Onion' AND item->>'quantity_unit' = 'kg';
  SELECT item INTO v_potato FROM jsonb_array_elements(v_result->'commodities') AS item
    WHERE item->>'commodity' = 'Potato' AND item->>'quantity_unit' = 'kg';
  SELECT item INTO v_carrot FROM jsonb_array_elements(v_result->'commodities') AS item
    WHERE item->>'commodity' = 'Carrot' AND item->>'quantity_unit' = 'pieces';
  SELECT jsonb_build_object(
    'actual_carrot_aggregate', v_carrot,
    'published_commodity_aggregates', v_result->'commodities',
    'eligible_carrot_order_count', (
      SELECT count(DISTINCT o.id)
      FROM public.orders AS o
      JOIN public.buyers AS b ON b.id = o.buyer_id
      JOIN public.users AS u ON u.id = b.user_id
      JOIN public.order_items AS oi ON oi.order_id = o.id
      LEFT JOIN public.order_supplier_allocations AS allocation
        ON allocation.order_id = oi.order_id AND allocation.farmer_id = oi.farmer_id
      WHERE (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE BETWEEN v_from AND v_last_month_end
        AND o.status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped', 'delivered')
        AND lower(u.email) NOT LIKE '%demo%'
        AND lower(u.email) NOT LIKE '%test%'
        AND o.id <> '40000000-0000-4000-8000-000000000001'::UUID
        AND NOT EXISTS (
          SELECT 1 FROM public.market_insights_excluded_orders AS excluded
          WHERE excluded.order_id = o.id
        )
        AND oi.product_name_at_order = 'Carrot'
        AND lower(btrim(oi.unit)) = 'dozen'
        AND COALESCE(allocation.status, o.status) NOT IN ('cancelled', 'rejected')
    ),
    'eligible_buyer_counts_by_order_date', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'order_date', daily.order_date,
        'eligible_order_count', daily.eligible_order_count,
        'distinct_buyer_count', daily.distinct_buyer_count
      ) ORDER BY daily.order_date)
      FROM (
        SELECT
          (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE AS order_date,
          count(DISTINCT o.id) AS eligible_order_count,
          count(DISTINCT o.buyer_id) AS distinct_buyer_count
        FROM public.orders AS o
        JOIN public.buyers AS b ON b.id = o.buyer_id
        JOIN public.users AS u ON u.id = b.user_id
        JOIN public.order_items AS oi ON oi.order_id = o.id
        LEFT JOIN public.order_supplier_allocations AS allocation
          ON allocation.order_id = oi.order_id AND allocation.farmer_id = oi.farmer_id
        WHERE (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE BETWEEN v_from AND v_last_month_end
          AND o.status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped', 'delivered')
          AND lower(u.email) NOT LIKE '%demo%'
          AND lower(u.email) NOT LIKE '%test%'
          AND o.id <> '40000000-0000-4000-8000-000000000001'::UUID
          AND NOT EXISTS (
            SELECT 1 FROM public.market_insights_excluded_orders AS excluded
            WHERE excluded.order_id = o.id
          )
          AND oi.product_name_at_order = 'Carrot'
          AND lower(btrim(oi.unit)) = 'dozen'
          AND COALESCE(allocation.status, o.status) NOT IN ('cancelled', 'rejected')
        GROUP BY (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE
      ) AS daily
    ), '[]'::JSONB),
    'privacy_suppressed', NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_result->'commodities') AS item
      WHERE item->>'commodity' = 'Carrot' AND item->>'quantity_unit' = 'pieces'
    ),
    'eligible_normalized_quantity', (
      SELECT COALESCE(sum(oi.quantity * 12), 0)
      FROM public.orders AS o
      JOIN public.buyers AS b ON b.id = o.buyer_id
      JOIN public.users AS u ON u.id = b.user_id
      JOIN public.order_items AS oi ON oi.order_id = o.id
      LEFT JOIN public.order_supplier_allocations AS allocation
        ON allocation.order_id = oi.order_id AND allocation.farmer_id = oi.farmer_id
      WHERE (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE BETWEEN v_from AND v_last_month_end
        AND o.status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped', 'delivered')
        AND lower(u.email) NOT LIKE '%demo%'
        AND lower(u.email) NOT LIKE '%test%'
        AND o.id <> '40000000-0000-4000-8000-000000000001'::UUID
        AND NOT EXISTS (
          SELECT 1 FROM public.market_insights_excluded_orders AS excluded
          WHERE excluded.order_id = o.id
        )
        AND oi.product_name_at_order = 'Carrot'
        AND lower(btrim(oi.unit)) = 'dozen'
        AND COALESCE(allocation.status, o.status) NOT IN ('cancelled', 'rejected')
    )
  ) INTO v_carrot_diagnostic;
  PERFORM pg_temp.ml14b_assert('quintal quantities convert to kilograms',
    v_onion IS NOT NULL AND (v_onion->>'ordered_quantity')::NUMERIC = 500
    AND v_onion->>'quantity_unit' = 'kg');
  PERFORM pg_temp.ml14b_assert('tonne quantities convert to kilograms',
    v_potato IS NOT NULL AND (v_potato->>'ordered_quantity')::NUMERIC = 10000
    AND v_potato->>'quantity_unit' = 'kg');
  PERFORM pg_temp.ml14b_assert('dozen quantities convert to pieces',
    v_carrot IS NOT NULL AND (v_carrot->>'ordered_quantity')::NUMERIC = 180
    AND v_carrot->>'quantity_unit' = 'pieces',
    v_carrot_diagnostic);

  PERFORM pg_temp.ml14b_assert('Brinjal fixture has five eligible buyers on one day and four on another',
    (SELECT count(DISTINCT o.id) = 9
     FROM public.orders AS o
     JOIN public.buyers AS b ON b.id = o.buyer_id
     JOIN public.users AS u ON u.id = b.user_id
     JOIN public.order_items AS oi ON oi.order_id = o.id
     WHERE oi.product_name_at_order = 'Brinjal'
       AND (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE BETWEEN v_from AND v_last_month_end
       AND o.status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped', 'delivered')
       AND lower(u.email) NOT LIKE '%demo%'
       AND lower(u.email) NOT LIKE '%test%'
       AND NOT EXISTS (
         SELECT 1 FROM public.market_insights_excluded_orders AS excluded
         WHERE excluded.order_id = o.id
       ))
    AND (SELECT count(*) = 2 AND min(daily.buyer_count) = 4 AND max(daily.buyer_count) = 5
         FROM (
           SELECT (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE AS order_date,
             count(DISTINCT o.buyer_id) AS buyer_count
           FROM public.orders AS o
           JOIN public.buyers AS b ON b.id = o.buyer_id
           JOIN public.users AS u ON u.id = b.user_id
           JOIN public.order_items AS oi ON oi.order_id = o.id
           LEFT JOIN public.order_supplier_allocations AS allocation
             ON allocation.order_id = oi.order_id AND allocation.farmer_id = oi.farmer_id
           WHERE oi.product_name_at_order = 'Brinjal'
             AND (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE BETWEEN v_from AND v_last_month_end
             AND o.status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped', 'delivered')
             AND lower(u.email) NOT LIKE '%demo%'
             AND lower(u.email) NOT LIKE '%test%'
             AND NOT EXISTS (
               SELECT 1 FROM public.market_insights_excluded_orders AS excluded
               WHERE excluded.order_id = o.id
             )
             AND COALESCE(allocation.status, o.status) NOT IN ('cancelled', 'rejected')
           GROUP BY (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE
         ) AS daily));
  PERFORM pg_temp.ml14b_assert('series with a five-buyer day and a four-buyer day is suppressed from every public granularity',
    NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_result->'commodities') AS item
      WHERE item->>'commodity' = 'Brinjal'
    )
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_result->'weekly_history') AS item
      WHERE item->>'commodity' = 'Brinjal'
    )
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_result->'monthly_history') AS item
      WHERE item->>'commodity' = 'Brinjal'
    ));
  PERFORM pg_temp.ml14b_assert('weekly and monthly demand rollups preserve the same aggregate quantities',
    (SELECT COALESCE(sum((item->>'ordered_quantity')::NUMERIC), 0) = 13
     FROM jsonb_array_elements(v_result->'weekly_history') AS item
     WHERE item->>'commodity' = 'Tomato' AND item->>'quantity_unit' = 'kg')
    AND
    (SELECT COALESCE(sum((item->>'ordered_quantity')::NUMERIC), 0) = 13
     FROM jsonb_array_elements(v_result->'monthly_history') AS item
     WHERE item->>'commodity' = 'Tomato' AND item->>'quantity_unit' = 'kg'));

  v_rpc_rejected := FALSE;
  BEGIN
    PERFORM public.get_public_market_demand(v_last_month_end - 30, v_last_month_end);
  EXCEPTION WHEN SQLSTATE '22023' THEN v_rpc_rejected := TRUE;
  END;
  PERFORM pg_temp.ml14b_assert('non-fixed 31-day reporting windows are rejected',
    v_rpc_rejected);

  v_rpc_rejected := FALSE;
  BEGIN
    PERFORM public.get_public_market_demand(v_last_month_end - 29, v_last_month_end + 1);
  EXCEPTION WHEN SQLSTATE '22023' THEN v_rpc_rejected := TRUE;
  END;
  PERFORM pg_temp.ml14b_assert('reporting windows ending after the last completed month-end are rejected',
    v_rpc_rejected);

  PERFORM pg_temp.ml14b_assert('private demand tables enable RLS and expose no direct role privileges',
    (SELECT count(*) = 3
     FROM pg_catalog.pg_class AS c
     JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname IN ('market_demand_coverage', 'market_insights_excluded_orders', 'market_insights_excluded_farmers')
       AND c.relrowsecurity)
    AND NOT has_table_privilege('anon', 'public.market_demand_coverage', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.market_demand_coverage', 'SELECT')
    AND NOT has_table_privilege('service_role', 'public.market_demand_coverage', 'SELECT'));
  PERFORM pg_temp.ml14b_assert('public demand RPC is executable only by anon and authenticated',
    has_function_privilege('anon', 'public.get_public_market_demand(date,date)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.get_public_market_demand(date,date)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public.get_public_market_demand(date,date)', 'EXECUTE')
    AND NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) AS acl
      WHERE n.nspname = 'public'
        AND p.proname = 'get_public_market_demand'
        AND p.proargtypes = '1082 1082'::pg_catalog.oidvector
        AND acl.grantee = 0
        AND acl.privilege_type = 'EXECUTE'
    ));
  PERFORM pg_temp.ml14b_assert('unauthorized role cannot read demand through RPC',
    NOT has_function_privilege('service_role', 'public.get_public_market_demand(date,date)', 'EXECUTE'));
END;
$assertions$;

SELECT 'SQL_ASSERTION_COUNT=' || count(*) FROM pg_temp.ml14b_assertions;
SELECT label FROM pg_temp.ml14b_assertions ORDER BY label;
