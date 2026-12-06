\set ON_ERROR_STOP on

BEGIN;

CREATE FUNCTION pg_temp.physical_dispatch_route(
  p_order_id UUID,
  p_point_id UUID,
  p_verification_snapshot JSONB
)
RETURNS JSONB
LANGUAGE SQL
STABLE
AS $function$
  SELECT jsonb_build_object(
    'order_id', order_row.id,
    'order_reference', order_row.order_reference,
    'capacity_status', 'within_capacity',
    'vehicle_capacity_kg', 100,
    'supplier_count', 1,
    'stop_count', 3,
    'total_distance_km', 10,
    'estimated_duration_minutes', 30,
    'verification_snapshot', p_verification_snapshot,
    'stops', jsonb_build_array(
      jsonb_build_object(
        'sequence', 1,
        'type', 'pickup',
        'farmer_id', farmer.id,
        'farmer_name', farmer.name,
        'address', farmer.address,
        'location', jsonb_build_object('lat', farmer.location_lat, 'lng', farmer.location_lng),
        'products', (
          SELECT jsonb_agg(jsonb_build_object(
            'product_name', snapshot.product_name_snapshot,
            'unit', item.unit,
            'quantity', item.quantity,
            'variety', product.variety
          ) ORDER BY item.id)
          FROM public.order_items AS item
          JOIN public.products AS product ON product.id = item.product_id
          LEFT JOIN public.order_quality_evidence_snapshots AS snapshot
            ON snapshot.order_id = item.order_id
           AND snapshot.order_item_id = item.id
          WHERE item.order_id = order_row.id
        ),
        'quantity_by_unit', jsonb_build_object('kg', 5),
        'cumulative_load_kg', 5
      ),
      jsonb_build_object(
        'sequence', 2,
        'type', 'verification',
        'verification_point_id', point.id,
        'verification_point_name', point.name,
        'address', point.address,
        'location', jsonb_build_object('lat', point.location_lat, 'lng', point.location_lng),
        'products', '[]'::jsonb,
        'quantity_by_unit', '{}'::jsonb,
        'cumulative_load_kg', 5
      ),
      jsonb_build_object(
        'sequence', 3,
        'type', 'delivery',
        'buyer_id', buyer.id,
        'buyer_name', buyer.name,
        'address', buyer.address,
        'location', jsonb_build_object('lat', buyer.location_lat, 'lng', buyer.location_lng),
        'products', '[]'::jsonb,
        'quantity_by_unit', '{}'::jsonb,
        'cumulative_load_kg', 5
      )
    )
  )
  FROM public.orders AS order_row
  JOIN public.buyers AS buyer ON buyer.id = order_row.buyer_id
  JOIN public.order_items AS item ON item.order_id = order_row.id
  JOIN public.farmers AS farmer ON farmer.id = item.farmer_id
  JOIN public.verification_points AS point ON point.id = p_point_id
  WHERE order_row.id = p_order_id
  LIMIT 1
$function$;

DO $validation$
DECLARE
  v_fixture public.physical_verification_validation_fixture%ROWTYPE;
  v_point_id UUID := 'a5444444-4444-4444-8444-444444444441';
  v_other_point_id UUID := 'a5444444-4444-4444-8444-444444444442';
  v_route JSONB;
  v_valid_route JSONB;
  v_other_route JSONB;
  v_verification_snapshot JSONB;
  v_assessment JSONB;
  v_evidence_hash TEXT;
  v_route_id UUID;
  v_result JSONB;
  v_passed INTEGER := 0;
  v_new_order_id UUID;
  v_product_name TEXT;
  v_evidence JSONB;
BEGIN
  SELECT * INTO STRICT v_fixture
  FROM public.physical_verification_validation_fixture;

  IF (SELECT count(*) FROM public.order_quality_evidence_snapshots
      WHERE order_id = v_fixture.order_id
        AND product_name_snapshot_source = 'legacy_catalog_backfill') <> 2 THEN
    RAISE EXCEPTION 'Legacy product snapshots were not backfilled and labeled';
  END IF;
  IF (SELECT count(*) FROM public.order_quality_evidence_snapshots AS snapshot
      JOIN public.physical_verification_snapshot_baseline AS baseline
        ON baseline.order_item_id = snapshot.order_item_id
      WHERE snapshot.original_image_url IS NOT DISTINCT FROM baseline.original_image_url
        AND snapshot.original_image_sha256 IS NOT DISTINCT FROM baseline.original_image_sha256
        AND encode(extensions.digest(
          convert_to(public.traceability_canonical_json(snapshot.original_quality_assessment), 'UTF8'),
          'sha256'
        ), 'hex') = baseline.assessment_sha256) <> 2 THEN
    RAISE EXCEPTION 'Migration 022 changed original URL, image digest, or quality assessment';
  END IF;
  IF (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id = v_fixture.order_id)
       <> (SELECT count(*) FROM public.physical_verification_outbox_baseline)
     OR EXISTS (
       SELECT 1
       FROM public.physical_verification_outbox_baseline AS baseline
       LEFT JOIN public.blockchain_traceability_outbox AS event ON event.id = baseline.event_id
       WHERE event.id IS NULL OR event.evidence_hash IS DISTINCT FROM baseline.evidence_hash
     ) THEN
    RAISE EXCEPTION 'Migration 022 changed or added blockchain evidence events during legacy backfill';
  END IF;
  v_passed := v_passed + 3;

  PERFORM set_config('request.jwt.claim.sub', v_fixture.buyer_user_id::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_result := public.create_marketplace_order(
    jsonb_build_array(
      jsonb_build_object('product_id', v_fixture.product_a_id, 'quantity', 2),
      jsonb_build_object('product_id', v_fixture.product_b_id, 'quantity', 3)
    ),
    'Delivery test address', 18.5204, 73.8567,
    'Post-022 order snapshot validation', 'physical-validation-post-022'
  );
  v_new_order_id := (v_result->>'id')::UUID;
  EXECUTE 'RESET ROLE';

  IF (SELECT count(*) FROM public.order_quality_evidence_snapshots AS snapshot
      WHERE snapshot.order_id = v_new_order_id
        AND snapshot.product_name_snapshot_source = 'order_time'
        AND snapshot.original_image_url = CASE snapshot.product_id
          WHEN v_fixture.product_a_id THEN 'https://images.local.invalid/tomato-original.jpg'
          WHEN v_fixture.product_b_id THEN 'https://images.local.invalid/onion-original.jpg'
        END
        AND snapshot.original_image_sha256 = CASE snapshot.product_id
          WHEN v_fixture.product_a_id THEN repeat('1', 64)
          WHEN v_fixture.product_b_id THEN repeat('2', 64)
        END
        AND snapshot.original_quality_assessment IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION 'New post-022 order did not capture original evidence and product names';
  END IF;
  UPDATE public.products
  SET name = CASE id
    WHEN v_fixture.product_a_id THEN 'Renamed Catalog Tomato After Order'
    WHEN v_fixture.product_b_id THEN 'Renamed Catalog Onion After Order'
  END
  WHERE id IN (v_fixture.product_a_id, v_fixture.product_b_id);
  IF (SELECT count(*) FROM public.order_quality_evidence_snapshots AS snapshot
      WHERE snapshot.order_id = v_new_order_id
        AND snapshot.product_name_snapshot IN (
          'Catalog Tomato Before Identity Migration',
          'Catalog Onion Before Identity Migration'
        )
        AND snapshot.product_name_snapshot_source = 'order_time') <> 2 THEN
    RAISE EXCEPTION 'Post-022 product-name snapshots changed after a catalog rename';
  END IF;
  v_passed := v_passed + 2;

  SELECT snapshot.product_name_snapshot
  INTO STRICT v_product_name
  FROM public.order_quality_evidence_snapshots AS snapshot
  WHERE snapshot.order_item_id = v_fixture.item_a_id;
  IF v_product_name <> 'Catalog Tomato Before Identity Migration' THEN
    RAISE EXCEPTION 'Legacy backfill did not use the documented current-catalog fallback';
  END IF;
  BEGIN
    UPDATE public.order_quality_evidence_snapshots
    SET product_name_snapshot = 'Mutated after migration'
    WHERE order_item_id = v_fixture.item_a_id;
    RAISE EXCEPTION 'Product-name snapshot mutation unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'ORDERED_PRODUCT_SNAPSHOT_IMMUTABLE' THEN RAISE; END IF;
  END;
  v_passed := v_passed + 2;

  SELECT snapshot.original_quality_assessment
  INTO STRICT v_evidence
  FROM public.order_quality_evidence_snapshots AS snapshot
  WHERE snapshot.order_item_id = v_fixture.item_a_id;
  IF v_evidence->>'image_sha256' IS DISTINCT FROM repeat('3', 64) THEN
    RAISE EXCEPTION 'Original quality assessment image digest was not retained';
  END IF;
  v_passed := v_passed + 1;

  PERFORM set_config('request.jwt.claim.sub', v_fixture.farmer_user_id::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.update_marketplace_order_status(v_fixture.order_id, 'confirmed', 'local validation');
  PERFORM public.update_marketplace_order_status(v_fixture.order_id, 'processing', 'local validation');
  PERFORM public.update_marketplace_order_status(v_fixture.order_id, 'ready_for_pickup', 'local validation');
  EXECUTE 'RESET ROLE';

  INSERT INTO public.verification_points (
    id, name, address, location_lat, location_lng, is_active, authorized_verifier_id, created_by
  ) VALUES
    (v_point_id, 'Assigned Physical Test Point', 'Registered test address',
     19.07600000, 72.87770000, TRUE, v_fixture.admin_user_id, v_fixture.admin_user_id),
    (v_other_point_id, 'Other Admin Test Point', 'Unassigned test address',
     19.07600000, 72.87770000, TRUE, v_fixture.other_admin_user_id, v_fixture.other_admin_user_id);

  PERFORM set_config('request.jwt.claim.sub', v_fixture.admin_user_id::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF has_function_privilege(
    'authenticated',
    'public.record_marketplace_consignment_verification(uuid,uuid,uuid,uuid,text,text,boolean,numeric,text,text,uuid,text,numeric,numeric,jsonb,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Authenticated role can execute the service-role-only verification recorder';
  END IF;
  BEGIN
    PERFORM public.record_marketplace_consignment_verification(
      v_fixture.admin_user_id, '10000000-0000-4000-8000-000000000001',
      v_fixture.order_id, v_fixture.item_a_id,
      'rejected', 'Catalog Tomato Before Identity Migration', FALSE, 1,
      'Synthetic access-control check', 'Synthetic access-control check', NULL,
      'farmer_pickup', 19.076, 72.8777, NULL, 'local/denied.jpg', repeat('a', 64)
    );
    RAISE EXCEPTION 'Authenticated role unexpectedly called the verification recorder';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  EXECUTE 'RESET ROLE';
  v_passed := v_passed + 1;

  v_route := pg_temp.physical_dispatch_route(v_fixture.order_id, v_point_id, '[]'::JSONB);
  PERFORM set_config('request.jwt.claim.sub', v_fixture.admin_user_id::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.confirm_marketplace_dispatch_with_route(
      v_fixture.order_id, 100, 'before physical approval', v_route
    );
    RAISE EXCEPTION 'Dispatch succeeded without any physical approvals';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS' THEN RAISE; END IF;
  END;
  EXECUTE 'RESET ROLE';
  v_passed := v_passed + 1;

  v_evidence_hash := repeat('a', 64);
  PERFORM set_config('request.jwt.claim.sub', v_fixture.admin_user_id::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.role', 'service_role', TRUE);
  EXECUTE 'SET LOCAL ROLE service_role';
  v_assessment := jsonb_build_object(
    'model_version', 'synthetic-postgresql-validation',
    'declared_vegetable', 'Catalog Tomato Before Identity Migration',
    'product_name_snapshot_source', 'legacy_catalog_backfill',
    'image_sha256', v_evidence_hash,
    'assessed_order_id', v_fixture.order_id,
    'assessed_order_item_id', v_fixture.item_a_id,
    'assessment_proof_verified', TRUE,
    'identity_outcome', 'mismatched',
    'manual_identity_confirmation', TRUE
  );
  BEGIN
    PERFORM public.record_marketplace_consignment_verification(
      v_fixture.admin_user_id, 'f0000000-0000-4000-8000-000000000001',
      v_fixture.order_id, v_fixture.item_a_id,
      'approved', 'Onion', TRUE, 2, 'Synthetic mismatch check', 'Synthetic mismatch check',
      v_point_id, 'registered_point', 19.076, 72.8777, v_assessment,
      'local/mismatch.jpg', v_evidence_hash
    );
    RAISE EXCEPTION 'Reliable product mismatch was approved';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'VERIFICATION_PRODUCT_IDENTITY_MISMATCH' THEN RAISE; END IF;
  END;
  v_passed := v_passed + 1;

  PERFORM public.record_marketplace_consignment_verification(
    v_fixture.admin_user_id, '10000000-0000-4000-8000-000000000002',
    v_fixture.order_id, v_fixture.item_a_id,
    'rejected', 'Catalog Tomato Before Identity Migration', FALSE, 1,
    'Synthetic farmgate rejection; no model inference', 'Synthetic farmgate rejection',
    NULL, 'farmer_pickup', 19.076, 72.8777, NULL,
    'local/farmgate-rejection.jpg', repeat('b', 64)
  );
  v_route := pg_temp.physical_dispatch_route(v_fixture.order_id, v_point_id, '[]'::JSONB);
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE postgres';
  BEGIN
    UPDATE public.order_supplier_allocations
    SET status = 'ready_for_pickup'
    WHERE order_id = v_fixture.order_id;
    EXECUTE 'SET LOCAL ROLE authenticated';
    BEGIN
      PERFORM public.confirm_marketplace_dispatch_with_route(
        v_fixture.order_id, 100, 'after rejection', v_route
      );
      RAISE EXCEPTION 'Dispatch succeeded with latest verification rejected and unresolved';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS' THEN RAISE; END IF;
    END;
  END;
  EXECUTE 'RESET ROLE';
  INSERT INTO public.consignment_resolution_events (
    id, order_id, order_item_id, actor_id, resolution, notes
  ) VALUES (
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
    v_fixture.order_id, v_fixture.item_a_id, v_fixture.admin_user_id,
    'resolved', 'Synthetic deterministic resolution state'
  );
  EXECUTE 'SET LOCAL ROLE service_role';

  v_assessment := jsonb_build_object(
    'model_version', 'synthetic-postgresql-validation',
    'declared_vegetable', 'Catalog Tomato Before Identity Migration',
    'product_name_snapshot_source', 'legacy_catalog_backfill',
    'image_sha256', repeat('c', 64),
    'assessed_order_id', v_fixture.order_id,
    'assessed_order_item_id', v_fixture.item_a_id,
    'assessment_proof_verified', TRUE,
    'identity_outcome', 'matched',
    'manual_identity_confirmation', TRUE
  );
  PERFORM public.record_marketplace_consignment_verification(
    v_fixture.admin_user_id, 'f0000000-0000-4000-8000-000000000002',
    v_fixture.order_id, v_fixture.item_a_id,
    'approved', 'Catalog Tomato Before Identity Migration', TRUE, 2,
    'Synthetic authorized matched approval', 'Synthetic matched approval',
    v_point_id, 'registered_point', 19.076, 72.8777, v_assessment,
    'local/matched-tomato.jpg', repeat('c', 64)
  );
  v_passed := v_passed + 2;

  v_verification_snapshot := (
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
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
      ) ORDER BY verification.order_item_id, verification.verified_at DESC, verification.id DESC
    ), '[]'::JSONB)
    FROM (
      SELECT DISTINCT ON (verification.order_item_id) verification.*
      FROM public.consignment_verifications AS verification
      WHERE verification.order_id = v_fixture.order_id
      ORDER BY verification.order_item_id, verification.verified_at DESC, verification.id DESC
    ) AS verification
  );

  v_route := pg_temp.physical_dispatch_route(
    v_fixture.order_id, v_point_id, v_verification_snapshot
  );
  EXECUTE 'SET LOCAL ROLE postgres';
  BEGIN
    UPDATE public.order_supplier_allocations
    SET status = 'ready_for_pickup'
    WHERE order_id = v_fixture.order_id;
    EXECUTE 'SET LOCAL ROLE authenticated';
    BEGIN
      PERFORM public.confirm_marketplace_dispatch_with_route(
        v_fixture.order_id, 100, 'partially approved', v_route
      );
      RAISE EXCEPTION 'Dispatch succeeded with one order item not physically verified';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS' THEN RAISE; END IF;
    END;
  END;
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE service_role';
  v_assessment := jsonb_build_object(
    'model_version', 'synthetic-postgresql-validation',
    'declared_vegetable', 'Catalog Onion Before Identity Migration',
    'product_name_snapshot_source', 'legacy_catalog_backfill',
    'image_sha256', repeat('d', 64),
    'assessed_order_id', v_fixture.order_id,
    'assessed_order_item_id', v_fixture.item_b_id,
    'assessment_proof_verified', TRUE,
    'identity_outcome', 'uncertain'
  );
  BEGIN
    PERFORM public.record_marketplace_consignment_verification(
      v_fixture.admin_user_id, gen_random_uuid(), v_fixture.order_id, v_fixture.item_b_id,
      'approved', 'Catalog Onion Before Identity Migration', TRUE, 3,
      'Synthetic uncertain assessment', 'Manual confirmation deliberately absent',
      v_point_id, 'registered_point', 19.076, 72.8777, v_assessment,
      'local/uncertain-onion.jpg', repeat('d', 64)
    );
    RAISE EXCEPTION 'Uncertain assessment was approved without manual confirmation';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'VERIFICATION_PRODUCT_IDENTITY_REQUIRED' THEN RAISE; END IF;
  END;
  v_assessment := v_assessment || jsonb_build_object('manual_identity_confirmation', TRUE);
  PERFORM public.record_marketplace_consignment_verification(
    v_fixture.admin_user_id, gen_random_uuid(), v_fixture.order_id, v_fixture.item_b_id,
    'approved', 'Catalog Onion Before Identity Migration', TRUE, 3,
    'Synthetic uncertain assessment', 'Explicit authorized manual identity confirmation',
    v_point_id, 'registered_point', 19.076, 72.8777, v_assessment,
    'local/uncertain-onion-confirmed.jpg', repeat('d', 64)
  );
  v_passed := v_passed + 2;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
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
    ) ORDER BY verification.order_item_id, verification.verified_at DESC, verification.id DESC
  ), '[]'::JSONB)
  INTO v_verification_snapshot
  FROM (
    SELECT DISTINCT ON (verification.order_item_id) verification.*
    FROM public.consignment_verifications AS verification
    WHERE verification.order_id = v_fixture.order_id
    ORDER BY verification.order_item_id, verification.verified_at DESC, verification.id DESC
  ) AS verification;

  v_valid_route := pg_temp.physical_dispatch_route(
    v_fixture.order_id, v_point_id, v_verification_snapshot
  );
  v_other_route := pg_temp.physical_dispatch_route(
    v_fixture.order_id, v_other_point_id, v_verification_snapshot
  );
  v_route := v_valid_route;

  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.confirm_marketplace_dispatch_with_route(
      v_fixture.order_id, 100, 'unauthorized point', v_other_route
    );
    RAISE EXCEPTION 'Dispatch accepted a verification point assigned to another administrator';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'DISPATCH_VERIFICATION_POINT_INVALID' THEN RAISE; END IF;
  END;
  BEGIN
    v_route := jsonb_set(
      v_route, '{stops,1,location,lat}', to_jsonb(19.077::NUMERIC), FALSE
    );
    PERFORM public.confirm_marketplace_dispatch_with_route(
      v_fixture.order_id, 100, 'invalid point coordinates', v_route
    );
    RAISE EXCEPTION 'Dispatch accepted registered point coordinates that do not match';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'DISPATCH_VERIFICATION_POINT_INVALID' THEN RAISE; END IF;
  END;

  BEGIN
    EXECUTE 'SET LOCAL ROLE postgres';
    DELETE FROM public.order_quality_evidence_snapshots
    WHERE order_item_id = v_fixture.item_a_id;
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.confirm_marketplace_dispatch_with_route(
      v_fixture.order_id, 100, 'missing product snapshot', v_valid_route
    );
    RAISE EXCEPTION 'Dispatch succeeded with a missing immutable product-name snapshot';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'DISPATCH_ALLOCATION_SNAPSHOT_MISMATCH' THEN RAISE; END IF;
  END;
  v_passed := v_passed + 3;

  v_route := v_valid_route;
  v_result := public.confirm_marketplace_dispatch_with_route(
    v_fixture.order_id, 100, 'approved dispatch', v_route
  );
  v_route_id := (v_result->>'route_id')::UUID;
  IF v_result->>'status' <> 'shipped'
     OR (SELECT verification_point_id FROM public.route_stops
         WHERE route_id = v_route_id AND type = 'verification') IS DISTINCT FROM v_point_id
     OR (SELECT count(*) FROM public.route_stops WHERE route_id = v_route_id) <> 3 THEN
    RAISE EXCEPTION 'Successful dispatch did not preserve the route verification stop';
  END IF;
  v_passed := v_passed + 1;

  v_result := public.get_marketplace_dispatch_route_snapshot(v_fixture.order_id);
  IF v_result->'route_data'->'verification_snapshot' IS DISTINCT FROM v_verification_snapshot
     OR v_result->'route_data'->'stops'->1->>'verification_point_id' IS DISTINCT FROM v_point_id::TEXT THEN
    RAISE EXCEPTION 'Historical dispatch route did not return the saved verification snapshot';
  END IF;
  v_passed := v_passed + 1;

  EXECUTE 'SET LOCAL ROLE postgres';
  BEGIN
    UPDATE public.logistics_routes SET route_data = '{}'::JSONB WHERE id = v_route_id;
    RAISE EXCEPTION 'Historical dispatch route mutation unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'DISPATCH_ROUTE_SNAPSHOT_IMMUTABLE' THEN RAISE; END IF;
  END;
  v_passed := v_passed + 1;

  IF NOT EXISTS (
    SELECT 1 FROM public.consignment_verifications
    WHERE order_id = v_fixture.order_id
      AND order_item_id = v_fixture.item_a_id
      AND location_type = 'farmer_pickup'
      AND decision = 'rejected'
  ) THEN
    RAISE EXCEPTION 'Farmgate verification was not recorded';
  END IF;
  v_passed := v_passed + 1;

  RAISE NOTICE 'Physical migration validation passed: % assertions; order=%; route=%; synthetic fixtures only',
    v_passed, v_fixture.order_id, v_route_id;
END;
$validation$;

ROLLBACK;
