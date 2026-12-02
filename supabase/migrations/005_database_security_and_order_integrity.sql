-- Forward-only hardening for profile authorization, order integrity, and demo identity setup.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS idempotency_request JSONB;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS availability_manually_disabled BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public.products
SET availability_manually_disabled = TRUE
WHERE is_available IS FALSE
  AND quantity > 0
  AND availability_manually_disabled IS FALSE;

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
  FOR SHARE;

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
    SELECT value FROM pg_catalog.jsonb_array_elements(p_items)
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

    IF v_quantity IS NULL OR v_quantity <= 0 OR v_quantity <> pg_catalog.trunc(v_quantity) THEN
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

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'product_id', item.product_id::TEXT,
      'quantity', item.quantity
    )
    ORDER BY item.product_id
  )
  INTO v_request_items
  FROM pg_catalog.unnest(v_product_ids, v_quantities) AS item(product_id, quantity);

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

CREATE OR REPLACE FUNCTION public.update_marketplace_order_status(
  p_order_id UUID,
  p_status TEXT,
  p_notes TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_order public.orders%ROWTYPE;
  v_farmer_id UUID;
  v_farmer_count INTEGER;
  v_item RECORD;
  v_allowed_transition BOOLEAN := FALSE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT u.role INTO v_role
  FROM public.users AS u
  WHERE u.id = v_user_id
  FOR SHARE;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  SELECT o.* INTO v_order
  FROM public.orders AS o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF v_role = 'buyer' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.buyers AS b
      WHERE b.id = v_order.buyer_id AND b.user_id = v_user_id
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    IF p_status <> 'cancelled' THEN
      RAISE EXCEPTION 'CUSTOMER_STATUS_FORBIDDEN';
    END IF;
  ELSIF v_role = 'farmer' THEN
    SELECT f.id INTO v_farmer_id
    FROM public.farmers AS f
    WHERE f.user_id = v_user_id;

    IF v_farmer_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.order_items AS oi
      WHERE oi.order_id = v_order.id AND oi.farmer_id = v_farmer_id
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;

    SELECT pg_catalog.count(DISTINCT oi.farmer_id)
    INTO v_farmer_count
    FROM public.order_items AS oi
    WHERE oi.order_id = v_order.id;

    IF v_farmer_count <> 1 THEN
      RAISE EXCEPTION 'MULTI_SUPPLIER_ORDER_REQUIRES_ADMIN';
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

  IF p_status IN ('cancelled', 'rejected') THEN
    FOR v_item IN
      SELECT oi.product_id, oi.quantity, p.quantity AS current_quantity,
             p.availability_manually_disabled
      FROM public.order_items AS oi
      JOIN public.products AS p ON p.id = oi.product_id
      WHERE oi.order_id = v_order.id
      ORDER BY p.id
      FOR UPDATE OF oi, p
    LOOP
      UPDATE public.products
      SET quantity = v_item.current_quantity + v_item.quantity,
          is_available =
            NOT v_item.availability_manually_disabled
            AND (v_item.current_quantity + v_item.quantity) > 0
      WHERE id = v_item.product_id;
    END LOOP;
  END IF;

  UPDATE public.orders
  SET status = p_status,
      notes = COALESCE(p_notes, notes),
      updated_at = pg_catalog.now()
  WHERE id = v_order.id;

  INSERT INTO public.notifications (user_id, type, title, message, related_order_id)
  SELECT b.user_id, 'status', 'Order Status Updated',
         'Your order ' || v_order.id::TEXT || ' status is now ' || p_status,
         v_order.id
  FROM public.buyers AS b
  WHERE b.id = v_order.buyer_id;

  RETURN pg_catalog.jsonb_build_object('id', v_order.id, 'status', p_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS u
    WHERE u.id = auth.uid() AND u.role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.admin_set_verification(
  p_subject_type TEXT,
  p_subject_id UUID,
  p_status TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_role TEXT;
  v_user_id UUID;
  v_result JSONB;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT u.role INTO v_role
  FROM public.users AS u
  WHERE u.id = v_actor
  FOR SHARE;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('verified', 'rejected', 'pending') THEN
    RAISE EXCEPTION 'INVALID_VERIFICATION_STATUS';
  END IF;

  IF p_subject_type = 'farmer' THEN
    SELECT f.user_id INTO v_user_id
    FROM public.farmers AS f
    WHERE f.id = p_subject_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'FARMER_NOT_FOUND';
    END IF;

    UPDATE public.farmers
    SET verification_status = p_status,
        updated_at = pg_catalog.now()
    WHERE id = p_subject_id;

    UPDATE public.users
    SET is_verified = (p_status = 'verified'),
        updated_at = pg_catalog.now()
    WHERE id = v_user_id;

    v_result := pg_catalog.jsonb_build_object(
      'subject_type', p_subject_type,
      'subject_id', p_subject_id,
      'status', p_status,
      'is_verified', p_status = 'verified'
    );
  ELSIF p_subject_type = 'user' THEN
    IF p_status NOT IN ('verified', 'rejected') THEN
      RAISE EXCEPTION 'INVALID_VERIFICATION_STATUS';
    END IF;

    UPDATE public.users
    SET is_verified = (p_status = 'verified'),
        updated_at = pg_catalog.now()
    WHERE id = p_subject_id
      AND role = 'buyer'
    RETURNING pg_catalog.jsonb_build_object(
      'subject_type', p_subject_type,
      'subject_id', id,
      'status', CASE WHEN is_verified THEN 'verified' ELSE 'rejected' END,
      'is_verified', is_verified
    ) INTO v_result;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'BUYER_NOT_FOUND';
    END IF;
  ELSE
    RAISE EXCEPTION 'INVALID_SUBJECT_TYPE';
  END IF;

  RETURN v_result;
END;
$$;

-- Only the local, explicit demo setup script can reconcile seeded IDs with Auth IDs.
CREATE OR REPLACE FUNCTION public.link_demo_auth_identity(
  p_email TEXT,
  p_auth_user_id UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $$
DECLARE
  v_expected_role TEXT;
  v_old_id UUID;
BEGIN
  v_expected_role := CASE p_email
    WHEN 'farmer1@demo.com' THEN 'farmer'
    WHEN 'farmer2@demo.com' THEN 'farmer'
    WHEN 'farmer3@demo.com' THEN 'farmer'
    WHEN 'buyer1@demo.com' THEN 'buyer'
    WHEN 'buyer2@demo.com' THEN 'buyer'
    WHEN 'admin@demo.com' THEN 'admin'
    ELSE NULL
  END;

  IF v_expected_role IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.users AS au
    WHERE au.id = p_auth_user_id AND au.email = p_email
  ) THEN
    RAISE EXCEPTION 'INVALID_DEMO_AUTH_IDENTITY';
  END IF;

  SELECT u.id INTO v_old_id
  FROM public.users AS u
  WHERE u.email = p_email AND u.role = v_expected_role
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEMO_PUBLIC_USER_NOT_FOUND_OR_ROLE_MISMATCH';
  END IF;

  IF v_old_id = p_auth_user_id THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.users AS u
    WHERE u.id = p_auth_user_id AND u.email <> p_email
  ) THEN
    RAISE EXCEPTION 'AUTH_ID_ALREADY_LINKED_TO_DIFFERENT_USER';
  END IF;

  UPDATE public.users
  SET email = 'demo-link-' || v_old_id::TEXT || '@invalid.local'
  WHERE id = v_old_id;

  INSERT INTO public.users (id, email, phone, password_hash, role, is_verified, created_at, updated_at)
  SELECT p_auth_user_id, p_email, u.phone, u.password_hash, u.role,
         u.is_verified, u.created_at, u.updated_at
  FROM public.users AS u
  WHERE u.id = v_old_id
  ON CONFLICT DO NOTHING;

  IF NOT EXISTS (
    SELECT 1 FROM public.users AS u
    WHERE u.id = p_auth_user_id AND u.email = p_email
  ) THEN
    RAISE EXCEPTION 'DEMO_AUTH_LINK_FAILED';
  END IF;

  UPDATE public.farmers SET user_id = p_auth_user_id WHERE user_id = v_old_id;
  UPDATE public.buyers SET user_id = p_auth_user_id WHERE user_id = v_old_id;
  UPDATE public.notifications SET user_id = p_auth_user_id WHERE user_id = v_old_id;
  DELETE FROM public.users WHERE id = v_old_id;
END;
$$;

ALTER FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.is_admin() OWNER TO postgres;
ALTER FUNCTION public.admin_set_verification(TEXT, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.link_demo_auth_identity(TEXT, UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_verification(TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.link_demo_auth_identity(TEXT, UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_verification(TEXT, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_demo_auth_identity(TEXT, UUID) TO service_role;

REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "Users can update own profile" ON public.users;
DROP POLICY IF EXISTS "Farmers can update own profile" ON public.farmers;
DROP POLICY IF EXISTS "Buyers can update own profile" ON public.buyers;
DROP POLICY IF EXISTS "Farmers can insert own products" ON public.products;
DROP POLICY IF EXISTS "Farmers can update own products" ON public.products;
DROP POLICY IF EXISTS "Buyers can insert orders" ON public.orders;
DROP POLICY IF EXISTS "Buyers can update own orders" ON public.orders;
DROP POLICY IF EXISTS "System can insert order items" ON public.order_items;
DROP POLICY IF EXISTS "System can insert logistics routes" ON public.logistics_routes;
DROP POLICY IF EXISTS "System can insert route stops" ON public.route_stops;
DROP POLICY IF EXISTS "System can insert notifications" ON public.notifications;

DROP POLICY IF EXISTS "Users can update own notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users can mark own notifications read" ON public.notifications;
CREATE POLICY "Users can mark own notifications read" ON public.notifications
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.users FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.farmers FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.buyers FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.products FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.orders FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.order_items FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.notifications FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.logistics_routes FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.route_stops FROM PUBLIC, anon, authenticated;

GRANT UPDATE (is_read) ON TABLE public.notifications TO authenticated;
