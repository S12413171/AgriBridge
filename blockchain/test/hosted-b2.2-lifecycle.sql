-- B2.2 rollback-only lifecycle validation.
-- Synthetic database fixtures only: no YOLO/ML inference, external storage,
-- public-chain, worker, or blockchain submission operations.
-- JWT sub/role claims below are simulated under the database owner. RPC calls
-- additionally switch to role "authenticated" where supported by this session,
-- while direct fixture INSERTs remain owner-only setup. This is not an actual
-- Supabase end-user/JWT session permission test.

BEGIN;

DO $b2_2$
DECLARE
  v_farmer_a public.users%ROWTYPE;
  v_farmer_b public.users%ROWTYPE;
  v_buyer public.users%ROWTYPE;
  v_buyer_b public.users%ROWTYPE;
  v_admin public.users%ROWTYPE;
  v_farmer_profile_a public.farmers%ROWTYPE;
  v_farmer_profile_b public.farmers%ROWTYPE;
  v_buyer_profile public.buyers%ROWTYPE;
  v_buyer_profile_b public.buyers%ROWTYPE;
  v_product_a UUID;
  v_product_b UUID;
  v_order UUID;
  v_order_json JSONB;
  v_item_a UUID;
  v_item_b UUID;
  v_verification_a UUID;
  v_verification_b UUID;
  v_resolution UUID;
  v_resolution_count INTEGER := 2;
  v_route_data JSONB;
  v_authoritative_verifications JSONB;
  v_tag TEXT := 'B2.2-SIGNOFF-' || replace(gen_random_uuid()::TEXT, '-', '');
  v_duplicate_first UUID;
  v_duplicate_second UUID;
  v_evidence JSONB;
  v_hash_mismatches INTEGER;
  v_count INTEGER;
  v_order_event_count INTEGER;
  v_expected INTEGER;
BEGIN
  -- Validate the exact RPC surface used by this script.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='create_marketplace_order'
      AND pg_get_function_identity_arguments(p.oid) =
          'p_items jsonb, p_delivery_address text, p_delivery_lat double precision, p_delivery_lng double precision, p_notes text, p_idempotency_key text'
  ) THEN RAISE EXCEPTION 'B2.2 missing create_marketplace_order(JSONB,TEXT,DOUBLE PRECISION,DOUBLE PRECISION,TEXT,TEXT)'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='update_marketplace_order_status'
      AND pg_get_function_identity_arguments(p.oid) =
          'p_order_id uuid, p_status text, p_notes text'
  ) THEN RAISE EXCEPTION 'B2.2 missing update_marketplace_order_status(UUID,TEXT,TEXT)'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='record_marketplace_consignment_verification'
      AND pg_get_function_identity_arguments(p.oid) =
          'p_verifier_user_id uuid, p_verification_id uuid, p_order_id uuid, p_order_item_id uuid, p_decision text, p_observed_product_name text, p_identity_matches boolean, p_measured_quantity numeric, p_manual_quality_notes text, p_remarks text, p_verification_point_id uuid, p_location_type text, p_device_lat numeric, p_device_lng numeric, p_new_quality_assessment jsonb, p_evidence_path text, p_evidence_sha256 text'
  ) THEN RAISE EXCEPTION 'B2.2 missing record_marketplace_consignment_verification RPC'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='record_marketplace_consignment_resolution'
      AND pg_get_function_identity_arguments(p.oid) =
          'p_actor_id uuid, p_order_id uuid, p_order_item_id uuid, p_resolution text, p_notes text'
  ) THEN RAISE EXCEPTION 'B2.2 missing record_marketplace_consignment_resolution(UUID,UUID,UUID,TEXT,TEXT)'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='confirm_marketplace_dispatch_with_route'
      AND pg_get_function_identity_arguments(p.oid) =
          'p_order_id uuid, p_vehicle_capacity_kg numeric, p_notes text, p_route_data jsonb'
  ) THEN RAISE EXCEPTION 'B2.2 missing confirm_marketplace_dispatch_with_route(UUID,NUMERIC,TEXT,JSONB)'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='get_authorized_traceability_events'
      AND pg_get_function_identity_arguments(p.oid) =
          'p_order_id uuid, p_product_id uuid, p_limit integer, p_before_created_at timestamp with time zone, p_before_id uuid'
  ) THEN RAISE EXCEPTION 'B2.2 missing get_authorized_traceability_events signature'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='enqueue_traceability_event'
      AND pg_get_function_identity_arguments(p.oid) =
          'p_event_type text, p_source_table text, p_source_record_id uuid, p_source_revision text, p_product_id uuid, p_order_id uuid, p_order_item_id uuid, p_farmer_id uuid, p_buyer_id uuid, p_verification_id uuid, p_resolution_id uuid, p_route_id uuid, p_subject_ref uuid, p_related_event_id uuid, p_evidence jsonb'
  ) THEN RAISE EXCEPTION 'B2.2 missing enqueue_traceability_event RPC'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='products'
      AND column_name='image_sha256'
  ) THEN RAISE EXCEPTION 'B2.2 products.image_sha256 migration field missing'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='consignment_verifications'
      AND column_name IN ('evidence_sha256','new_quality_assessment')
    GROUP BY table_name HAVING COUNT(*)=2
  ) THEN RAISE EXCEPTION 'B2.2 consignment verification migration fields missing'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='blockchain_traceability_outbox'
      AND column_name IN ('evidence_payload','evidence_hash','event_type')
    GROUP BY table_name HAVING COUNT(*)=3
  ) THEN RAISE EXCEPTION 'B2.2 traceability outbox migration fields missing'; END IF;

  SELECT * INTO v_farmer_a FROM public.users
  WHERE email='farmer1@demo.com' AND role='farmer' LIMIT 1;
  SELECT * INTO v_farmer_b FROM public.users
  WHERE role='farmer' AND id<>v_farmer_a.id ORDER BY id LIMIT 1;
  SELECT * INTO v_buyer FROM public.users
  WHERE email='buyer1@demo.com' AND role='buyer' LIMIT 1;
  SELECT * INTO v_buyer_b FROM public.users
  WHERE role='buyer' AND id<>v_buyer.id ORDER BY id LIMIT 1;
  SELECT * INTO v_admin FROM public.users
  WHERE email='admin@demo.com' AND role='admin' LIMIT 1;
  IF v_farmer_a.id IS NULL OR v_farmer_b.id IS NULL
     OR v_buyer.id IS NULL OR v_buyer_b.id IS NULL OR v_admin.id IS NULL THEN
    RAISE EXCEPTION 'B2.2 lifecycle rollback fixture requires two farmers, two buyers, and an admin';
  END IF;

  SELECT * INTO v_farmer_profile_a FROM public.farmers WHERE user_id=v_farmer_a.id;
  SELECT * INTO v_farmer_profile_b FROM public.farmers WHERE user_id=v_farmer_b.id;
  SELECT * INTO v_buyer_profile FROM public.buyers WHERE user_id=v_buyer.id;
  SELECT * INTO v_buyer_profile_b FROM public.buyers WHERE user_id=v_buyer_b.id;
  IF v_farmer_profile_a.id IS NULL OR v_farmer_profile_b.id IS NULL
     OR v_buyer_profile.id IS NULL OR v_buyer_profile_b.id IS NULL THEN
    RAISE EXCEPTION 'B2.2 lifecycle rollback fixture requires demo profiles';
  END IF;

  INSERT INTO public.products (
    farmer_id,name,category,variety,quantity,unit,price_per_unit,
    availability_date,is_available,min_order_quantity,quality_grade,
    description,image_sha256
  ) VALUES (
    v_farmer_profile_a.id,'B2.2 Synthetic Tomato','Vegetables',v_tag,
    20,'kg',40,CURRENT_DATE,TRUE,1,'A',
    'Synthetic database quality fixture; not YOLO inference '||v_tag,repeat('1',64)
  ) RETURNING id INTO v_product_a;

  INSERT INTO public.products (
    farmer_id,name,category,variety,quantity,unit,price_per_unit,
    availability_date,is_available,min_order_quantity,quality_grade,
    description,image_sha256
  ) VALUES (
    v_farmer_profile_b.id,'B2.2 Synthetic Onion','Vegetables',v_tag,
    20,'kg',45,CURRENT_DATE,TRUE,1,'A',
    'Synthetic database quality fixture; not YOLO inference '||v_tag,repeat('2',64)
  ) RETURNING id INTO v_product_b;

  INSERT INTO public.product_quality_assessments (
    product_id,farmer_id,detected_count,fresh_count,defective_count,
    visible_freshness_percentage,detections,model_version,image_sha256
  ) VALUES (
    v_product_a,v_farmer_profile_a.id,2,2,0,100,
    '[{"class":"tomato","confidence":0.99,"source":"synthetic_fixture"}]'::jsonb,
    'synthetic-b2.2-fixture-v1-not-yolo',repeat('1',64)
  );
  INSERT INTO public.product_quality_assessments (
    product_id,farmer_id,detected_count,fresh_count,defective_count,
    visible_freshness_percentage,detections,model_version,image_sha256
  ) VALUES (
    v_product_b,v_farmer_profile_b.id,2,1,1,50,
    '[{"class":"onion","confidence":0.95,"source":"synthetic_fixture"}]'::jsonb,
    'synthetic-b2.2-fixture-v1-not-yolo',repeat('2',64)
  );

  PERFORM set_config('request.jwt.claim.sub',v_buyer.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_order_json := public.create_marketplace_order(
    jsonb_build_array(
      jsonb_build_object('product_id',v_product_a,'quantity',2),
      jsonb_build_object('product_id',v_product_b,'quantity',3)
    ),
    'Rollback-only hosted test address',
    v_buyer_profile.location_lat,v_buyer_profile.location_lng,
    'Rollback-only hosted lifecycle '||v_tag,v_tag||'-order'
  );
  EXECUTE 'RESET ROLE';
  v_order := (v_order_json->>'id')::UUID;

  SET CONSTRAINTS ALL IMMEDIATE;

  SELECT count(*) INTO v_count FROM public.order_supplier_allocations WHERE order_id=v_order;
  IF v_count<>2 THEN RAISE EXCEPTION 'B2.2 expected two supplier allocations, got %',v_count; END IF;
  SELECT oi.id INTO v_item_a FROM public.order_items oi
    WHERE oi.order_id=v_order AND oi.product_id=v_product_a;
  SELECT oi.id INTO v_item_b FROM public.order_items oi
    WHERE oi.order_id=v_order AND oi.product_id=v_product_b;
  IF v_item_a IS NULL OR v_item_b IS NULL THEN RAISE EXCEPTION 'B2.2 order items missing'; END IF;

  IF (SELECT count(*) FROM public.order_quality_evidence_snapshots
      WHERE order_id=v_order AND evidence_status='available')<>2 THEN
    RAISE EXCEPTION 'B2.2 order-time quality snapshots incomplete';
  END IF;

  -- Advance both suppliers through authorized lifecycle transitions.
  FOR v_count IN 1..2 LOOP
    IF v_count=1 THEN
      PERFORM set_config('request.jwt.claim.sub',v_farmer_a.id::TEXT,TRUE);
    ELSE
      PERFORM set_config('request.jwt.claim.sub',v_farmer_b.id::TEXT,TRUE);
    END IF;
    PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.update_marketplace_order_status(v_order,'confirmed',v_tag);
    PERFORM public.update_marketplace_order_status(v_order,'processing',v_tag);
    PERFORM public.update_marketplace_order_status(v_order,'ready_for_pickup',v_tag);
    EXECUTE 'RESET ROLE';
  END LOOP;

  -- Build the route fixture before consignment approvals. The dispatch RPC
  -- must reject it because no item has an approved consignment yet.
  v_route_data:=jsonb_build_object(
    'order_id',v_order,'order_reference',
    (SELECT order_reference FROM public.orders WHERE id=v_order),
    'capacity_status','within_capacity','vehicle_capacity_kg',100,
    'supplier_count',2,'stop_count',3,'total_distance_km',1,
    'estimated_duration_minutes',30,'verification_snapshot','[]'::jsonb,
    'stops',jsonb_build_array(
      jsonb_build_object('sequence',1,'type','pickup','farmer_id',v_farmer_profile_a.id,
        'farmer_name',v_farmer_profile_a.name,'location',jsonb_build_object('lat',v_farmer_profile_a.location_lat,'lng',v_farmer_profile_a.location_lng),
        'address',v_farmer_profile_a.address,'products',jsonb_build_array(jsonb_build_object('product_name','B2.2 Synthetic Tomato','unit','kg','quantity',2,'variety',v_tag)),
        'quantity_by_unit',jsonb_build_object('kg',2),'cumulative_load_kg',2),
      jsonb_build_object('sequence',2,'type','pickup','farmer_id',v_farmer_profile_b.id,
        'farmer_name',v_farmer_profile_b.name,'location',jsonb_build_object('lat',v_farmer_profile_b.location_lat,'lng',v_farmer_profile_b.location_lng),
        'address',v_farmer_profile_b.address,'products',jsonb_build_array(jsonb_build_object('product_name','B2.2 Synthetic Onion','unit','kg','quantity',3,'variety',v_tag)),
        'quantity_by_unit',jsonb_build_object('kg',3),'cumulative_load_kg',5),
      jsonb_build_object('sequence',3,'type','delivery','buyer_id',v_buyer_profile.id,
        'buyer_name',v_buyer_profile.name,'location',jsonb_build_object('lat',v_buyer_profile.location_lat,'lng',v_buyer_profile.location_lng),
        'address',v_buyer_profile.address,'products','[]'::jsonb,'quantity_by_unit','{}'::jsonb,'cumulative_load_kg',5)
    )
  );
  PERFORM set_config('request.jwt.claim.sub',v_admin.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_count
  FROM public.order_supplier_allocations
  WHERE order_id=v_order AND status='ready_for_pickup';
  IF v_count<>2 THEN
    RAISE EXCEPTION 'B2.2 pre-dispatch fixture not ready: got % ready allocations',v_count;
  END IF;
  BEGIN
    PERFORM public.confirm_marketplace_dispatch_with_route(v_order,100,v_tag,v_route_data);
    RAISE EXCEPTION 'B2.2 dispatch unexpectedly succeeded before all consignments were approved';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS%'
       AND SQLERRM NOT LIKE '%DISPATCH_REQUIRES_ALL_ALLOCATIONS_READY%' THEN
      RAISE;
    END IF;
  END;
  EXECUTE 'RESET ROLE';

  -- Reject only supplier A, resolve it, then re-verify it with approval.
  PERFORM set_config('request.jwt.claim.sub',v_admin.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','service_role',TRUE);
  v_verification_a:=gen_random_uuid();
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM public.record_marketplace_consignment_verification(
    v_admin.id,v_verification_a,v_order,v_item_a,'rejected',
    'B2.2 Synthetic Tomato',FALSE,1,
    'Synthetic fixture mismatch: database quality test only',
    v_tag||'-supplier-a-rejection',NULL,'farmer_pickup',
    v_farmer_profile_a.location_lat,v_farmer_profile_a.location_lng,
    jsonb_build_object(
      'model_version','synthetic-b2.2-fixture-v1-not-yolo',
      'source','synthetic_database_fixture',
      'detected_count',2,'fresh_count',1,'defective_count',1,
      'detections','[{"class":"tomato","confidence":0.50}]'::jsonb
    ),
    'rollback-only/'||v_tag||'-a-rejected.jpg',repeat('3',64)
  );
  v_resolution:=gen_random_uuid();
  PERFORM public.record_marketplace_consignment_resolution(
    v_admin.id,v_order,v_item_a,'replacement_requested',v_tag||'-supplier-a-replacement-request'
  );
  PERFORM public.record_marketplace_consignment_resolution(
    v_admin.id,v_order,v_item_a,'resolved',v_tag||'-supplier-a-resolution'
  );
  EXECUTE 'RESET ROLE';
  INSERT INTO public.consignment_resolution_events (
    id,order_id,order_item_id,actor_id,resolution,notes
  ) VALUES (
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
    v_order,v_item_a,v_admin.id,'resolved',
    v_tag||'-deterministic-resolved-state'
  );
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM public.record_marketplace_consignment_verification(
    v_admin.id,'ffffffff-ffff-4fff-8fff-000000000001',v_order,v_item_a,'approved',
    'B2.2 Synthetic Tomato',TRUE,2,
    'Synthetic fixture re-verification; database only',
    v_tag||'-supplier-a-reverified',NULL,'farmer_pickup',
    v_farmer_profile_a.location_lat,v_farmer_profile_a.location_lng,
    jsonb_build_object(
      'model_version','synthetic-b2.2-fixture-v1-not-yolo',
      'source','synthetic_database_fixture',
      'detected_count',2,'fresh_count',2,'defective_count',0,
      'detections','[{"class":"tomato","confidence":0.99}]'::jsonb
    ),
    'rollback-only/'||v_tag||'-a-approved.jpg',repeat('4',64)
  );
  EXECUTE 'RESET ROLE';

  -- Approve supplier B independently for its own order item.
  PERFORM set_config('request.jwt.claim.sub',v_admin.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','service_role',TRUE);
  v_verification_b:='ffffffff-ffff-4fff-8fff-000000000002';
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM public.record_marketplace_consignment_verification(
    v_admin.id,v_verification_b,v_order,v_item_b,'approved',
    'B2.2 Synthetic Onion',TRUE,3,
    'Synthetic fixture approval for second supplier; database only',
    v_tag||'-supplier-b-approved',NULL,'farmer_pickup',
    v_farmer_profile_b.location_lat,v_farmer_profile_b.location_lng,
    jsonb_build_object(
      'model_version','synthetic-b2.2-fixture-v1-not-yolo',
      'source','synthetic_database_fixture',
      'detected_count',2,'fresh_count',2,'defective_count',0,
      'detections','[{"class":"onion","confidence":0.98}]'::jsonb
    ),
    'rollback-only/'||v_tag||'-b-approved.jpg',repeat('5',64)
  );
  EXECUTE 'RESET ROLE';

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id',cv.id,'order_item_id',cv.order_item_id,'farmer_id',cv.farmer_id,
      'verifier_user_id',cv.verifier_user_id,'verification_point_id',cv.verification_point_id,
      'location_type',cv.location_type,'location_name',cv.location_name,
      'location_address',cv.location_address,'location_lat',cv.location_lat,
      'location_lng',cv.location_lng,'device_lat',cv.device_lat,'device_lng',cv.device_lng,
      'verified_at',cv.verified_at,'decision',cv.decision,
      'declared_product_name',cv.declared_product_name,
      'observed_product_name',cv.observed_product_name,
      'identity_matches',cv.identity_matches,'declared_quantity',cv.declared_quantity,
      'measured_quantity',cv.measured_quantity,'quantity_unit',cv.quantity_unit,
      'manual_quality_notes',cv.manual_quality_notes,'remarks',cv.remarks,
      'original_quality_assessment',cv.original_quality_assessment,
      'new_quality_assessment',cv.new_quality_assessment,
      'evidence_sha256',cv.evidence_sha256,'blockchain_event',cv.blockchain_event
    ) ORDER BY cv.order_item_id,cv.verified_at DESC,cv.id DESC
  ),'[]'::jsonb) INTO v_authoritative_verifications
  FROM (
    SELECT DISTINCT ON (cv.order_item_id) cv.*
    FROM public.consignment_verifications cv
    WHERE cv.order_id=v_order
    ORDER BY cv.order_item_id,cv.verified_at DESC,cv.id DESC
  ) cv;
  v_route_data := v_route_data || jsonb_build_object(
    'verification_snapshot',v_authoritative_verifications
  );

  SELECT count(*) INTO v_count
  FROM public.order_supplier_allocations
  WHERE order_id=v_order AND status='ready_for_pickup';
  IF v_count<>2 THEN
    RAISE EXCEPTION 'B2.2 post-verification allocations not ready: got % statuses=%',
      v_count,(SELECT jsonb_object_agg(farmer_id,status)
               FROM public.order_supplier_allocations WHERE order_id=v_order);
  END IF;

  PERFORM set_config('request.jwt.claim.sub',v_admin.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.confirm_marketplace_dispatch_with_route(v_order,100,v_tag,v_route_data);
  EXECUTE 'RESET ROLE';

  PERFORM set_config('request.jwt.claim.sub',v_buyer.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.update_marketplace_order_status(v_order,'delivered',v_tag);
  EXECUTE 'RESET ROLE';

  -- Canonical hashes include all generated lifecycle events.
  SELECT count(*) INTO v_hash_mismatches
  FROM public.blockchain_traceability_outbox event
  WHERE event.order_id=v_order
    AND event.evidence_hash IS DISTINCT FROM encode(
      extensions.digest(
        convert_to(public.traceability_canonical_json(event.evidence_payload),'UTF8'),'sha256'
      ),'hex'
    );
  IF v_hash_mismatches<>0 THEN RAISE EXCEPTION 'B2.2 canonical evidence/hash mismatch'; END IF;

  v_evidence:=jsonb_build_object(
    'schema_version',1,'event_type','order_created',
    'occurred_at',public.traceability_iso_timestamp(NOW()),
    'status','pending','fixture_source','synthetic_database_duplicate_test'
  );
  v_duplicate_first:=public.enqueue_traceability_event(
    'order_created','orders',v_order,v_tag||'-duplicate',
    NULL,v_order,NULL,NULL,v_buyer_profile.id,
    NULL,NULL,NULL,
    public.traceability_opaque_ref('order',v_order),NULL,v_evidence
  );
  v_duplicate_second:=public.enqueue_traceability_event(
    'order_created','orders',v_order,v_tag||'-duplicate',
    NULL,v_order,NULL,NULL,v_buyer_profile.id,
    NULL,NULL,NULL,
    public.traceability_opaque_ref('order',v_order),NULL,v_evidence
  );
  IF v_duplicate_first IS DISTINCT FROM v_duplicate_second THEN
    RAISE EXCEPTION 'B2.2 duplicate enqueue changed event ID';
  END IF;
  IF (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE event_type='order_created' AND source_table='orders'
        AND source_record_id=v_order AND source_revision=v_tag||'-duplicate')<>1 THEN
    RAISE EXCEPTION 'B2.2 duplicate enqueue persisted more than one row';
  END IF;

  SELECT count(*) INTO v_hash_mismatches
  FROM public.blockchain_traceability_outbox event
  WHERE event.order_id=v_order
    AND event.evidence_hash IS DISTINCT FROM encode(
      extensions.digest(convert_to(
        public.traceability_canonical_json(event.evidence_payload),'UTF8'),'sha256'),'hex');
  IF v_hash_mismatches<>0 THEN RAISE EXCEPTION 'B2.2 duplicate-fixture canonical hash mismatch'; END IF;

  SELECT count(*) INTO v_order_event_count
  FROM public.blockchain_traceability_outbox WHERE order_id=v_order;

  -- Exact event-type inventory and per-supplier counts.
  IF (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND event_type='order_created')<>2
     OR (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND event_type='supplier_allocation')<>2
     OR (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND event_type='product_quality_evidence')<>2
     OR (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND event_type='verification_rejected')<>1
     OR (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND event_type='consignment_verified')<>2
     OR (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND event_type='verification_resolution')<>4
     OR (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND event_type='dispatch_confirmed')<>1
     OR (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND event_type='delivery_confirmed')<>1
  THEN RAISE EXCEPTION 'B2.2 exact lifecycle inventory mismatch; total=%, counts={order_created:%,supplier_allocation:%,quality:%,rejected:%,verified:%,resolution:%,dispatch:%,delivery:%}',
    v_order_event_count,
    (SELECT count(*) FROM public.blockchain_traceability_outbox WHERE order_id=v_order AND event_type='order_created'),
    (SELECT count(*) FROM public.blockchain_traceability_outbox WHERE order_id=v_order AND event_type='supplier_allocation'),
    (SELECT count(*) FROM public.blockchain_traceability_outbox WHERE order_id=v_order AND event_type='product_quality_evidence'),
    (SELECT count(*) FROM public.blockchain_traceability_outbox WHERE order_id=v_order AND event_type='verification_rejected'),
    (SELECT count(*) FROM public.blockchain_traceability_outbox WHERE order_id=v_order AND event_type='consignment_verified'),
    (SELECT count(*) FROM public.blockchain_traceability_outbox WHERE order_id=v_order AND event_type='verification_resolution'),
    (SELECT count(*) FROM public.blockchain_traceability_outbox WHERE order_id=v_order AND event_type='dispatch_confirmed'),
    (SELECT count(*) FROM public.blockchain_traceability_outbox WHERE order_id=v_order AND event_type='delivery_confirmed'); END IF;

  IF (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND farmer_id=v_farmer_profile_a.id
        AND event_type='consignment_verified')<>1
     OR (SELECT count(*) FROM public.blockchain_traceability_outbox
      WHERE order_id=v_order AND farmer_id=v_farmer_profile_b.id
        AND event_type='consignment_verified')<>1
  THEN RAISE EXCEPTION 'B2.2 per-supplier approved verification count mismatch'; END IF;

  -- Buyer/admin traceability authorization must return nonempty, correct rows.
  PERFORM set_config('request.jwt.claim.sub',v_buyer.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  SELECT count(*) INTO v_count FROM public.get_authorized_traceability_events(v_order,NULL,201,NULL,NULL);
  IF v_count=0 OR v_count<>v_order_event_count THEN
    RAISE EXCEPTION 'B2.2 buyer traceability result incorrect: got %, expected %',v_count,v_order_event_count;
  END IF;

  PERFORM set_config('request.jwt.claim.sub',v_admin.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  SELECT count(*) INTO v_count FROM public.get_authorized_traceability_events(v_order,NULL,201,NULL,NULL);
  IF v_count=0 OR v_count<>v_order_event_count THEN
    RAISE EXCEPTION 'B2.2 admin traceability result incorrect: got %, expected %',v_count,v_order_event_count;
  END IF;

  -- Cross-buyer order traceability must be rejected.
  PERFORM set_config('request.jwt.claim.sub',v_buyer_b.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  BEGIN
    PERFORM 1 FROM public.get_authorized_traceability_events(v_order,NULL,201,NULL,NULL);
    RAISE EXCEPTION 'B2.2 cross-buyer traceability unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%TRACEABILITY_ACCESS_FORBIDDEN%' THEN RAISE; END IF;
  END;

  -- Farmer visibility: own product/order visible; the other supplier's product forbidden.
  PERFORM set_config('request.jwt.claim.sub',v_farmer_a.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  SELECT count(*) INTO v_count FROM public.get_authorized_traceability_events(NULL,v_product_a,201,NULL,NULL);
  IF v_count=0 THEN RAISE EXCEPTION 'B2.2 farmer A own product traceability is empty'; END IF;
  BEGIN
    PERFORM 1 FROM public.get_authorized_traceability_events(NULL,v_product_b,201,NULL,NULL);
    RAISE EXCEPTION 'B2.2 farmer A cross-farmer product visibility unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%TRACEABILITY_ACCESS_FORBIDDEN%' THEN RAISE; END IF;
  END;
  SELECT count(*) INTO v_count FROM public.get_authorized_traceability_events(v_order,NULL,201,NULL,NULL);
  IF v_count=0 THEN RAISE EXCEPTION 'B2.2 farmer A order traceability is empty'; END IF;

  PERFORM set_config('request.jwt.claim.sub',v_farmer_b.id::TEXT,TRUE);
  PERFORM set_config('request.jwt.claim.role','authenticated',TRUE);
  SELECT count(*) INTO v_count FROM public.get_authorized_traceability_events(NULL,v_product_b,201,NULL,NULL);
  IF v_count=0 THEN RAISE EXCEPTION 'B2.2 farmer B own product traceability is empty'; END IF;

  RAISE NOTICE 'B2.2 rollback-only lifecycle passed; tag=%, order=%, allocations=2, outbox_events=%',
    v_tag,v_order,v_order_event_count;
END;
$b2_2$;

ROLLBACK;


