\set ON_ERROR_STOP on

INSERT INTO public.users (id, email, password_hash, role, is_verified)
VALUES ('55555555-5555-4555-8555-555555555555', 'b2-unrelated-buyer@local.invalid', 'x', 'buyer', TRUE);
INSERT INTO public.buyers (id, user_id, name, type)
VALUES ('a1000000-0000-4000-8000-000000000004',
        '55555555-5555-4555-8555-555555555555', 'Unrelated B2 Buyer', 'retailer');

DO $acl$
DECLARE
  v_signature TEXT;
  v_oid REGPROCEDURE;
  v_all TEXT[] := ARRAY[
    'public.traceability_canonical_json(jsonb)',
    'public.traceability_iso_timestamp(timestamp with time zone)',
    'public.traceability_opaque_ref(text,uuid)',
    'public.enqueue_traceability_event(text,text,uuid,text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb)',
    'public.traceability_order_event_id(uuid,text)',
    'public.get_blockchain_traceability_event_descriptor(uuid)',
    'public.traceability_capture_quality_event()',
    'public.traceability_capture_order_quality_snapshot()',
    'public.traceability_capture_order_event()',
    'public.traceability_capture_allocation_event()',
    'public.traceability_capture_verification_event()',
    'public.traceability_capture_resolution_event()',
    'public.traceability_capture_dispatch_event()',
    'public.blockchain_traceability_immutable_fields()',
    'public.blockchain_traceability_outbox_no_delete()',
    'public.claim_blockchain_traceability_events(integer,integer)',
    'public.acquire_blockchain_traceability_signer_lease(text,integer)',
    'public.release_blockchain_traceability_signer_lease(text,uuid)',
    'public.mark_blockchain_traceability_submitted(uuid,uuid,text,numeric,text)',
    'public.confirm_blockchain_traceability_event(uuid,uuid,text,numeric,text,bigint,text)',
    'public.fail_blockchain_traceability_event(uuid,uuid,text,boolean)',
    'public.mark_blockchain_traceability_reorged(uuid,uuid,bigint,text)',
    'public.recover_failed_blockchain_traceability_event(uuid)',
    'public.get_authorized_traceability_events(uuid,uuid,integer,timestamp with time zone,uuid)'
  ];
  v_worker TEXT[] := ARRAY[
    'public.claim_blockchain_traceability_events(integer,integer)',
    'public.get_blockchain_traceability_event_descriptor(uuid)',
    'public.acquire_blockchain_traceability_signer_lease(text,integer)',
    'public.release_blockchain_traceability_signer_lease(text,uuid)',
    'public.mark_blockchain_traceability_submitted(uuid,uuid,text,numeric,text)',
    'public.confirm_blockchain_traceability_event(uuid,uuid,text,numeric,text,bigint,text)',
    'public.fail_blockchain_traceability_event(uuid,uuid,text,boolean)',
    'public.mark_blockchain_traceability_reorged(uuid,uuid,bigint,text)',
    'public.recover_failed_blockchain_traceability_event(uuid)'
  ];
  v_read TEXT := 'public.get_authorized_traceability_events(uuid,uuid,integer,timestamp with time zone,uuid)';
BEGIN
  FOREACH v_signature IN ARRAY v_all LOOP
    v_oid := to_regprocedure(v_signature);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'B2 missing function %', v_signature; END IF;
    IF has_function_privilege('anon', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'B2 anon can execute %', v_signature;
    END IF;
    IF has_function_privilege('authenticated', v_oid, 'EXECUTE')
       IS DISTINCT FROM (v_signature = v_read) THEN
      RAISE EXCEPTION 'B2 authenticated execute privilege mismatch for %', v_signature;
    END IF;
    IF has_function_privilege('service_role', v_oid, 'EXECUTE')
       IS DISTINCT FROM (v_signature = ANY(v_worker)) THEN
      RAISE EXCEPTION 'B2 service_role execute privilege mismatch for %', v_signature;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc AS proc
      CROSS JOIN LATERAL aclexplode(proc.proacl) AS acl
      WHERE proc.oid = v_oid AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'B2 PUBLIC can execute %', v_signature;
    END IF;
  END LOOP;

  FOREACH v_signature IN ARRAY ARRAY[
    'public.blockchain_traceability_entities',
    'public.blockchain_traceability_outbox',
    'public.blockchain_traceability_signer_leases'
  ] LOOP
    IF has_table_privilege('anon', v_signature, 'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('authenticated', v_signature, 'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('service_role', v_signature, 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'B2 application role has direct table privileges on %', v_signature;
    END IF;
  END LOOP;
END;
$acl$;

DO $denials$
BEGIN
  EXECUTE 'SET LOCAL ROLE anon';
  BEGIN
    PERFORM 1 FROM public.claim_blockchain_traceability_events(1, 120);
    RAISE EXCEPTION 'B2 anon unexpectedly executed worker RPC';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.traceability_opaque_ref(
      'order', 'a1000000-0000-4000-8000-000000000003'
    );
    RAISE EXCEPTION 'B2 authenticated unexpectedly executed internal helper';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE service_role';
  BEGIN
    INSERT INTO public.blockchain_traceability_outbox DEFAULT VALUES;
    RAISE EXCEPTION 'B2 service_role unexpectedly inserted an outbox event';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    UPDATE public.blockchain_traceability_outbox SET evidence_payload = '{}'::JSONB;
    RAISE EXCEPTION 'B2 service_role unexpectedly modified evidence';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    DELETE FROM public.blockchain_traceability_outbox;
    RAISE EXCEPTION 'B2 service_role unexpectedly deleted an outbox event';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  EXECUTE 'RESET ROLE';
END;
$denials$;

DO $isolation$
DECLARE
  v_order UUID := (
    SELECT id FROM public.orders WHERE idempotency_key = 'b2-order-multiline'
  );
  v_count INTEGER;
  v_allocation_count INTEGER;
  v_cursor_created TIMESTAMPTZ;
  v_cursor_id UUID;
  v_page_one UUID[];
  v_page_two UUID[];
  v_denied BOOLEAN;
BEGIN
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', '', TRUE);
  BEGIN
    PERFORM 1 FROM public.get_authorized_traceability_events(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', NULL, 10, NULL, NULL
    );
    RAISE EXCEPTION 'B2 unauthenticated user unexpectedly read traceability records';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'UNAUTHENTICATED' THEN RAISE; END IF;
  END;
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', TRUE);
  SELECT COUNT(*), COUNT(*) FILTER (WHERE event_type = 'supplier_allocation')
  INTO v_count, v_allocation_count
  FROM public.get_authorized_traceability_events(v_order, NULL, 201, NULL, NULL);
  IF v_count < 10 OR v_allocation_count <> 2 THEN
    RAISE EXCEPTION 'B2 buyer traceability access failed';
  END IF;

  BEGIN
    PERFORM 1 FROM public.get_authorized_traceability_events(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', NULL, 10, NULL, NULL
    );
    RAISE EXCEPTION 'B2 unrelated buyer unexpectedly read another order';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_ACCESS_FORBIDDEN' THEN RAISE; END IF;
  END;
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', TRUE);
  SELECT COUNT(*), COUNT(*) FILTER (WHERE event_type = 'supplier_allocation')
  INTO v_count, v_allocation_count
  FROM public.get_authorized_traceability_events(v_order, NULL, 201, NULL, NULL);
  IF v_count < 10 OR v_allocation_count <> 1 THEN
    RAISE EXCEPTION 'B2 farmer did not receive only own allocation events';
  END IF;
  SELECT COUNT(*) INTO v_count
  FROM public.get_authorized_traceability_events(
    NULL, 'a2000000-0000-4000-8000-000000000001', 201, NULL, NULL
  );
  IF v_count <> 3 THEN RAISE EXCEPTION 'B2 own-product authorization failed'; END IF;

  v_denied := FALSE;
  BEGIN
    PERFORM 1 FROM public.get_authorized_traceability_events(
      NULL, 'a2000000-0000-4000-8000-000000000003', 10, NULL, NULL
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_ACCESS_FORBIDDEN' THEN RAISE; END IF;
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN RAISE EXCEPTION 'B2 farmer read another farmer product'; END IF;

  SELECT created_at, id INTO v_cursor_created, v_cursor_id
  FROM public.get_authorized_traceability_events(v_order, NULL, 2, NULL, NULL)
  ORDER BY created_at DESC, id DESC LIMIT 1;
  SELECT array_agg(id ORDER BY created_at, id) INTO v_page_one
  FROM public.get_authorized_traceability_events(v_order, NULL, 2, NULL, NULL);
  SELECT array_agg(id ORDER BY created_at, id) INTO v_page_two
  FROM public.get_authorized_traceability_events(
    v_order, NULL, 2, v_cursor_created, v_cursor_id
  );
  IF cardinality(v_page_one) <> 2 OR cardinality(v_page_two) <> 2
     OR v_page_one && v_page_two THEN
    RAISE EXCEPTION 'B2 traceability cursor pagination duplicated or omitted a page';
  END IF;
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', TRUE);
  SELECT COUNT(*) FILTER (WHERE event_type = 'supplier_allocation') INTO v_allocation_count
  FROM public.get_authorized_traceability_events(v_order, NULL, 201, NULL, NULL);
  IF v_allocation_count <> 1 THEN
    RAISE EXCEPTION 'B2 second farmer did not receive only their own allocation';
  END IF;
  EXECUTE 'RESET ROLE';

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', '44444444-4444-4444-8444-444444444444', TRUE);
  SELECT COUNT(*) INTO v_count
  FROM public.get_authorized_traceability_events(v_order, NULL, 201, NULL, NULL);
  IF v_count < 10 THEN RAISE EXCEPTION 'B2 administrator traceability access failed'; END IF;
  EXECUTE 'RESET ROLE';
END;
$isolation$;

DO $immutability$
DECLARE
  v_product UUID := 'a2000000-0000-4000-8000-000000000004';
  v_farmer UUID := 'a1000000-0000-4000-8000-000000000001';
  v_event UUID;
  v_conflict_event UUID;
  v_unrecoverable_event UUID;
  v_evidence JSONB := jsonb_build_object(
    'schema_version', 1,
    'event_type', 'product_quality_evidence',
    'occurred_at', '2026-12-04T10:00:00.000000Z',
    'image_sha256', repeat('0', 64),
    'assessment_snapshot_sha256', repeat('1', 64)
  );
  v_original JSONB;
  v_recovered BOOLEAN;
  v_status TEXT;
  v_hash TEXT := '0x' || repeat('a', 64);
  v_address TEXT := '0x1111111111111111111111111111111111111111';
BEGIN
  v_event := public.enqueue_traceability_event(
    'product_quality_evidence', 'product_quality_assessments', v_product, 'terminal-recovery',
    v_product, NULL, NULL, v_farmer, NULL, NULL, NULL, NULL,
    public.traceability_opaque_ref('product', v_product), NULL, v_evidence
  );
  SELECT evidence_payload INTO v_original
  FROM public.blockchain_traceability_outbox WHERE id = v_event;
  UPDATE public.blockchain_traceability_outbox
  SET status = 'failed', last_error_code = 'TX_REVERTED',
      transaction_hash = v_hash, chain_id = 31337, contract_address = v_address
  WHERE id = v_event;

  BEGIN
    UPDATE public.blockchain_traceability_outbox
    SET evidence_payload = jsonb_set(evidence_payload, '{image_sha256}', '"2"'::JSONB)
    WHERE id = v_event;
    RAISE EXCEPTION 'B2 terminal evidence mutation unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_EVIDENCE_IMMUTABLE' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.blockchain_traceability_outbox
    SET receipt_poll_attempts = receipt_poll_attempts + 1
    WHERE id = v_event;
    RAISE EXCEPTION 'B2 terminal receipt-poll counter mutation unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_TERMINAL_STATE_IMMUTABLE' THEN RAISE; END IF;
  END;
  BEGIN
    DELETE FROM public.blockchain_traceability_outbox WHERE id = v_event;
    RAISE EXCEPTION 'B2 outbox deletion unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_OUTBOX_IMMUTABLE' THEN RAISE; END IF;
  END;

  v_conflict_event := public.enqueue_traceability_event(
    'product_quality_evidence', 'product_quality_assessments', v_product, 'integrity-conflict',
    v_product, NULL, NULL, v_farmer, NULL, NULL, NULL, NULL,
    public.traceability_opaque_ref('product', v_product), NULL, v_evidence
  );
  UPDATE public.blockchain_traceability_outbox
  SET status = 'integrity_conflict', last_error_code = 'INTEGRITY_CONFLICT'
  WHERE id = v_conflict_event;

  v_unrecoverable_event := public.enqueue_traceability_event(
    'product_quality_evidence', 'product_quality_assessments', v_product, 'rpc-failure-recovery',
    v_product, NULL, NULL, v_farmer, NULL, NULL, NULL, NULL,
    public.traceability_opaque_ref('product', v_product), NULL, v_evidence
  );
  UPDATE public.blockchain_traceability_outbox
  SET status = 'failed', last_error_code = 'RPC_UNAVAILABLE'
  WHERE id = v_unrecoverable_event;

  DELETE FROM public.products WHERE id = v_product;
  IF EXISTS (
    SELECT 1 FROM public.blockchain_traceability_outbox
    WHERE id IN (v_event, v_conflict_event) AND product_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'B2 terminal FK SET NULL did not preserve outbox rows';
  END IF;

  EXECUTE 'SET LOCAL ROLE service_role';
  v_recovered := public.recover_failed_blockchain_traceability_event(v_event);
  EXECUTE 'RESET ROLE';
  SELECT status INTO v_status FROM public.blockchain_traceability_outbox WHERE id = v_event;
  IF v_recovered IS NOT TRUE OR v_status <> 'pending'
     OR (SELECT evidence_payload FROM public.blockchain_traceability_outbox WHERE id = v_event)
       IS DISTINCT FROM v_original
     OR (SELECT transaction_hash FROM public.blockchain_traceability_outbox WHERE id = v_event)
       IS NOT NULL
     OR (SELECT chain_id FROM public.blockchain_traceability_outbox WHERE id = v_event) <> 31337
     OR (SELECT contract_address FROM public.blockchain_traceability_outbox WHERE id = v_event) <> v_address
     OR (SELECT manual_recovery_count FROM public.blockchain_traceability_outbox WHERE id = v_event) <> 1 THEN
    RAISE EXCEPTION 'B2 controlled recovery changed evidence or failed to reset a reverted tx';
  END IF;
  IF public.recover_failed_blockchain_traceability_event(v_conflict_event) IS TRUE
     OR (SELECT status FROM public.blockchain_traceability_outbox WHERE id = v_conflict_event)
       <> 'integrity_conflict' THEN
    RAISE EXCEPTION 'B2 integrity conflict was automatically recoverable';
  END IF;

  IF public.recover_failed_blockchain_traceability_event(v_unrecoverable_event) IS TRUE
     OR (SELECT status FROM public.blockchain_traceability_outbox
         WHERE id = v_unrecoverable_event) <> 'failed'
     OR (SELECT last_error_code FROM public.blockchain_traceability_outbox
         WHERE id = v_unrecoverable_event) <> 'RPC_UNAVAILABLE' THEN
    RAISE EXCEPTION 'B2 recovery accepted a non-allowlisted failed event';
  END IF;
END;
$immutability$;

DO $claim$
DECLARE
  v_event UUID := (
    SELECT id FROM public.blockchain_traceability_outbox
    WHERE source_revision = 'terminal-recovery'
  );
  v_first RECORD;
  v_second RECORD;
  v_third RECORD;
  v_fourth RECORD;
  v_fifth RECORD;
  v_sixth RECORD;
  v_reorg_detected_at TIMESTAMPTZ;
  v_claimed_count INTEGER;
  v_hash TEXT := '0x' || repeat('b', 64);
  v_address TEXT := '0x1111111111111111111111111111111111111111';
BEGIN
  UPDATE public.blockchain_traceability_outbox
  SET retry_after = NOW() + INTERVAL '1 day'
  WHERE status IN ('pending', 'submitted', 'confirmed') AND id <> v_event;
  UPDATE public.blockchain_traceability_outbox
  SET retry_after = NOW(), lease_id = NULL, lease_until = NULL
  WHERE id = v_event;

  BEGIN
    PERFORM 1 FROM public.claim_blockchain_traceability_events(NULL, 120);
    RAISE EXCEPTION 'B2 NULL worker claim limit was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_CLAIM_ARGUMENTS_INVALID' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM 1 FROM public.claim_blockchain_traceability_events(1, NULL);
    RAISE EXCEPTION 'B2 NULL lease duration was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_CLAIM_ARGUMENTS_INVALID' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM 1 FROM public.claim_blockchain_traceability_events(0, 120);
    RAISE EXCEPTION 'B2 zero worker claim limit was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_CLAIM_ARGUMENTS_INVALID' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM 1 FROM public.claim_blockchain_traceability_events(1, 601);
    RAISE EXCEPTION 'B2 excessive worker lease duration was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_CLAIM_ARGUMENTS_INVALID' THEN RAISE; END IF;
  END;

  SELECT * INTO v_first
  FROM public.claim_blockchain_traceability_events(1, 30)
  WHERE id = v_event;
  IF v_first.id IS NULL THEN RAISE EXCEPTION 'B2 worker did not claim target event'; END IF;
  UPDATE public.blockchain_traceability_outbox
  SET lease_until = NOW() - INTERVAL '1 second'
  WHERE id = v_event;
  SELECT * INTO v_second
  FROM public.claim_blockchain_traceability_events(1, 30)
  WHERE id = v_event;
  IF v_second.id IS NULL OR v_second.lease_id = v_first.lease_id THEN
    RAISE EXCEPTION 'B2 expired event lease was not reclaimed';
  END IF;
  IF public.mark_blockchain_traceability_submitted(
    v_event, v_first.lease_id, v_hash, 31337, v_address
  ) IS TRUE THEN
    RAISE EXCEPTION 'B2 stale worker updated an event after lease recovery';
  END IF;
  IF public.mark_blockchain_traceability_submitted(
    v_event, v_second.lease_id, v_hash, 31337, v_address
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'B2 active worker could not persist its submission';
  END IF;
  UPDATE public.blockchain_traceability_outbox SET retry_after = NOW() WHERE id = v_event;
  SELECT * INTO v_third
  FROM public.claim_blockchain_traceability_events(1, 30)
  WHERE id = v_event;
  IF v_third.id IS NULL THEN RAISE EXCEPTION 'B2 submitted event was not claimable for reconciliation'; END IF;
  IF public.mark_blockchain_traceability_submitted(
    v_event, v_third.lease_id, '0x' || repeat('c', 64), 31338,
    '0x2222222222222222222222222222222222222222'
  ) IS TRUE THEN
    RAISE EXCEPTION 'B2 worker reassigned an event to a different chain/contract';
  END IF;
  SELECT COUNT(*) INTO v_claimed_count
  FROM public.blockchain_traceability_outbox
  WHERE id = v_event AND status = 'submitted' AND chain_id = 31337
    AND lower(contract_address) = lower(v_address);
  IF v_claimed_count <> 1 THEN
    RAISE EXCEPTION 'B2 rejected reassignment mutated persisted chain identity';
  END IF;

  IF public.fail_blockchain_traceability_event(
    v_event, v_third.lease_id, 'RPC_UNAVAILABLE', TRUE
  ) <> 'submitted' THEN
    RAISE EXCEPTION 'B2 transient submitted-event RPC failure changed its status';
  END IF;
  IF (SELECT receipt_poll_attempts FROM public.blockchain_traceability_outbox
      WHERE id = v_event) <> 1
     OR (SELECT submission_attempts FROM public.blockchain_traceability_outbox
         WHERE id = v_event) <> 2
     OR (SELECT last_error_code FROM public.blockchain_traceability_outbox
         WHERE id = v_event) <> 'RPC_UNAVAILABLE'
     OR (SELECT retry_after FROM public.blockchain_traceability_outbox
         WHERE id = v_event) <= NOW() THEN
    RAISE EXCEPTION 'B2 submitted-event retry was not separately counted and backed off';
  END IF;

  UPDATE public.blockchain_traceability_outbox SET retry_after = NOW() WHERE id = v_event;
  SELECT * INTO v_fourth
  FROM public.claim_blockchain_traceability_events(1, 30)
  WHERE id = v_event;
  IF v_fourth.id IS NULL OR v_fourth.status <> 'submitted'
     OR v_fourth.receipt_poll_attempts <> 2
     OR v_fourth.submission_attempts <> 2 THEN
    RAISE EXCEPTION 'B2 submitted-event reclaim changed submission accounting';
  END IF;
  IF public.confirm_blockchain_traceability_event(
    v_event, v_fourth.lease_id, v_hash, 31337, v_address, 100,
    '0x' || repeat('d', 64)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'B2 could not establish confirmation metadata for reorg validation';
  END IF;
  IF (SELECT reorg_detected_at FROM public.blockchain_traceability_outbox
      WHERE id = v_event) IS NOT NULL THEN
    RAISE EXCEPTION 'B2 first confirmation was incorrectly recorded as a reorganization';
  END IF;

  UPDATE public.blockchain_traceability_outbox
  SET retry_after = NOW() WHERE id = v_event;
  SELECT * INTO v_fifth
  FROM public.claim_blockchain_traceability_events(1, 30)
  WHERE id = v_event;
  IF v_fifth.id IS NULL OR v_fifth.status <> 'confirmed' THEN
    RAISE EXCEPTION 'B2 confirmed event was not claimable for reorg reconciliation';
  END IF;
  IF public.confirm_blockchain_traceability_event(
    v_event, v_fifth.lease_id, v_hash, 31337, v_address, 100,
    '0x' || repeat('d', 64)
  ) IS NOT TRUE
     OR (SELECT reorg_detected_at FROM public.blockchain_traceability_outbox
         WHERE id = v_event) IS NOT NULL THEN
    RAISE EXCEPTION 'B2 ordinary confirmation reconciliation was recorded as a reorganization';
  END IF;

  UPDATE public.blockchain_traceability_outbox
  SET retry_after = NOW() WHERE id = v_event;
  SELECT * INTO v_sixth
  FROM public.claim_blockchain_traceability_events(1, 30)
  WHERE id = v_event;
  IF v_sixth.id IS NULL OR v_sixth.status <> 'confirmed' THEN
    RAISE EXCEPTION 'B2 confirmed event was not reclaimable for reorg detection';
  END IF;
  IF public.mark_blockchain_traceability_reorged(
    v_event, v_sixth.lease_id, 100, '0x' || repeat('e', 64)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'B2 changed confirmation block was not recognized as a reorg';
  END IF;
  IF (SELECT status FROM public.blockchain_traceability_outbox WHERE id = v_event) <> 'pending'
     OR (SELECT transaction_hash FROM public.blockchain_traceability_outbox WHERE id = v_event) IS NOT NULL
     OR (SELECT chain_id FROM public.blockchain_traceability_outbox WHERE id = v_event) <> 31337
     OR (SELECT contract_address FROM public.blockchain_traceability_outbox WHERE id = v_event) <> v_address
     OR (SELECT reorg_detected_at FROM public.blockchain_traceability_outbox WHERE id = v_event) IS NULL THEN
    RAISE EXCEPTION 'B2 reorg transition did not preserve the chain identity or retry safely';
  END IF;
  SELECT reorg_detected_at INTO v_reorg_detected_at
  FROM public.blockchain_traceability_outbox WHERE id = v_event;

  UPDATE public.blockchain_traceability_outbox
  SET retry_after = NOW() WHERE id = v_event;
  SELECT * INTO v_third
  FROM public.claim_blockchain_traceability_events(1, 30)
  WHERE id = v_event;
  IF v_third.id IS NULL
     OR public.mark_blockchain_traceability_submitted(
       v_event, v_third.lease_id, '0x' || repeat('f', 64), 31337, v_address
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'B2 reorged event could not be safely re-submitted';
  END IF;
  UPDATE public.blockchain_traceability_outbox
  SET retry_after = NOW() WHERE id = v_event;
  SELECT * INTO v_fourth
  FROM public.claim_blockchain_traceability_events(1, 30)
  WHERE id = v_event;
  IF v_fourth.id IS NULL
     OR public.confirm_blockchain_traceability_event(
       v_event, v_fourth.lease_id, '0x' || repeat('f', 64), 31337, v_address,
       101, '0x' || repeat('1', 64)
     ) IS NOT TRUE
     OR (SELECT reorg_detected_at FROM public.blockchain_traceability_outbox
         WHERE id = v_event) IS DISTINCT FROM v_reorg_detected_at THEN
    RAISE EXCEPTION 'B2 re-confirmation did not preserve legitimate reorg history';
  END IF;
END;
$claim$;

SELECT 'local PostgreSQL B2 permissions, isolation, recovery, and lease checks passed' AS result;
