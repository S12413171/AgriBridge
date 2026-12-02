CREATE OR REPLACE FUNCTION public.create_marketplace_order(
  p_items JSONB,
  p_delivery_address TEXT DEFAULT NULL,
  p_delivery_lat DOUBLE PRECISION DEFAULT NULL,
  p_delivery_lng DOUBLE PRECISION DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_is_verified BOOLEAN;
  v_buyer public.buyers%ROWTYPE;
  v_item JSONB;
  v_product_id UUID;
  v_quantity NUMERIC;
  v_product public.products%ROWTYPE;
  v_product_ids UUID[] := ARRAY[]::UUID[];
  v_quantities NUMERIC[] := ARRAY[]::NUMERIC[];
  v_request_items JSONB;
  v_request JSONB;
  v_existing_request JSONB;
  v_idx INTEGER;
  v_order_id UUID;
  v_total NUMERIC := 0;
  v_subtotal NUMERIC;
  v_idempotency_key TEXT := BTRIM(COALESCE(p_idempotency_key, ''));
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT u.role, u.is_verified
  INTO v_role, v_is_verified
  FROM public.users AS u
  WHERE u.id = v_user_id
  FOR SHARE;

  IF v_role IS DISTINCT FROM 'buyer' THEN
    RAISE EXCEPTION 'CUSTOMER_ROLE_REQUIRED';
  END IF;
  IF v_is_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'CUSTOMER_VERIFICATION_REQUIRED';
  END IF;

  SELECT b.*
  INTO v_buyer
  FROM public.buyers AS b
  WHERE b.user_id = v_user_id
  FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_PROFILE_NOT_FOUND';
  END IF;

  IF v_idempotency_key = '' OR pg_catalog.length(v_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY';
  END IF;

  IF p_items IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array'
     OR pg_catalog.jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'INVALID_QUANTITY: at least one item is required';
  END IF;

  FOR v_item IN
    SELECT items.value
    FROM pg_catalog.jsonb_array_elements(p_items) AS items(value)
  LOOP
    BEGIN
      v_product_id := (v_item->>'product_id')::UUID;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'INVALID_PRODUCT_ID';
    END;

    IF v_product_id IS NULL THEN
      RAISE EXCEPTION 'INVALID_PRODUCT_ID';
    END IF;

    BEGIN
      v_quantity := (v_item->>'quantity')::NUMERIC;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END;

    IF v_quantity IS NULL
       OR v_quantity <= 0
       OR v_quantity::TEXT IN ('NaN', 'Infinity', '-Infinity')
       OR v_quantity <> pg_catalog.trunc(v_quantity) THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END IF;

    v_idx := pg_catalog.array_position(v_product_ids, v_product_id);
    IF v_idx IS NULL THEN
      v_product_ids := pg_catalog.array_append(v_product_ids, v_product_id);
      v_quantities := pg_catalog.array_append(v_quantities, v_quantity);
    ELSE
      v_quantities[v_idx] := v_quantities[v_idx] + v_quantity;
    END IF;
  END LOOP;

  IF COALESCE(pg_catalog.array_length(v_product_ids, 1), 0)
     <> COALESCE(pg_catalog.array_length(v_quantities, 1), 0) THEN
    RAISE EXCEPTION 'INVALID_QUANTITY: product and quantity arrays must have matching lengths';
  END IF;

  SELECT pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'product_id', product_ids.product_id::TEXT,
        'quantity', quantities.quantity
      )
      ORDER BY product_ids.product_id
    )
  INTO v_request_items
  FROM pg_catalog.unnest(v_product_ids)
    WITH ORDINALITY AS product_ids(product_id, ord)
  JOIN pg_catalog.unnest(v_quantities)
    WITH ORDINALITY AS quantities(quantity, ord)
  USING (ord);

  v_request := pg_catalog.jsonb_build_object(
    'items', v_request_items,
    'delivery_address', p_delivery_address,
    'delivery_lat', p_delivery_lat,
    'delivery_lng', p_delivery_lng,
    'notes', p_notes
  );

  INSERT INTO public.orders (
    buyer_id, status, total_amount, delivery_address,
    delivery_lat, delivery_lng, notes, idempotency_key, idempotency_request
  )
  VALUES (
    v_buyer.id, 'pending', 0, p_delivery_address,
    p_delivery_lat, p_delivery_lng, p_notes, v_idempotency_key, v_request
  )
  ON CONFLICT (buyer_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_order_id;

  IF v_order_id IS NULL THEN
    SELECT o.id, o.total_amount, o.idempotency_request
    INTO v_order_id, v_total, v_existing_request
    FROM public.orders AS o
    WHERE o.buyer_id = v_buyer.id
      AND o.idempotency_key = v_idempotency_key
    FOR UPDATE;

    IF NOT FOUND OR v_existing_request IS NULL
       OR v_existing_request IS DISTINCT FROM v_request THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSE_CONFLICT';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'id', v_order_id,
      'total_amount', v_total,
      'idempotent_replay', TRUE
    );
  END IF;

  FOR v_product IN
    SELECT p.*
    FROM public.products AS p
    WHERE p.id = ANY(v_product_ids)
    ORDER BY p.id
    FOR UPDATE
  LOOP
    v_idx := pg_catalog.array_position(v_product_ids, v_product.id);
    v_quantity := v_quantities[v_idx];

    IF v_product.is_available IS NOT TRUE THEN
      RAISE EXCEPTION 'PRODUCT_UNAVAILABLE';
    END IF;
    IF v_quantity < v_product.min_order_quantity THEN
      RAISE EXCEPTION 'QUANTITY_BELOW_MINIMUM';
    END IF;
    IF v_product.quantity < v_quantity THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK';
    END IF;

    v_subtotal := v_quantity * v_product.price_per_unit;
    v_total := v_total + v_subtotal;

    INSERT INTO public.order_items (
      order_id, product_id, farmer_id, quantity,
      unit, price_per_unit, subtotal
    )
    VALUES (
      v_order_id, v_product.id, v_product.farmer_id, v_quantity,
      v_product.unit, v_product.price_per_unit, v_subtotal
    );

    UPDATE public.products
    SET quantity = quantity - v_quantity,
        is_available = (quantity - v_quantity) > 0
    WHERE id = v_product.id;
  END LOOP;

  IF (SELECT pg_catalog.count(*) FROM public.order_items WHERE order_id = v_order_id)
     <> COALESCE(pg_catalog.array_length(v_product_ids, 1), 0) THEN
    RAISE EXCEPTION 'INVALID_PRODUCT_ID';
  END IF;

  UPDATE public.orders
  SET total_amount = v_total,
      updated_at = pg_catalog.now()
  WHERE id = v_order_id;

  UPDATE public.buyers
  SET total_orders = total_orders + 1
  WHERE id = v_buyer.id;

  INSERT INTO public.notifications (user_id, type, title, message, related_order_id)
  SELECT f.user_id, 'order', 'New Order Received',
         'You have received a new order totaling ' || v_total::TEXT,
         v_order_id
  FROM public.farmers AS f
  WHERE f.id IN (
    SELECT DISTINCT oi.farmer_id
    FROM public.order_items AS oi
    WHERE oi.order_id = v_order_id
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_order_id,
    'total_amount', v_total,
    'idempotent_replay', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
  TO authenticated;
