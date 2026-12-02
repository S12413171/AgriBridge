-- Repeatable SIH demo seed. All entity identifiers are UUIDs.

INSERT INTO users (id, email, phone, password_hash, role, is_verified) VALUES
('f123e456-7890-1234-5678-901234567890', 'farmer1@demo.com', '9876543210', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'farmer', true),
('f234e567-8901-2345-6789-012345678901', 'farmer2@demo.com', '9876543211', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'farmer', true),
('f345e678-9012-3456-7890-123456789012', 'farmer3@demo.com', '9876543212', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'farmer', true),
('b456e789-0123-4567-8901-234567890123', 'buyer1@demo.com', '9876543213', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'buyer', true),
('b567e890-1234-5678-9012-345678901234', 'buyer2@demo.com', '9876543214', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'buyer', true),
('a678e901-2345-6789-0123-456789012345', 'admin@demo.com', '9876543215', '$2b$10$kFTSroCQdwDvQFcUzc.PtucjfENn3f3SvO.7p2kIWL3en4yywtvXe', 'admin', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO farmers (id, user_id, name, type, fpo_name, location_lat, location_lng, address, district, state, pincode, verification_status, total_earnings, rating, total_orders) VALUES
('10000000-0000-4000-8000-000000000001', 'f123e456-7890-1234-5678-901234567890', 'Ramesh Kumar', 'individual', NULL, 19.0760, 72.8777, 'Village Road, Nashik', 'Nashik', 'Maharashtra', '422003', 'verified', 150000, 4.5, 25),
('10000000-0000-4000-8000-000000000002', 'f234e567-8901-2345-6789-012345678901', 'Suresh FPO', 'fpo', 'Nashik Farmers Cooperative', 19.0860, 72.8877, 'FPO Office, Nashik', 'Nashik', 'Maharashtra', '422004', 'verified', 320000, 4.8, 45),
('10000000-0000-4000-8000-000000000003', 'f345e678-9012-3456-7890-123456789012', 'Priya Singh', 'individual', NULL, 19.0960, 72.8977, 'Farm Road, Pune', 'Pune', 'Maharashtra', '411045', 'verified', 95000, 4.2, 18)
ON CONFLICT (id) DO NOTHING;

INSERT INTO buyers (id, user_id, name, type, business_name, location_lat, location_lng, address, district, state, pincode, total_savings, total_orders) VALUES
('20000000-0000-4000-8000-000000000001', 'b456e789-0123-4567-8901-234567890123', 'Amit Sharma', 'wholesaler', 'Sharma Traders', 19.0330, 73.0297, 'Market Area, Thane', 'Thane', 'Maharashtra', '400601', 45000, 30),
('20000000-0000-4000-8000-000000000002', 'b567e890-1234-5678-9012-345678901234', 'Restaurant Green', 'institution', 'Green Kitchen Pvt Ltd', 18.9402, 72.8344, 'Industrial Area, Mumbai', 'Mumbai', 'Maharashtra', '400093', 28000, 15)
ON CONFLICT (id) DO NOTHING;

INSERT INTO products (id, farmer_id, name, category, variety, quantity, unit, price_per_unit, harvest_date, availability_date, is_available, quality_grade, description, min_order_quantity) VALUES
('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Tomatoes', 'Vegetables', 'Roma', 500, 'kg', 25, '2026-09-10', '2026-09-13', true, 'A', 'Fresh Roma tomatoes, perfect for cooking', 50),
('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'Tomatoes', 'Vegetables', 'Hybrid', 300, 'kg', 22, '2026-09-11', '2026-09-13', true, 'A', 'High-yield hybrid tomatoes', 30),
('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'Tomatoes', 'Vegetables', 'Cherry', 200, 'kg', 35, '2026-09-12', '2026-09-14', true, 'A', 'Sweet cherry tomatoes', 20),
('30000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001', 'Onions', 'Vegetables', 'Red', 400, 'kg', 18, '2026-09-08', '2026-09-13', true, 'A', 'Fresh red onions', 40),
('30000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000002', 'Potatoes', 'Vegetables', 'Jyoti', 600, 'kg', 15, '2026-09-09', '2026-09-13', true, 'A', 'Premium Jyoti potatoes', 50),
('30000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000003', 'Carrots', 'Vegetables', 'Local', 250, 'kg', 30, '2026-09-10', '2026-09-13', true, 'B', 'Fresh local carrots', 25),
('30000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000001', 'Cabbage', 'Vegetables', 'Green', 300, 'kg', 20, '2026-09-11', '2026-09-14', true, 'A', 'Fresh green cabbage', 30),
('30000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000002', 'Cauliflower', 'Vegetables', 'Snowball', 200, 'kg', 28, '2026-09-12', '2026-09-14', true, 'A', 'Premium snowball cauliflower', 20)
ON CONFLICT (id) DO NOTHING;

INSERT INTO orders (id, buyer_id, status, total_amount, logistics_cost, logistics_savings, intermediary_savings)
VALUES ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'delivered', 19100, 1200, 800, 2500)
ON CONFLICT (id) DO NOTHING;

INSERT INTO order_items (id, order_id, product_id, farmer_id, quantity, unit, price_per_unit, subtotal) VALUES
('41000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 500, 'kg', 25, 12500),
('41000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 300, 'kg', 22, 6600)
ON CONFLICT (id) DO NOTHING;

INSERT INTO logistics_routes (id, order_id, route_type, total_distance, estimated_duration, route_data, cost)
VALUES ('50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'optimized', 45.5, 120,
'{"stops":[{"order":1,"type":"pickup","farmer_id":"10000000-0000-4000-8000-000000000001"},{"order":2,"type":"pickup","farmer_id":"10000000-0000-4000-8000-000000000002"},{"order":3,"type":"delivery","buyer_id":"20000000-0000-4000-8000-000000000001"}]}', 1200)
ON CONFLICT (id) DO NOTHING;

INSERT INTO route_stops (id, route_id, stop_order, type, farmer_id, buyer_id, location_lat, location_lng, address, estimated_arrival, status) VALUES
('51000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 1, 'pickup', '10000000-0000-4000-8000-000000000001', NULL, 19.0760, 72.8777, 'Village Road, Nashik', '2026-09-13T09:00:00', 'completed'),
('51000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000001', 2, 'pickup', '10000000-0000-4000-8000-000000000002', NULL, 19.0860, 72.8877, 'FPO Office, Nashik', '2026-09-13T09:45:00', 'completed'),
('51000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000001', 3, 'delivery', NULL, '20000000-0000-4000-8000-000000000001', 19.0330, 73.0297, 'Market Area, Thane', '2026-09-13T11:00:00', 'completed')
ON CONFLICT (id) DO NOTHING;

INSERT INTO demand_history (product_name, date, quantity, region) VALUES
('Tomatoes', '2026-06-01', 4500, 'Maharashtra'), ('Tomatoes', '2026-06-02', 4600, 'Maharashtra'),
('Tomatoes', '2026-06-03', 4550, 'Maharashtra'), ('Tomatoes', '2026-06-04', 4700, 'Maharashtra'),
('Tomatoes', '2026-06-05', 4800, 'Maharashtra'), ('Onions', '2026-06-01', 3800, 'Maharashtra'),
('Onions', '2026-06-02', 3900, 'Maharashtra'), ('Potatoes', '2026-06-01', 5200, 'Maharashtra'),
('Potatoes', '2026-06-02', 5300, 'Maharashtra')
ON CONFLICT (product_name, date, region) DO NOTHING;

INSERT INTO demand_forecasts (product_name, forecast_date, predicted_quantity, confidence_level, trend, region, model_version) VALUES
('Tomatoes', '2026-09-14', 5400, 85, 'increasing', 'Maharashtra', 'v1.0'),
('Tomatoes', '2026-09-15', 5450, 84, 'increasing', 'Maharashtra', 'v1.0'),
('Onions', '2026-09-14', 4200, 88, 'stable', 'Maharashtra', 'v1.0'),
('Potatoes', '2026-09-14', 5600, 90, 'increasing', 'Maharashtra', 'v1.0')
ON CONFLICT (product_name, forecast_date, region) DO NOTHING;

INSERT INTO platform_analytics (date, total_farmers, total_buyers, total_orders, total_produce_traded, total_farmer_earnings, total_buyer_savings, total_logistics_savings, intermediaries_avoided)
VALUES ('2026-09-13', 3, 2, 13, 19000, 475000, 15200, 3800, 38)
ON CONFLICT (date) DO NOTHING;

INSERT INTO notifications (user_id, type, title, message, is_read, related_order_id)
SELECT 'f123e456-7890-1234-5678-901234567890', 'order', 'New Order Received', 'You have received a new order for 500kg of tomatoes', false, '40000000-0000-4000-8000-000000000001'
WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id='f123e456-7890-1234-5678-901234567890' AND related_order_id='40000000-0000-4000-8000-000000000001');

INSERT INTO notifications (user_id, type, title, message, is_read, related_order_id)
SELECT 'f234e567-8901-2345-6789-012345678901', 'order', 'New Order Received', 'You have received a new order for 300kg of tomatoes', false, '40000000-0000-4000-8000-000000000001'
WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id='f234e567-8901-2345-6789-012345678901' AND related_order_id='40000000-0000-4000-8000-000000000001');

INSERT INTO notifications (user_id, type, title, message, is_read, related_order_id)
SELECT 'b456e789-0123-4567-8901-234567890123', 'order', 'Order Delivered', 'Your order for 800kg of tomatoes has been delivered', false, '40000000-0000-4000-8000-000000000001'
WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id='b456e789-0123-4567-8901-234567890123' AND related_order_id='40000000-0000-4000-8000-000000000001');
