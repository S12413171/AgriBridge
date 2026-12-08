\set ON_ERROR_STOP on

DO $fixture$
DECLARE
  v_last_month_end DATE := date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::DATE)::DATE - 1;
BEGIN
  INSERT INTO public.users (id, email, password_hash, role, is_verified)
  SELECT
    ('d14b0000-0000-4000-8000-' || lpad(n::TEXT, 12, '0'))::UUID,
    CASE WHEN n = 6 THEN 'demo-buyer@validation.invalid' ELSE 'buyer-' || n || '@validation.invalid' END,
    'local-validation', 'buyer', TRUE
  FROM generate_series(1, 6) AS n;

  INSERT INTO public.users (id, email, password_hash, role, is_verified)
  SELECT
    ('f14b0000-0000-4000-8000-' || lpad(n::TEXT, 12, '0'))::UUID,
    CASE WHEN n = 6 THEN 'demo-inventory@validation.invalid' ELSE 'farmer-' || n || '@validation.invalid' END,
    'local-validation', 'farmer', TRUE
  FROM generate_series(1, 6) AS n;

  INSERT INTO public.farmers (id, user_id, name, type, verification_status)
  SELECT
    ('a14b0000-0000-4000-8000-' || lpad(n::TEXT, 12, '0'))::UUID,
    ('f14b0000-0000-4000-8000-' || lpad(n::TEXT, 12, '0'))::UUID,
    'Validation Farmer ' || n, 'individual', 'verified'
  FROM generate_series(1, 6) AS n;

  INSERT INTO public.buyers (id, user_id, name, type)
  SELECT
    ('e14b0000-0000-4000-8000-' || lpad(n::TEXT, 12, '0'))::UUID,
    ('d14b0000-0000-4000-8000-' || lpad(n::TEXT, 12, '0'))::UUID,
    'Validation Buyer ' || n, 'retailer'
  FROM generate_series(1, 6) AS n;

  INSERT INTO public.products (
    id, farmer_id, name, category, quantity, unit, price_per_unit,
    availability_date, is_available, min_order_quantity
  )
  SELECT
    ('c14b0000-0000-4000-8000-' || lpad(n::TEXT, 12, '0'))::UUID,
    ('a14b0000-0000-4000-8000-' || lpad(n::TEXT, 12, '0'))::UUID,
    'Tomatoes', 'vegetable', 100, 'kg', 10, CURRENT_DATE, TRUE, 1
  FROM generate_series(1, 5) AS n;

  INSERT INTO public.products (
    id, farmer_id, name, category, quantity, unit, price_per_unit,
    availability_date, is_available, min_order_quantity
  ) VALUES
    ('c14b0000-0000-4000-8000-000000000006', 'a14b0000-0000-4000-8000-000000000006', 'Tomatoes', 'vegetable', 9999, 'kg', 10, CURRENT_DATE, TRUE, 1),
    ('c14b0000-0000-4000-8000-000000000011', 'a14b0000-0000-4000-8000-000000000001', 'Onions', 'vegetable', 1, 'quintal', 10, CURRENT_DATE, FALSE, 1),
    ('c14b0000-0000-4000-8000-000000000012', 'a14b0000-0000-4000-8000-000000000001', 'Potatoes', 'vegetable', 1, 'tonne', 10, CURRENT_DATE, FALSE, 1),
    ('c14b0000-0000-4000-8000-000000000013', 'a14b0000-0000-4000-8000-000000000001', 'Carrot', 'vegetable', 1, 'dozen', 10, CURRENT_DATE, FALSE, 1),
    ('c14b0000-0000-4000-8000-000000000014', 'a14b0000-0000-4000-8000-000000000001', 'Brinjal', 'vegetable', 1, 'kg', 10, CURRENT_DATE, FALSE, 1),
    ('c14b0000-0000-4000-8000-000000000015', 'a14b0000-0000-4000-8000-000000000001', 'Legacy Crop', 'vegetable', 100, 'kg', 10, CURRENT_DATE, FALSE, 1);

  INSERT INTO public.orders (id, buyer_id, status, total_amount, created_at)
  SELECT
    ('b14b0000-0000-4000-8000-' || lpad(f.order_no::TEXT, 12, '0'))::UUID,
    ('e14b0000-0000-4000-8000-' || lpad(f.buyer_no::TEXT, 12, '0'))::UUID,
    f.order_status, 0,
    ((v_last_month_end - f.days_before_end)::TIMESTAMP + TIME '12:00')
      AT TIME ZONE 'Asia/Kolkata'
  FROM (VALUES
    (1, 1, 'pending', 10), (2, 2, 'pending', 10), (3, 3, 'pending', 10),
    (4, 4, 'pending', 10), (5, 5, 'pending', 10),
    (11, 1, 'pending', 10), (12, 2, 'pending', 10), (13, 3, 'pending', 10),
    (14, 4, 'pending', 10), (15, 5, 'pending', 10),
    (21, 1, 'pending', 10), (22, 2, 'pending', 10), (23, 3, 'pending', 10),
    (24, 4, 'pending', 10), (25, 5, 'pending', 10),
    (31, 1, 'pending', 10), (32, 2, 'pending', 10), (33, 3, 'pending', 10),
    (34, 4, 'pending', 10), (35, 5, 'pending', 10),
    (41, 1, 'pending', 10), (42, 2, 'pending', 10), (43, 3, 'pending', 10),
    (44, 4, 'pending', 10), (45, 5, 'pending', 10),
    (46, 1, 'pending', 8), (47, 2, 'pending', 8), (48, 3, 'pending', 8), (49, 4, 'pending', 8),
    (101, 1, 'cancelled', 10), (102, 2, 'pending', 10), (103, 3, 'rejected', 10),
    (104, 6, 'pending', 10), (105, 4, 'pending', 10), (106, 1, 'pending', 10)
  ) AS f(order_no, buyer_no, order_status, days_before_end);

  INSERT INTO public.order_items (
    order_id, product_id, farmer_id, quantity, unit, price_per_unit, subtotal
  )
  SELECT
    ('b14b0000-0000-4000-8000-' || lpad(f.order_no::TEXT, 12, '0'))::UUID,
    ('c14b0000-0000-4000-8000-' || lpad(f.product_no::TEXT, 12, '0'))::UUID,
    ('a14b0000-0000-4000-8000-' || lpad(f.farmer_no::TEXT, 12, '0'))::UUID,
    f.quantity, f.unit, 10, f.quantity * 10
  FROM (VALUES
    (1, 1, 1, 2::NUMERIC, 'kg'), (1, 2, 2, 3::NUMERIC, 'kg'),
    (2, 1, 1, 2::NUMERIC, 'kg'), (3, 1, 1, 2::NUMERIC, 'kg'),
    (4, 1, 1, 2::NUMERIC, 'kg'), (5, 1, 1, 2::NUMERIC, 'kg'),
    (11, 11, 1, 1::NUMERIC, 'quintal'), (12, 11, 1, 1::NUMERIC, 'quintal'),
    (13, 11, 1, 1::NUMERIC, 'quintal'), (14, 11, 1, 1::NUMERIC, 'quintal'),
    (15, 11, 1, 1::NUMERIC, 'quintal'),
    (21, 12, 1, 2::NUMERIC, 'tonne'), (22, 12, 1, 2::NUMERIC, 'tonne'),
    (23, 12, 1, 2::NUMERIC, 'tonne'), (24, 12, 1, 2::NUMERIC, 'tonne'),
    (25, 12, 1, 2::NUMERIC, 'tonne'),
    (31, 13, 1, 3::NUMERIC, 'dozen'), (32, 13, 1, 3::NUMERIC, 'dozen'),
    (33, 13, 1, 3::NUMERIC, 'dozen'), (34, 13, 1, 3::NUMERIC, 'dozen'),
    (35, 13, 1, 3::NUMERIC, 'dozen'),
    (41, 14, 1, 1::NUMERIC, 'kg'), (42, 14, 1, 1::NUMERIC, 'kg'),
    (43, 14, 1, 1::NUMERIC, 'kg'), (44, 14, 1, 1::NUMERIC, 'kg'),
    (45, 14, 1, 1::NUMERIC, 'kg'), (46, 14, 1, 1::NUMERIC, 'kg'),
    (47, 14, 1, 1::NUMERIC, 'kg'), (48, 14, 1, 1::NUMERIC, 'kg'),
    (49, 14, 1, 1::NUMERIC, 'kg'),
    (101, 1, 1, 999::NUMERIC, 'kg'), (102, 1, 1, 1000::NUMERIC, 'kg'),
    (103, 1, 1, 500::NUMERIC, 'kg'), (104, 6, 6, 400::NUMERIC, 'kg'),
    (105, 1, 1, 300::NUMERIC, 'kg'), (106, 15, 1, 1::NUMERIC, 'kg')
  ) AS f(order_no, product_no, farmer_no, quantity, unit);

  UPDATE public.order_supplier_allocations
  SET status = 'delivered'
  WHERE order_id = 'b14b0000-0000-4000-8000-000000000001';

  UPDATE public.order_supplier_allocations
  SET status = 'rejected'
  WHERE order_id = 'b14b0000-0000-4000-8000-000000000102';

  UPDATE public.products
  SET name = 'Catalog Rename Before Migration'
  WHERE id = 'c14b0000-0000-4000-8000-000000000015';
END;
$fixture$;
