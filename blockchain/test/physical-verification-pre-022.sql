\set ON_ERROR_STOP on

TRUNCATE public.users CASCADE;

CREATE TABLE public.physical_verification_validation_fixture (
  order_id UUID NOT NULL,
  farmer_user_id UUID NOT NULL,
  farmer_id UUID NOT NULL,
  buyer_user_id UUID NOT NULL,
  buyer_id UUID NOT NULL,
  admin_user_id UUID NOT NULL,
  other_admin_user_id UUID NOT NULL,
  product_a_id UUID NOT NULL,
  product_b_id UUID NOT NULL,
  item_a_id UUID NOT NULL,
  item_b_id UUID NOT NULL
);

CREATE TABLE public.physical_verification_outbox_baseline (
  event_id UUID PRIMARY KEY,
  evidence_hash TEXT NOT NULL
);

CREATE TABLE public.physical_verification_snapshot_baseline (
  order_item_id UUID PRIMARY KEY,
  original_image_url TEXT,
  original_image_sha256 TEXT,
  assessment_sha256 TEXT
);

INSERT INTO public.users (id, email, password_hash, role, is_verified) VALUES
  ('51111111-1111-4111-8111-111111111111', 'physical-farmer@local.invalid', 'x', 'farmer', TRUE),
  ('52222222-2222-4222-8222-222222222222', 'physical-buyer@local.invalid', 'x', 'buyer', TRUE),
  ('53333333-3333-4333-8333-333333333333', 'physical-admin@local.invalid', 'x', 'admin', TRUE),
  ('54444444-4444-4444-8444-444444444444', 'physical-other-admin@local.invalid', 'x', 'admin', TRUE);

INSERT INTO public.farmers (
  id, user_id, name, type, verification_status, location_lat, location_lng, address
) VALUES (
  'a5111111-1111-4111-8111-111111111111', '51111111-1111-4111-8111-111111111111',
  'Physical Test Farm', 'individual', 'verified', 19.07600000, 72.87770000, 'Farmgate test address'
);

INSERT INTO public.buyers (
  id, user_id, name, type, location_lat, location_lng, address
) VALUES (
  'a5222222-2222-4222-8222-222222222222', '52222222-2222-4222-8222-222222222222',
  'Physical Test Buyer', 'retailer', 18.52040000, 73.85670000, 'Delivery test address'
);

INSERT INTO public.products (
  id, farmer_id, name, category, variety, quantity, unit, price_per_unit,
  availability_date, is_available, min_order_quantity, image_url, image_sha256
) VALUES
  ('a5333333-3333-4333-8333-333333333331', 'a5111111-1111-4111-8111-111111111111',
   'Order-Time Tomato', 'vegetable', 'Roma', 100, 'kg', 10, CURRENT_DATE, TRUE, 1,
   'https://images.local.invalid/tomato-original.jpg', repeat('1', 64)),
  ('a5333333-3333-4333-8333-333333333332', 'a5111111-1111-4111-8111-111111111111',
   'Order-Time Onion', 'vegetable', 'Red', 100, 'kg', 10, CURRENT_DATE, TRUE, 1,
   'https://images.local.invalid/onion-original.jpg', repeat('2', 64));

INSERT INTO public.product_quality_assessments (
  product_id, farmer_id, detected_count, fresh_count, defective_count,
  visible_freshness_percentage, detections, model_version, image_sha256
) VALUES
  ('a5333333-3333-4333-8333-333333333331', 'a5111111-1111-4111-8111-111111111111',
   2, 2, 0, 100, '[{"class":"tomato","confidence":0.99}]',
   'physical-validation-fixture-v1', repeat('3', 64)),
  ('a5333333-3333-4333-8333-333333333332', 'a5111111-1111-4111-8111-111111111111',
   2, 1, 1, 50, '[{"class":"onion","confidence":0.95}]',
   'physical-validation-fixture-v1', repeat('4', 64));

SELECT set_config('request.jwt.claim.sub', '52222222-2222-4222-8222-222222222222', FALSE);
SELECT (public.create_marketplace_order(
  jsonb_build_array(
    jsonb_build_object('product_id', 'a5333333-3333-4333-8333-333333333331', 'quantity', 2),
    jsonb_build_object('product_id', 'a5333333-3333-4333-8333-333333333332', 'quantity', 3)
  ),
  'Delivery test address', 18.5204, 73.8567, 'Physical verification validation', 'physical-validation-legacy'
)->>'id')::UUID AS order_id \gset

UPDATE public.products
SET name = CASE id
  WHEN 'a5333333-3333-4333-8333-333333333331'::UUID THEN 'Catalog Tomato Before Identity Migration'
  WHEN 'a5333333-3333-4333-8333-333333333332'::UUID THEN 'Catalog Onion Before Identity Migration'
END
WHERE id IN (
  'a5333333-3333-4333-8333-333333333331',
  'a5333333-3333-4333-8333-333333333332'
);

INSERT INTO public.physical_verification_validation_fixture (
  order_id, farmer_user_id, farmer_id, buyer_user_id, buyer_id,
  admin_user_id, other_admin_user_id, product_a_id, product_b_id, item_a_id, item_b_id
)
SELECT
  :'order_id'::UUID,
  farmer.user_id, farmer.id, buyer.user_id, buyer.id,
  '53333333-3333-4333-8333-333333333333',
  '54444444-4444-4444-8444-444444444444',
  'a5333333-3333-4333-8333-333333333331',
  'a5333333-3333-4333-8333-333333333332',
  item_a.id, item_b.id
FROM public.farmers AS farmer
JOIN public.buyers AS buyer ON buyer.user_id = '52222222-2222-4222-8222-222222222222'
JOIN public.order_items AS item_a
  ON item_a.order_id = :'order_id'::UUID
 AND item_a.product_id = 'a5333333-3333-4333-8333-333333333331'
JOIN public.order_items AS item_b
  ON item_b.order_id = :'order_id'::UUID
 AND item_b.product_id = 'a5333333-3333-4333-8333-333333333332'
WHERE farmer.user_id = '51111111-1111-4111-8111-111111111111';

INSERT INTO public.physical_verification_outbox_baseline (event_id, evidence_hash)
SELECT event.id, event.evidence_hash
FROM public.blockchain_traceability_outbox AS event
WHERE event.order_id = :'order_id'::UUID;

INSERT INTO public.physical_verification_snapshot_baseline (
  order_item_id, original_image_url, original_image_sha256, assessment_sha256
)
SELECT
  snapshot.order_item_id,
  snapshot.original_image_url,
  snapshot.original_image_sha256,
  encode(extensions.digest(
    convert_to(public.traceability_canonical_json(snapshot.original_quality_assessment), 'UTF8'),
    'sha256'
  ), 'hex')
FROM public.order_quality_evidence_snapshots AS snapshot
WHERE snapshot.order_id = :'order_id'::UUID;

DO $pre_migration$
BEGIN
  IF (SELECT count(*) FROM public.physical_verification_validation_fixture) <> 1
     OR (SELECT count(*) FROM public.physical_verification_outbox_baseline) = 0
     OR (SELECT count(*) FROM public.physical_verification_snapshot_baseline) <> 2 THEN
    RAISE EXCEPTION 'Physical verification pre-022 fixture did not capture expected order evidence';
  END IF;
  RAISE NOTICE 'Prepared legacy evidence and blockchain outbox baselines for migration 022';
END;
$pre_migration$;
