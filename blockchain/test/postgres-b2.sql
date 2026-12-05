\set ON_ERROR_STOP on

INSERT INTO public.users (id, email, password_hash, role, is_verified) VALUES
  ('11111111-1111-4111-8111-111111111111', 'b2-farmer-a@local.invalid', 'x', 'farmer', TRUE),
  ('22222222-2222-4222-8222-222222222222', 'b2-farmer-b@local.invalid', 'x', 'farmer', TRUE),
  ('33333333-3333-4333-8333-333333333333', 'b2-buyer@local.invalid', 'x', 'buyer', TRUE),
  ('44444444-4444-4444-8444-444444444444', 'b2-admin@local.invalid', 'x', 'admin', TRUE);

INSERT INTO public.farmers (id, user_id, name, type, verification_status, location_lat, location_lng, address)
VALUES
  ('a1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111',
   'B2 Farmer A', 'individual', 'verified', 19.07600000, 72.87770000, 'Local test address A'),
  ('a1000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222',
   'B2 Farmer B', 'individual', 'verified', 19.08600000, 72.88770000, 'Local test address B');

INSERT INTO public.buyers (id, user_id, name, type, location_lat, location_lng, address)
VALUES
  ('a1000000-0000-4000-8000-000000000003', '33333333-3333-4333-8333-333333333333',
   'B2 Buyer', 'retailer', 18.52040000, 73.85670000, 'Local test buyer address');

INSERT INTO public.products (
  id, farmer_id, name, category, variety, quantity, unit, price_per_unit,
  availability_date, is_available, min_order_quantity
) VALUES
  ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
   'Tomato', 'vegetable', 'Roma', 20, 'kg', 10, CURRENT_DATE, TRUE, 1),
  ('a2000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000001',
   'Tomato', 'vegetable', 'Cherry', 20, 'kg', 10, CURRENT_DATE, TRUE, 1),
  ('a2000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000002',
   'Onion', 'vegetable', 'Red', 20, 'kg', 10, CURRENT_DATE, TRUE, 1),
  ('a2000000-0000-4000-8000-000000000004', 'a1000000-0000-4000-8000-000000000001',
   'Spare Tomato', 'vegetable', 'Roma', 1, 'kg', 10, CURRENT_DATE, TRUE, 1);

INSERT INTO public.product_quality_assessments (
  product_id, farmer_id, detected_count, fresh_count, defective_count,
  visible_freshness_percentage, detections, model_version, image_sha256, assessed_at
) VALUES
  ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
   2, 1, 1, 50.00, '[{"class":"tomato","confidence":0.95}]', 'b2-test-model',
   repeat('1', 64), '2026-12-01T10:00:00Z'),
  ('a2000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000001',
   1, 1, 0, 100.00, '[{"class":"tomato","confidence":0.91}]', 'b2-test-model',
   repeat('2', 64), '2026-12-01T10:01:00Z'),
  ('a2000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000002',
   3, 2, 1, 66.67, '[{"class":"onion","confidence":0.88}]', 'b2-test-model',
   repeat('3', 64), '2026-12-01T10:02:00Z');

SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', FALSE);
SELECT (public.create_marketplace_order(
  jsonb_build_array(
    jsonb_build_object('product_id', 'a2000000-0000-4000-8000-000000000001', 'quantity', 2),
    jsonb_build_object('product_id', 'a2000000-0000-4000-8000-000000000002', 'quantity', 3),
    jsonb_build_object('product_id', 'a2000000-0000-4000-8000-000000000003', 'quantity', 4)
  ),
  NULL, NULL, NULL, NULL, 'b2-order-multiline'
)->>'id') AS order_id \gset
SELECT set_config('app.b2_order_id', :'order_id', FALSE);

DO $test$
DECLARE
  v_order UUID := current_setting('app.b2_order_id')::UUID;
  v_buyer UUID := 'a1000000-0000-4000-8000-000000000003';
  v_replay JSONB;
  v_before_count BIGINT;
BEGIN
  SELECT COUNT(*) INTO v_before_count
  FROM public.blockchain_traceability_outbox WHERE order_id = v_order;
  v_replay := public.create_marketplace_order(
    jsonb_build_array(
      jsonb_build_object('product_id', 'a2000000-0000-4000-8000-000000000001', 'quantity', 2),
      jsonb_build_object('product_id', 'a2000000-0000-4000-8000-000000000002', 'quantity', 3),
      jsonb_build_object('product_id', 'a2000000-0000-4000-8000-000000000003', 'quantity', 4)
    ),
    NULL, NULL, NULL, NULL, 'b2-order-multiline'
  );
  IF (v_replay->>'id')::UUID IS DISTINCT FROM v_order
     OR (v_replay->>'idempotent_replay')::BOOLEAN IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'B2 order idempotency replay failed';
  END IF;
  IF (SELECT COUNT(*) FROM public.blockchain_traceability_outbox WHERE order_id = v_order)
     <> v_before_count THEN
    RAISE EXCEPTION 'B2 idempotency replay generated duplicate outbox events';
  END IF;
  IF (SELECT quantity FROM public.products
      WHERE id = 'a2000000-0000-4000-8000-000000000001') <> 18
     OR (SELECT quantity FROM public.products
      WHERE id = 'a2000000-0000-4000-8000-000000000002') <> 17
     OR (SELECT quantity FROM public.products
      WHERE id = 'a2000000-0000-4000-8000-000000000003') <> 16 THEN
    RAISE EXCEPTION 'B2 order stock deduction regression';
  END IF;
  IF v_buyer IS NULL THEN RAISE EXCEPTION 'unreachable'; END IF;
END;
$test$;

DO $test$
DECLARE
  v_failed BOOLEAN := FALSE;
BEGIN
  BEGIN
    PERFORM public.create_marketplace_order(
      jsonb_build_array(
        jsonb_build_object('product_id', 'a2000000-0000-4000-8000-000000000001', 'quantity', 1),
        jsonb_build_object('product_id', 'a2000000-0000-4000-8000-000000000004', 'quantity', 2)
      ),
      NULL, NULL, NULL, NULL, 'b2-order-rollback'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'INSUFFICIENT_STOCK' THEN RAISE; END IF;
    v_failed := TRUE;
  END;
  IF NOT v_failed
     OR EXISTS (SELECT 1 FROM public.orders WHERE idempotency_key = 'b2-order-rollback')
     OR (SELECT quantity FROM public.products
         WHERE id = 'a2000000-0000-4000-8000-000000000001') <> 18 THEN
    RAISE EXCEPTION 'B2 failed order did not roll back business state';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.blockchain_traceability_outbox AS event
    JOIN public.orders AS order_row ON order_row.id = event.order_id
    WHERE order_row.idempotency_key = 'b2-order-rollback'
  ) THEN
    RAISE EXCEPTION 'B2 failed order left an outbox row';
  END IF;
END;
$test$;

DO $test$
DECLARE
  v_order UUID := current_setting('app.b2_order_id')::UUID;
  v_event public.blockchain_traceability_outbox%ROWTYPE;
  v_id UUID;
  v_conflict BOOLEAN := FALSE;
  v_evidence JSONB;
BEGIN
  IF (
    SELECT COUNT(*) FROM public.blockchain_traceability_outbox
    WHERE order_id = v_order AND event_type = 'supplier_allocation'
  ) <> 2 THEN
    RAISE EXCEPTION 'B2 expected one supplier allocation event per farmer';
  END IF;
  SELECT * INTO v_event
  FROM public.blockchain_traceability_outbox
  WHERE order_id = v_order
    AND event_type = 'supplier_allocation'
    AND farmer_id = 'a1000000-0000-4000-8000-000000000001';
  IF (v_event.evidence_payload->>'line_count')::INTEGER <> 2
     OR jsonb_array_length(v_event.evidence_payload->'line_items') <> 2
     OR (
       SELECT COUNT(DISTINCT value->>'product_ref')
       FROM jsonb_array_elements(v_event.evidence_payload->'line_items') AS lines(value)
     ) <> 2 THEN
    RAISE EXCEPTION 'B2 same-farmer multi-product allocation snapshot is incomplete';
  END IF;
  IF (
    SELECT COUNT(*) FROM public.order_quality_evidence_snapshots
    WHERE order_id = v_order AND evidence_status = 'available'
  ) <> 3 OR (
    SELECT COUNT(*) FROM public.blockchain_traceability_outbox
    WHERE order_id = v_order
      AND source_table = 'order_quality_evidence_snapshots'
      AND evidence_payload ? 'image_sha256'
      AND evidence_payload ? 'assessment_snapshot_sha256'
  ) <> 3 THEN
    RAISE EXCEPTION 'B2 frozen order-time image/assessment evidence is incomplete';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.order_quality_evidence_snapshots AS snapshot
    JOIN public.blockchain_traceability_outbox AS event
      ON event.order_item_id = snapshot.order_item_id
     AND event.source_table = 'order_quality_evidence_snapshots'
    WHERE snapshot.order_id = v_order
      AND (
        event.evidence_payload->>'image_sha256'
          IS DISTINCT FROM snapshot.original_quality_assessment->>'image_sha256'
        OR event.evidence_payload->>'assessment_snapshot_sha256'
          IS DISTINCT FROM encode(extensions.digest(convert_to(
            public.traceability_canonical_json(snapshot.original_quality_assessment),
            'UTF8'
          ), 'sha256'), 'hex')
      )
  ) THEN
    RAISE EXCEPTION 'B2 order-time commitment differs from the frozen original assessment';
  END IF;
  SELECT * INTO v_event
  FROM public.blockchain_traceability_outbox
  WHERE product_id = 'a2000000-0000-4000-8000-000000000001'
    AND source_table = 'product_quality_assessments';
  IF v_event.evidence_payload->>'image_sha256' <> repeat('1', 64)
     OR length(v_event.evidence_payload->>'assessment_snapshot_sha256') <> 64
     OR v_event.evidence_payload->>'salt' IS NULL
     OR v_event.evidence_payload->>'assessment_snapshot_sha256' IS DISTINCT FROM (
       SELECT encode(extensions.digest(convert_to(public.traceability_canonical_json(jsonb_build_object(
         'image_sha256', assessment.image_sha256,
         'detected_count', assessment.detected_count,
         'fresh_count', assessment.fresh_count,
         'defective_count', assessment.defective_count,
         'visible_freshness_percentage', assessment.visible_freshness_percentage::TEXT,
         'detections', assessment.detections,
         'model_version', assessment.model_version,
         'assessed_at', public.traceability_iso_timestamp(assessment.assessed_at)
       )), 'UTF8'), 'sha256'), 'hex')
       FROM public.product_quality_assessments AS assessment
       WHERE assessment.product_id = 'a2000000-0000-4000-8000-000000000001'
     )
     OR v_event.evidence_hash <> encode(extensions.digest(convert_to(
       public.traceability_canonical_json(v_event.evidence_payload), 'UTF8'
     ), 'sha256'), 'hex') THEN
    RAISE EXCEPTION 'B2 assessment evidence commitment/hash validation failed';
  END IF;

  SELECT event.evidence_payload - 'salt' INTO v_evidence
  FROM public.blockchain_traceability_outbox AS event
  WHERE event.order_id = v_order AND event.event_type = 'order_created';
  v_id := public.enqueue_traceability_event(
    'order_created', 'orders', v_order, 'created',
    NULL, v_order, NULL, NULL, 'a1000000-0000-4000-8000-000000000003',
    NULL, NULL, NULL,
    public.traceability_opaque_ref('order', v_order), NULL, v_evidence
  );
  IF v_id IS DISTINCT FROM public.traceability_order_event_id(v_order, 'order_created') THEN
    RAISE EXCEPTION 'B2 duplicate enqueue did not return the existing event ID';
  END IF;

  BEGIN
    PERFORM public.enqueue_traceability_event(
      'order_created', 'orders', v_order, 'created',
      NULL, v_order, NULL, NULL, 'a1000000-0000-4000-8000-000000000003',
      NULL, NULL, NULL,
      public.traceability_opaque_ref('order', v_order), NULL,
      jsonb_set(v_evidence, '{status}', '"shipped"'::JSONB)
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_IDEMPOTENCY_CONFLICT' THEN RAISE; END IF;
    v_conflict := TRUE;
  END;
  IF NOT v_conflict THEN RAISE EXCEPTION 'B2 conflicting duplicate evidence was accepted'; END IF;
END;
$test$;

UPDATE public.product_quality_assessments
SET image_sha256 = repeat('f', 64),
    detected_count = 2,
    fresh_count = 0,
    defective_count = 2,
    visible_freshness_percentage = 0,
    detections = '[{"class":"tomato","confidence":0.99}]'::JSONB,
    model_version = 'b2-updated-test-model',
    assessed_at = assessed_at + INTERVAL '1 day'
WHERE product_id = 'a2000000-0000-4000-8000-000000000001';

DO $test$
DECLARE
  v_order UUID := current_setting('app.b2_order_id')::UUID;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.blockchain_traceability_outbox
    WHERE product_id = 'a2000000-0000-4000-8000-000000000001'
      AND source_table = 'product_quality_assessments'
      AND evidence_payload->>'image_sha256' = repeat('f', 64)
  ) OR EXISTS (
    SELECT 1
    FROM public.blockchain_traceability_outbox AS event
    JOIN public.order_quality_evidence_snapshots AS snapshot
      ON snapshot.order_item_id = event.order_item_id
    WHERE event.order_id = v_order
      AND event.source_table = 'order_quality_evidence_snapshots'
      AND event.product_id = 'a2000000-0000-4000-8000-000000000001'
      AND event.evidence_payload->>'image_sha256'
        IS DISTINCT FROM snapshot.original_quality_assessment->>'image_sha256'
  ) THEN
    RAISE EXCEPTION 'B2 changed current quality evidence reconstructed the order-time snapshot';
  END IF;
END;
$test$;

SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', FALSE);
SELECT public.update_marketplace_order_status(current_setting('app.b2_order_id')::UUID, 'confirmed');
SELECT public.update_marketplace_order_status(current_setting('app.b2_order_id')::UUID, 'processing');
SELECT public.update_marketplace_order_status(current_setting('app.b2_order_id')::UUID, 'ready_for_pickup');
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', FALSE);
SELECT public.update_marketplace_order_status(current_setting('app.b2_order_id')::UUID, 'confirmed');
SELECT public.update_marketplace_order_status(current_setting('app.b2_order_id')::UUID, 'processing');
SELECT public.update_marketplace_order_status(current_setting('app.b2_order_id')::UUID, 'ready_for_pickup');

SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-8444-444444444444', FALSE);
SELECT public.record_marketplace_consignment_verification(
  '44444444-4444-4444-8444-444444444444', 'b2000000-0000-4000-8000-000000000001',
  current_setting('app.b2_order_id')::UUID,
  (SELECT id FROM public.order_items
   WHERE order_id = current_setting('app.b2_order_id')::UUID
     AND product_id = 'a2000000-0000-4000-8000-000000000001'),
  'rejected', 'Tomato', FALSE, 1, 'Local test inspection', 'Initial rejection',
  NULL, 'farmer_pickup', 19.07600000, 72.87770000,
  '{"model_version":"b2-test-model","detected_count":2,"fresh_count":1,"defective_count":1}',
  'local-only/b2/reject-1.jpg', repeat('a', 64)
);
SELECT public.record_marketplace_consignment_resolution(
  '44444444-4444-4444-8444-444444444444',
  current_setting('app.b2_order_id')::UUID,
  (SELECT id FROM public.order_items WHERE order_id = current_setting('app.b2_order_id')::UUID
   AND product_id = 'a2000000-0000-4000-8000-000000000001'),
  'replacement_requested', 'Local test replacement requested'
);
SELECT public.record_marketplace_consignment_resolution(
  '44444444-4444-4444-8444-444444444444',
  current_setting('app.b2_order_id')::UUID,
  (SELECT id FROM public.order_items WHERE order_id = current_setting('app.b2_order_id')::UUID
   AND product_id = 'a2000000-0000-4000-8000-000000000001'),
  'resolved', 'Local test resolution confirmed'
);
SELECT public.record_marketplace_consignment_verification(
  '44444444-4444-4444-8444-444444444444', 'b2000000-0000-4000-8000-000000000002',
  current_setting('app.b2_order_id')::UUID,
  (SELECT id FROM public.order_items
   WHERE order_id = current_setting('app.b2_order_id')::UUID
     AND product_id = 'a2000000-0000-4000-8000-000000000001'),
  'rejected', 'Tomato', FALSE, 1, 'Second local test inspection', 'Second rejection',
  NULL, 'farmer_pickup', 19.07600000, 72.87770000,
  '{"model_version":"b2-test-model","detected_count":2,"fresh_count":1,"defective_count":1}',
  'local-only/b2/reject-2.jpg', repeat('b', 64)
);
SELECT public.record_marketplace_consignment_resolution(
  '44444444-4444-4444-8444-444444444444',
  current_setting('app.b2_order_id')::UUID,
  (SELECT id FROM public.order_items WHERE order_id = current_setting('app.b2_order_id')::UUID
   AND product_id = 'a2000000-0000-4000-8000-000000000001'),
  'resolved', 'Second local test resolution confirmed'
);
SELECT public.record_marketplace_consignment_verification(
  '44444444-4444-4444-8444-444444444444', 'b2000000-0000-4000-8000-000000000003',
  current_setting('app.b2_order_id')::UUID,
  (SELECT id FROM public.order_items
   WHERE order_id = current_setting('app.b2_order_id')::UUID
     AND product_id = 'a2000000-0000-4000-8000-000000000001'),
  'approved', 'Tomato', TRUE, 2, 'Local test inspection', 'Approved after resolution',
  NULL, 'farmer_pickup', 19.07600000, 72.87770000,
  '{"model_version":"b2-test-model","detected_count":2,"fresh_count":1,"defective_count":1}',
  'local-only/b2/approve-1.jpg', repeat('c', 64)
);
SELECT public.record_marketplace_consignment_verification(
  '44444444-4444-4444-8444-444444444444', 'b2000000-0000-4000-8000-000000000004',
  current_setting('app.b2_order_id')::UUID,
  (SELECT id FROM public.order_items
   WHERE order_id = current_setting('app.b2_order_id')::UUID
     AND product_id = 'a2000000-0000-4000-8000-000000000002'),
  'approved', 'Tomato', TRUE, 3, 'Local test inspection', 'Approved',
  NULL, 'farmer_pickup', 19.07600000, 72.87770000,
  '{"model_version":"b2-test-model","detected_count":1,"fresh_count":1,"defective_count":0}',
  'local-only/b2/approve-2.jpg', repeat('d', 64)
);
SELECT public.record_marketplace_consignment_verification(
  '44444444-4444-4444-8444-444444444444', 'b2000000-0000-4000-8000-000000000005',
  current_setting('app.b2_order_id')::UUID,
  (SELECT id FROM public.order_items
   WHERE order_id = current_setting('app.b2_order_id')::UUID
     AND product_id = 'a2000000-0000-4000-8000-000000000003'),
  'approved', 'Onion', TRUE, 4, 'Local test inspection', 'Approved',
  NULL, 'farmer_pickup', 19.08600000, 72.88770000,
  '{"model_version":"b2-test-model","detected_count":3,"fresh_count":2,"defective_count":1}',
  'local-only/b2/approve-3.jpg', repeat('e', 64)
);

DO $test$
DECLARE
  v_order UUID := current_setting('app.b2_order_id')::UUID;
  v_rejected_count INTEGER;
  v_resolution_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_rejected_count
  FROM public.blockchain_traceability_outbox
  WHERE order_id = v_order AND event_type = 'verification_rejected';
  SELECT COUNT(*) INTO v_resolution_count
  FROM public.blockchain_traceability_outbox
  WHERE order_id = v_order AND event_type = 'verification_resolution';
  IF v_rejected_count <> 2 OR v_resolution_count <> 5 THEN
    RAISE EXCEPTION 'B2 repeated verification/resolution events were not distinct: %, %',
      v_rejected_count, v_resolution_count;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.blockchain_traceability_outbox
    WHERE order_id = v_order AND event_type = 'verification_resolved'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.blockchain_traceability_outbox
    WHERE order_id = v_order AND event_type = 'verification_resolution'
      AND evidence_payload->>'resolution' = 'on_hold'
  ) THEN
    RAISE EXCEPTION 'B2 resolution state was mislabeled as successful resolution';
  END IF;
  IF (SELECT status FROM public.orders WHERE id = v_order) <> 'ready_for_pickup'
     OR (SELECT COUNT(*) FROM public.order_supplier_allocations
         WHERE order_id = v_order AND status = 'ready_for_pickup') <> 2 THEN
    RAISE EXCEPTION 'B2 verification flow did not preserve supplier/order lifecycle';
  END IF;
END;
$test$;

DO $test$
DECLARE
  v_order UUID := current_setting('app.b2_order_id')::UUID;
  v_route JSONB;
  v_verifications JSONB;
  v_pickup_a JSONB;
  v_pickup_b JSONB;
  v_delivery JSONB;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', verification.id,
    'order_item_id', verification.order_item_id,
    'farmer_id', verification.farmer_id,
    'verifier_user_id', verification.verifier_user_id,
    'verification_point_id', verification.verification_point_id,
    'location_type', verification.location_type,
    'location_name', verification.location_name,
    'location_address', verification.location_address,
    'location_lat', verification.location_lat,
    'location_lng', verification.location_lng,
    'device_lat', verification.device_lat,
    'device_lng', verification.device_lng,
    'verified_at', verification.verified_at,
    'decision', verification.decision,
    'declared_product_name', verification.declared_product_name,
    'observed_product_name', verification.observed_product_name,
    'identity_matches', verification.identity_matches,
    'declared_quantity', verification.declared_quantity,
    'measured_quantity', verification.measured_quantity,
    'quantity_unit', verification.quantity_unit,
    'manual_quality_notes', verification.manual_quality_notes,
    'remarks', verification.remarks,
    'original_quality_assessment', verification.original_quality_assessment,
    'new_quality_assessment', verification.new_quality_assessment,
    'evidence_sha256', verification.evidence_sha256,
    'blockchain_event', verification.blockchain_event
  ) ORDER BY verification.order_item_id, verification.verified_at DESC, verification.id DESC), '[]'::JSONB)
  INTO v_verifications
  FROM (
    SELECT DISTINCT ON (cv.order_item_id) cv.*
    FROM public.consignment_verifications AS cv
    WHERE cv.order_id = v_order
    ORDER BY cv.order_item_id, cv.verified_at DESC, cv.id DESC
  ) AS verification;

  SELECT jsonb_build_object(
    'sequence', 1, 'type', 'pickup', 'farmer_id', farmer.id,
    'farmer_name', farmer.name,
    'location', jsonb_build_object('lat', farmer.location_lat, 'lng', farmer.location_lng),
    'address', farmer.address,
    'products', (
      SELECT jsonb_agg(jsonb_build_object(
        'product_name', product.name, 'variety', product.variety,
        'unit', item.unit, 'quantity', item.quantity
      ) ORDER BY product.name, item.id)
      FROM public.order_items AS item
      JOIN public.products AS product ON product.id = item.product_id
      WHERE item.order_id = v_order AND item.farmer_id = farmer.id
    ),
    'quantity_by_unit', (
      SELECT jsonb_object_agg(totals.unit, totals.quantity::TEXT)
      FROM (
        SELECT unit, SUM(quantity) AS quantity
        FROM public.order_items
        WHERE order_id = v_order AND farmer_id = farmer.id
        GROUP BY unit
      ) AS totals
    ),
    'cumulative_load_kg', 5
  ) INTO v_pickup_a
  FROM public.farmers AS farmer
  WHERE farmer.id = 'a1000000-0000-4000-8000-000000000001';

  SELECT jsonb_build_object(
    'sequence', 2, 'type', 'pickup', 'farmer_id', farmer.id,
    'farmer_name', farmer.name,
    'location', jsonb_build_object('lat', farmer.location_lat, 'lng', farmer.location_lng),
    'address', farmer.address,
    'products', (
      SELECT jsonb_agg(jsonb_build_object(
        'product_name', product.name, 'variety', product.variety,
        'unit', item.unit, 'quantity', item.quantity
      ) ORDER BY product.name, item.id)
      FROM public.order_items AS item
      JOIN public.products AS product ON product.id = item.product_id
      WHERE item.order_id = v_order AND item.farmer_id = farmer.id
    ),
    'quantity_by_unit', (
      SELECT jsonb_object_agg(totals.unit, totals.quantity::TEXT)
      FROM (
        SELECT unit, SUM(quantity) AS quantity
        FROM public.order_items
        WHERE order_id = v_order AND farmer_id = farmer.id
        GROUP BY unit
      ) AS totals
    ),
    'cumulative_load_kg', 9
  ) INTO v_pickup_b
  FROM public.farmers AS farmer
  WHERE farmer.id = 'a1000000-0000-4000-8000-000000000002';

  SELECT jsonb_build_object(
    'sequence', 3, 'type', 'delivery', 'buyer_id', buyer.id, 'buyer_name', buyer.name,
    'location', jsonb_build_object('lat', buyer.location_lat, 'lng', buyer.location_lng),
    'address', buyer.address, 'products', '[]'::JSONB,
    'quantity_by_unit', '{}'::JSONB, 'cumulative_load_kg', 0
  ) INTO v_delivery
  FROM public.buyers AS buyer
  WHERE buyer.id = 'a1000000-0000-4000-8000-000000000003';

  SELECT jsonb_build_object(
    'order_id', v_order,
    'order_reference', order_row.order_reference,
    'capacity_status', 'within_capacity',
    'vehicle_capacity_kg', 20,
    'supplier_count', 2,
    'stop_count', 3,
    'total_distance_km', 12,
    'estimated_duration_minutes', 45,
    'verification_snapshot', v_verifications,
    'stops', jsonb_build_array(v_pickup_a, v_pickup_b, v_delivery)
  ) INTO v_route
  FROM public.orders AS order_row WHERE order_row.id = v_order;

  PERFORM public.confirm_marketplace_dispatch_with_route(v_order, 20, 'B2 local test', v_route);
END;
$test$;

DO $test$
DECLARE
  v_order UUID := current_setting('app.b2_order_id')::UUID;
  v_event public.blockchain_traceability_outbox%ROWTYPE;
  v_route_hash TEXT;
  v_allocation_hash TEXT;
  v_verification_hash TEXT;
BEGIN
  SELECT * INTO v_event
  FROM public.blockchain_traceability_outbox
  WHERE order_id = v_order AND event_type = 'dispatch_confirmed';
  IF v_event.id IS NULL
     OR length(v_event.evidence_payload->>'route_snapshot_sha256') <> 64
     OR length(v_event.evidence_payload->>'allocation_snapshot_sha256') <> 64
     OR length(v_event.evidence_payload->>'verification_snapshot_sha256') <> 64
     OR v_event.evidence_payload ? 'route_data'
     OR v_event.evidence_payload ? 'location_lat' THEN
    RAISE EXCEPTION 'B2 dispatch commitments did not cover private route/verification/allocation snapshot';
  END IF;
  SELECT encode(extensions.digest(convert_to(
    public.traceability_canonical_json(route.route_data), 'UTF8'
  ), 'sha256'), 'hex')
  INTO v_route_hash
  FROM public.logistics_routes AS route
  WHERE route.order_id = v_order AND route.dispatch_snapshot IS TRUE;
  SELECT encode(extensions.digest(convert_to(public.traceability_canonical_json(
    COALESCE(jsonb_agg(jsonb_build_object(
      'order_item_id', item.id,
      'product_id', item.product_id,
      'farmer_id', item.farmer_id,
      'quantity', trim_scale(item.quantity)::TEXT,
      'unit', item.unit,
      'quality_snapshot_sha256',
        CASE WHEN snapshot.original_quality_assessment IS NULL THEN NULL
          ELSE encode(extensions.digest(convert_to(
            public.traceability_canonical_json(snapshot.original_quality_assessment),
            'UTF8'
          ), 'sha256'), 'hex')
        END
    ) ORDER BY item.id), '[]'::JSONB)
  ), 'UTF8'), 'sha256'), 'hex')
  INTO v_allocation_hash
  FROM public.order_items AS item
  LEFT JOIN public.order_quality_evidence_snapshots AS snapshot
    ON snapshot.order_item_id = item.id
  WHERE item.order_id = v_order;
  SELECT encode(extensions.digest(convert_to(public.traceability_canonical_json(
    jsonb_build_object(
      'verifications', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'verification_id', verification.id,
          'order_item_id', verification.order_item_id,
          'decision', verification.decision,
          'verified_at', public.traceability_iso_timestamp(verification.verified_at),
          'identity_matches', verification.identity_matches,
          'measured_quantity', trim_scale(verification.measured_quantity)::TEXT,
          'quantity_unit', verification.quantity_unit,
          'evidence_sha256', verification.evidence_sha256
        ) ORDER BY verification.verified_at, verification.id)
        FROM public.consignment_verifications AS verification
        WHERE verification.order_id = v_order
      ), '[]'::JSONB),
      'resolutions', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'resolution_id', resolution.id,
          'order_item_id', resolution.order_item_id,
          'resolution', resolution.resolution,
          'created_at', public.traceability_iso_timestamp(resolution.created_at)
        ) ORDER BY resolution.created_at, resolution.id)
        FROM public.consignment_resolution_events AS resolution
        WHERE resolution.order_id = v_order
      ), '[]'::JSONB)
    )
  ), 'UTF8'), 'sha256'), 'hex')
  INTO v_verification_hash;
  IF v_event.evidence_payload->>'route_snapshot_sha256' IS DISTINCT FROM v_route_hash
     OR v_event.evidence_payload->>'allocation_snapshot_sha256' IS DISTINCT FROM v_allocation_hash
     OR v_event.evidence_payload->>'verification_snapshot_sha256' IS DISTINCT FROM v_verification_hash THEN
    RAISE EXCEPTION 'B2 dispatch hashes do not match authoritative immutable snapshots';
  END IF;
  IF (SELECT status FROM public.orders WHERE id = v_order) <> 'shipped' THEN
    RAISE EXCEPTION 'B2 dispatch transaction did not ship the order';
  END IF;
END;
$test$;

SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', FALSE);
SELECT public.update_marketplace_order_status(
  current_setting('app.b2_order_id')::UUID, 'delivered', 'B2 local buyer receipt'
);

DO $test$
DECLARE
  v_order UUID := current_setting('app.b2_order_id')::UUID;
BEGIN
  IF (SELECT COUNT(*) FROM public.blockchain_traceability_outbox
      WHERE order_id = v_order AND event_type = 'delivery_confirmed') <> 1
     OR (SELECT status FROM public.orders WHERE id = v_order) <> 'delivered' THEN
    RAISE EXCEPTION 'B2 delivery transition did not create exactly one event';
  END IF;
END;
$test$;

SELECT 'local PostgreSQL B2 lifecycle fixture passed' AS result;
