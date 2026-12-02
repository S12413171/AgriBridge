-- Forward migration: preserves existing records and adds the repair foundation.

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_buyer_idempotency
  ON orders (buyer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_quantity_check;
ALTER TABLE products ADD CONSTRAINT products_quantity_check CHECK (quantity >= 0);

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
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_buyer buyers%ROWTYPE;
  v_item JSONB;
  v_product_id UUID;
  v_quantity NUMERIC;
  v_product products%ROWTYPE;
  v_product_ids UUID[] := ARRAY[]::UUID[];
  v_quantities NUMERIC[] := ARRAY[]::NUMERIC[];
  v_idx INTEGER;
  v_order_id UUID;
  v_total NUMERIC := 0;
  v_subtotal NUMERIC;
  v_idempotency_key TEXT := BTRIM(COALESCE(p_idempotency_key, ''));
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT u.role INTO v_role
  FROM users u
  WHERE u.id = v_user_id;

  IF v_role IS DISTINCT FROM 'buyer' THEN
    RAISE EXCEPTION 'CUSTOMER_ROLE_REQUIRED';
  END IF;

  SELECT * INTO v_buyer
  FROM buyers
  WHERE user_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_PROFILE_NOT_FOUND';
  END IF;

  IF v_idempotency_key = '' THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'INVALID_QUANTITY: at least one item is required';
  END IF;

  INSERT INTO orders (
    buyer_id, status, total_amount, delivery_address,
    delivery_lat, delivery_lng, notes, idempotency_key
  )
  VALUES (
    v_buyer.id, 'pending', 0, p_delivery_address,
    p_delivery_lat, p_delivery_lng, p_notes, v_idempotency_key
  )
  ON CONFLICT (buyer_id, idempotency_key) DO NOTHING
  RETURNING id INTO v_order_id;

  IF v_order_id IS NULL THEN
    SELECT o.id INTO v_order_id
    FROM orders o
    WHERE o.buyer_id = v_buyer.id
      AND o.idempotency_key = v_idempotency_key;

    SELECT COALESCE(o.total_amount, 0) INTO v_total
    FROM orders o
    WHERE o.id = v_order_id;

    RETURN jsonb_build_object(
      'id', v_order_id,
      'total_amount', v_total,
      'idempotent_replay', true
    );
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    BEGIN
      v_product_id := (v_item->>'product_id')::UUID;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_PRODUCT_ID';
    END;

    IF v_product_id IS NULL THEN
      RAISE EXCEPTION 'INVALID_PRODUCT_ID';
    END IF;

    BEGIN
      v_quantity := (v_item->>'quantity')::NUMERIC;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END;

    IF v_quantity IS NULL OR v_quantity <= 0 OR v_quantity <> TRUNC(v_quantity) THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END IF;

    v_idx := array_position(v_product_ids, v_product_id);
    IF v_idx IS NULL THEN
      v_product_ids := array_append(v_product_ids, v_product_id);
      v_quantities := array_append(v_quantities, v_quantity);
    ELSE
      v_quantities[v_idx] := v_quantities[v_idx] + v_quantity;
    END IF;
  END LOOP;

  FOR v_product IN
    SELECT p.*
    FROM products p
    WHERE p.id = ANY(v_product_ids)
    ORDER BY p.id
    FOR UPDATE
  LOOP
    v_idx := array_position(v_product_ids, v_product.id);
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

    INSERT INTO order_items (
      order_id, product_id, farmer_id, quantity,
      unit, price_per_unit, subtotal
    )
    VALUES (
      v_order_id, v_product.id, v_product.farmer_id, v_quantity,
      v_product.unit, v_product.price_per_unit, v_subtotal
    );

    UPDATE products
    SET quantity = quantity - v_quantity,
        is_available = (quantity - v_quantity) > 0
    WHERE id = v_product.id;
  END LOOP;

  IF (SELECT COUNT(*) FROM order_items WHERE order_id = v_order_id) <> COALESCE(array_length(v_product_ids, 1), 0) THEN
    RAISE EXCEPTION 'INVALID_PRODUCT_ID';
  END IF;

  UPDATE orders
  SET total_amount = v_total,
      updated_at = NOW()
  WHERE id = v_order_id;

  UPDATE buyers
  SET total_orders = total_orders + 1
  WHERE id = v_buyer.id;

  INSERT INTO notifications (user_id, type, title, message, related_order_id)
  SELECT
    f.user_id,
    'order',
    'New Order Received',
    'You have received a new order totaling ' || v_total::TEXT,
    v_order_id
  FROM farmers f
  WHERE f.id IN (
    SELECT DISTINCT oi.farmer_id
    FROM order_items oi
    WHERE oi.order_id = v_order_id
  );

  RETURN jsonb_build_object(
    'id', v_order_id,
    'total_amount', v_total,
    'idempotent_replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_marketplace_order_status(
  p_order_id UUID,
  p_status TEXT,
  p_notes TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_order orders%ROWTYPE;
  v_farmer_id UUID;
  v_item order_items%ROWTYPE;
  v_allowed_transition BOOLEAN := FALSE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT u.role INTO v_role FROM users u WHERE u.id = v_user_id;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF v_role = 'buyer' THEN
    IF NOT EXISTS (
      SELECT 1 FROM buyers b
      WHERE b.id = v_order.buyer_id AND b.user_id = v_user_id
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    IF p_status <> 'cancelled' THEN
      RAISE EXCEPTION 'CUSTOMER_STATUS_FORBIDDEN';
    END IF;
  ELSIF v_role = 'farmer' THEN
    SELECT f.id INTO v_farmer_id
    FROM farmers f
    WHERE f.user_id = v_user_id;

    IF v_farmer_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM order_items oi
      WHERE oi.order_id = v_order.id AND oi.farmer_id = v_farmer_id
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    IF p_status NOT IN ('confirmed', 'processing', 'ready_for_pickup', 'shipped', 'delivered', 'rejected') THEN
      RAISE EXCEPTION 'FARMER_STATUS_FORBIDDEN';
    END IF;
  ELSIF v_role <> 'admin' THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  v_allowed_transition := CASE v_order.status
    WHEN 'pending' THEN p_status IN ('confirmed', 'cancelled', 'rejected')
    WHEN 'confirmed' THEN p_status IN ('processing', 'cancelled')
    WHEN 'processing' THEN p_status IN ('ready_for_pickup', 'cancelled')
    WHEN 'ready_for_pickup' THEN p_status IN ('shipped', 'cancelled')
    WHEN 'shipped' THEN p_status = 'delivered'
    ELSE FALSE
  END;

  IF NOT v_allowed_transition THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION';
  END IF;

  IF p_status = 'cancelled' AND v_order.status <> 'cancelled' THEN
    FOR v_item IN
      SELECT oi.* FROM order_items oi
      WHERE oi.order_id = v_order.id
      FOR UPDATE
    LOOP
      UPDATE products
      SET quantity = quantity + v_item.quantity,
          is_available = TRUE
      WHERE id = v_item.product_id;
    END LOOP;
  END IF;

  UPDATE orders
  SET status = p_status,
      notes = COALESCE(p_notes, notes),
      updated_at = NOW()
  WHERE id = v_order.id;

  INSERT INTO notifications (user_id, type, title, message, related_order_id)
  SELECT b.user_id, 'status', 'Order Status Updated',
         'Your order ' || v_order.id::TEXT || ' status is now ' || p_status,
         v_order.id
  FROM buyers b
  WHERE b.id = v_order.buyer_id;

  RETURN jsonb_build_object(
    'id', v_order.id,
    'status', p_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT) TO authenticated;

-- Relevance policies for admin read access and trusted role ownership.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM users
    WHERE id = auth.uid() AND role = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

CREATE POLICY "Admins can view all users" ON users
  FOR SELECT USING (
    public.is_admin()
  );

CREATE POLICY "Admins can view all orders" ON orders
  FOR SELECT USING (
    public.is_admin()
  );

CREATE POLICY "Admins can view all order items" ON order_items
  FOR SELECT USING (
    public.is_admin()
  );

CREATE POLICY "Admins can view all farmers" ON farmers
  FOR SELECT USING (
    public.is_admin()
  );

CREATE POLICY "Admins can view all buyers" ON buyers
  FOR SELECT USING (
    public.is_admin()
  );

-- Direct client writes are not the order authority. Server RPC and admin operations own writes.
REVOKE INSERT, UPDATE, DELETE ON TABLE orders FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE order_items FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE products FROM anon, authenticated;
