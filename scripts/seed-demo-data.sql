\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  v_seed RECORD;
BEGIN
  FOR v_seed IN
    SELECT * FROM (VALUES
      ('f123e456-7890-1234-5678-901234567890'::UUID, 'farmer1@demo.com', 'farmer'),
      ('f234e567-8901-2345-6789-012345678901'::UUID, 'farmer2@demo.com', 'farmer'),
      ('f345e678-9012-3456-7890-123456789012'::UUID, 'farmer3@demo.com', 'farmer'),
      ('b456e789-0123-4567-8901-234567890123'::UUID, 'buyer1@demo.com', 'buyer'),
      ('b567e890-1234-5678-9012-345678901234'::UUID, 'buyer2@demo.com', 'buyer'),
      ('a678e901-2345-6789-0123-456789012345'::UUID, 'admin@demo.com', 'admin')
    ) AS demo(id, email, role)
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.users AS u
      WHERE (u.id = v_seed.id AND u.email <> v_seed.email)
         OR (u.email = v_seed.email AND u.role <> v_seed.role)
    ) THEN
      RAISE EXCEPTION 'Demo seed identity conflict for %; no data was overwritten', v_seed.email;
    END IF;
  END LOOP;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('10000000-0000-4000-8000-000000000001'::UUID, 'farmer1@demo.com'),
      ('10000000-0000-4000-8000-000000000002'::UUID, 'farmer2@demo.com'),
      ('10000000-0000-4000-8000-000000000003'::UUID, 'farmer3@demo.com')
    ) AS seed(id, email)
    JOIN public.users AS u ON u.email = seed.email AND u.role = 'farmer'
    JOIN public.farmers AS f ON f.user_id = u.id
    WHERE f.id <> seed.id
  ) OR EXISTS (
    SELECT 1
    FROM (VALUES
      ('10000000-0000-4000-8000-000000000001'::UUID, 'farmer1@demo.com'),
      ('10000000-0000-4000-8000-000000000002'::UUID, 'farmer2@demo.com'),
      ('10000000-0000-4000-8000-000000000003'::UUID, 'farmer3@demo.com')
    ) AS seed(id, email)
    LEFT JOIN public.users AS u ON u.email = seed.email AND u.role = 'farmer'
    JOIN public.farmers AS f ON f.id = seed.id
    WHERE u.id IS NULL OR f.user_id <> u.id
  ) THEN
    RAISE EXCEPTION 'A demo farmer natural key conflicts with an existing profile; no data was overwritten';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('20000000-0000-4000-8000-000000000001'::UUID, 'buyer1@demo.com'),
      ('20000000-0000-4000-8000-000000000002'::UUID, 'buyer2@demo.com')
    ) AS seed(id, email)
    JOIN public.users AS u ON u.email = seed.email AND u.role = 'buyer'
    JOIN public.buyers AS b ON b.user_id = u.id
    WHERE b.id <> seed.id
  ) OR EXISTS (
    SELECT 1
    FROM (VALUES
      ('20000000-0000-4000-8000-000000000001'::UUID, 'buyer1@demo.com'),
      ('20000000-0000-4000-8000-000000000002'::UUID, 'buyer2@demo.com')
    ) AS seed(id, email)
    LEFT JOIN public.users AS u ON u.email = seed.email AND u.role = 'buyer'
    JOIN public.buyers AS b ON b.id = seed.id
    WHERE u.id IS NULL OR b.user_id <> u.id
  ) THEN
    RAISE EXCEPTION 'A demo buyer natural key conflicts with an existing profile; no data was overwritten';
  END IF;
END;
$$;

INSERT INTO public.users (id, email, phone, password_hash, role, is_verified) VALUES
('f123e456-7890-1234-5678-901234567890', 'farmer1@demo.com', '9876543210', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'farmer', TRUE),
('f234e567-8901-2345-6789-012345678901', 'farmer2@demo.com', '9876543211', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'farmer', TRUE),
('f345e678-9012-3456-7890-123456789012', 'farmer3@demo.com', '9876543212', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'farmer', TRUE),
('b456e789-0123-4567-8901-234567890123', 'buyer1@demo.com', '9876543213', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'buyer', TRUE),
('b567e890-1234-5678-9012-345678901234', 'buyer2@demo.com', '9876543214', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'buyer', TRUE),
('a678e901-2345-6789-0123-456789012345', 'admin@demo.com', '9876543215', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'admin', TRUE)
ON CONFLICT DO NOTHING;

INSERT INTO public.farmers (
  id, user_id, name, type, fpo_name, location_lat, location_lng, address,
  district, state, pincode, verification_status, total_earnings, rating, total_orders
)
SELECT seed.id, u.id, seed.name, seed.type, seed.fpo_name, seed.lat, seed.lng,
       seed.address, seed.district, seed.state, seed.pincode, 'verified',
       seed.earnings, seed.rating, seed.total_orders
FROM (VALUES
  ('10000000-0000-4000-8000-000000000001'::UUID, 'farmer1@demo.com', 'Ramesh Kumar', 'individual', NULL, 19.0760, 72.8777, 'Village Road, Nashik', 'Nashik', 'Maharashtra', '422003', 150000, 4.5, 25),
  ('10000000-0000-4000-8000-000000000002'::UUID, 'farmer2@demo.com', 'Suresh FPO', 'fpo', 'Nashik Farmers Cooperative', 19.0860, 72.8877, 'FPO Office, Nashik', 'Nashik', 'Maharashtra', '422004', 320000, 4.8, 45),
  ('10000000-0000-4000-8000-000000000003'::UUID, 'farmer3@demo.com', 'Priya Singh', 'individual', NULL, 19.0960, 72.8977, 'Farm Road, Pune', 'Pune', 'Maharashtra', '411045', 95000, 4.2, 18)
) AS seed(id, email, name, type, fpo_name, lat, lng, address, district, state, pincode, earnings, rating, total_orders)
JOIN public.users AS u ON u.email = seed.email AND u.role = 'farmer'
ON CONFLICT DO NOTHING;

INSERT INTO public.buyers (
  id, user_id, name, type, business_name, location_lat, location_lng, address,
  district, state, pincode, total_savings, total_orders
)
SELECT seed.id, u.id, seed.name, seed.type, seed.business_name, seed.lat, seed.lng,
       seed.address, seed.district, seed.state, seed.pincode, seed.savings, seed.total_orders
FROM (VALUES
  ('20000000-0000-4000-8000-000000000001'::UUID, 'buyer1@demo.com', 'Amit Sharma', 'wholesaler', 'Sharma Traders', 19.0330, 73.0297, 'Market Area, Thane', 'Thane', 'Maharashtra', '400601', 45000, 30),
  ('20000000-0000-4000-8000-000000000002'::UUID, 'buyer2@demo.com', 'Restaurant Green', 'institution', 'Green Kitchen Pvt Ltd', 18.9402, 72.8344, 'Industrial Area, Mumbai', 'Mumbai', 'Maharashtra', '400093', 28000, 15)
) AS seed(id, email, name, type, business_name, lat, lng, address, district, state, pincode, savings, total_orders)
JOIN public.users AS u ON u.email = seed.email AND u.role = 'buyer'
ON CONFLICT DO NOTHING;

INSERT INTO public.products (
  id, farmer_id, name, category, variety, quantity, unit, price_per_unit,
  harvest_date, availability_date, is_available, quality_grade, description, min_order_quantity
) VALUES
('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Tomatoes', 'Vegetables', 'Roma', 500, 'kg', 25, '2026-09-10', '2026-09-13', TRUE, 'A', 'Fresh Roma tomatoes, perfect for cooking', 50),
('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'Tomatoes', 'Vegetables', 'Hybrid', 300, 'kg', 22, '2026-09-11', '2026-09-13', TRUE, 'A', 'High-yield hybrid tomatoes', 30),
('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'Tomatoes', 'Vegetables', 'Cherry', 200, 'kg', 35, '2026-09-12', '2026-09-14', TRUE, 'A', 'Sweet cherry tomatoes', 20),
('30000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001', 'Onions', 'Vegetables', 'Red', 400, 'kg', 18, '2026-09-08', '2026-09-13', TRUE, 'A', 'Fresh red onions', 40),
('30000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000002', 'Potatoes', 'Vegetables', 'Jyoti', 600, 'kg', 15, '2026-09-09', '2026-09-13', TRUE, 'A', 'Premium Jyoti potatoes', 50),
('30000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000003', 'Carrots', 'Vegetables', 'Local', 250, 'kg', 30, '2026-09-10', '2026-09-13', TRUE, 'B', 'Fresh local carrots', 25),
('30000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000001', 'Cabbage', 'Vegetables', 'Green', 300, 'kg', 20, '2026-09-11', '2026-09-14', TRUE, 'A', 'Fresh green cabbage', 30),
('30000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000002', 'Cauliflower', 'Vegetables', 'Snowball', 200, 'kg', 28, '2026-09-12', '2026-09-14', TRUE, 'A', 'Premium snowball cauliflower', 20)
ON CONFLICT DO NOTHING;

INSERT INTO public.orders (id, buyer_id, status, total_amount, logistics_cost, logistics_savings, intermediary_savings)
VALUES ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'delivered', 19100, 1200, 800, 2500)
ON CONFLICT DO NOTHING;

INSERT INTO public.order_items (id, order_id, product_id, farmer_id, quantity, unit, price_per_unit, subtotal) VALUES
('41000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 500, 'kg', 25, 12500),
('41000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 300, 'kg', 22, 6600)
ON CONFLICT DO NOTHING;

INSERT INTO public.logistics_routes (id, order_id, route_type, total_distance, estimated_duration, route_data, cost)
VALUES (
  '50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
  'optimized', 45.5, 120,
  '{"stops":[{"order":1,"type":"pickup","farmer_id":"10000000-0000-4000-8000-000000000001"},{"order":2,"type":"pickup","farmer_id":"10000000-0000-4000-8000-000000000002"},{"order":3,"type":"delivery","buyer_id":"20000000-0000-4000-8000-000000000001"}]}',
  1200
)
ON CONFLICT DO NOTHING;

INSERT INTO public.route_stops (id, route_id, stop_order, type, farmer_id, buyer_id, location_lat, location_lng, address, estimated_arrival, status) VALUES
('51000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 1, 'pickup', '10000000-0000-4000-8000-000000000001', NULL, 19.0760, 72.8777, 'Village Road, Nashik', '2026-09-13T09:00:00', 'completed'),
('51000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000001', 2, 'pickup', '10000000-0000-4000-8000-000000000002', NULL, 19.0860, 72.8877, 'FPO Office, Nashik', '2026-09-13T09:45:00', 'completed'),
('51000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000001', 3, 'delivery', NULL, '20000000-0000-4000-8000-000000000001', 19.0330, 73.0297, 'Market Area, Thane', '2026-09-13T11:00:00', 'completed')
ON CONFLICT DO NOTHING;

INSERT INTO public.demand_history (product_name, date, quantity, region) VALUES
('Tomatoes', '2026-06-01', 4500, 'Maharashtra'), ('Tomatoes', '2026-06-02', 4600, 'Maharashtra'),
('Tomatoes', '2026-06-03', 4550, 'Maharashtra'), ('Tomatoes', '2026-06-04', 4700, 'Maharashtra'),
('Tomatoes', '2026-06-05', 4800, 'Maharashtra'), ('Onions', '2026-06-01', 3800, 'Maharashtra'),
('Onions', '2026-06-02', 3900, 'Maharashtra'), ('Potatoes', '2026-06-01', 5200, 'Maharashtra'),
('Potatoes', '2026-06-02', 5300, 'Maharashtra')
ON CONFLICT DO NOTHING;

INSERT INTO public.demand_forecasts (product_name, forecast_date, predicted_quantity, confidence_level, trend, region, model_version) VALUES
('Tomatoes', '2026-09-14', 5400, 85, 'increasing', 'Maharashtra', 'v1.0'),
('Tomatoes', '2026-09-15', 5450, 84, 'increasing', 'Maharashtra', 'v1.0'),
('Onions', '2026-09-14', 4200, 88, 'stable', 'Maharashtra', 'v1.0'),
('Potatoes', '2026-09-14', 5600, 90, 'increasing', 'Maharashtra', 'v1.0')
ON CONFLICT DO NOTHING;

INSERT INTO public.platform_analytics (date, total_farmers, total_buyers, total_orders, total_produce_traded, total_farmer_earnings, total_buyer_savings, total_logistics_savings, intermediaries_avoided)
VALUES ('2026-09-13', 3, 2, 13, 19000, 475000, 15200, 3800, 38)
ON CONFLICT DO NOTHING;

INSERT INTO public.notifications (user_id, type, title, message, is_read, related_order_id)
SELECT u.id, 'order', 'New Order Received', 'You have received a new order for 500kg of tomatoes', FALSE, '40000000-0000-4000-8000-000000000001'
FROM public.users AS u
WHERE u.email = 'farmer1@demo.com'
  AND NOT EXISTS (
    SELECT 1 FROM public.notifications AS n
    WHERE n.user_id = u.id AND n.related_order_id = '40000000-0000-4000-8000-000000000001'
  );

INSERT INTO public.notifications (user_id, type, title, message, is_read, related_order_id)
SELECT u.id, 'order', 'New Order Received', 'You have received a new order for 300kg of tomatoes', FALSE, '40000000-0000-4000-8000-000000000001'
FROM public.users AS u
WHERE u.email = 'farmer2@demo.com'
  AND NOT EXISTS (
    SELECT 1 FROM public.notifications AS n
    WHERE n.user_id = u.id AND n.related_order_id = '40000000-0000-4000-8000-000000000001'
  );

INSERT INTO public.notifications (user_id, type, title, message, is_read, related_order_id)
SELECT u.id, 'order', 'Order Delivered', 'Your order for 800kg of tomatoes has been delivered', FALSE, '40000000-0000-4000-8000-000000000001'
FROM public.users AS u
WHERE u.email = 'buyer1@demo.com'
  AND NOT EXISTS (
    SELECT 1 FROM public.notifications AS n
    WHERE n.user_id = u.id AND n.related_order_id = '40000000-0000-4000-8000-000000000001'
  );

COMMIT;
