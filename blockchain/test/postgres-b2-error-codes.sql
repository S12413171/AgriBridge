\set ON_ERROR_STOP on

DO $error_codes$
DECLARE
  v_codes TEXT[] := ARRAY[
    'CONFIG_INVALID',
    'RPC_UNAVAILABLE',
    'SIGNER_LOCK_BUSY',
    'TX_SUBMISSION_UNKNOWN',
    'TX_REVERTED',
    'RECEIPT_MISMATCH',
    'EVIDENCE_HASH_MISMATCH',
    'INTEGRITY_CONFLICT',
    'WORKER_INTERNAL',
    'PARENT_EVENT_PENDING',
    'CONFIRMATION_PENDING'
  ];
  v_code TEXT;
  v_event UUID;
  v_lease UUID;
  v_status TEXT;
  v_expected_status TEXT;
  v_evidence JSONB;
  v_hash TEXT;
BEGIN
  FOREACH v_code IN ARRAY v_codes LOOP
    v_lease := gen_random_uuid();
    v_evidence := jsonb_build_object(
      'schema_version', 1,
      'event_type', 'product_quality_evidence',
      'occurred_at', '2026-12-05T00:00:00.000000Z',
      'salt', gen_random_uuid()::TEXT,
      'error_code_test', v_code
    );
    v_hash := encode(extensions.digest(convert_to(
      public.traceability_canonical_json(v_evidence), 'UTF8'
    ), 'sha256'), 'hex');
    INSERT INTO public.blockchain_traceability_outbox (
      event_type, source_table, source_record_id, source_revision, subject_ref,
      evidence_payload, evidence_hash, lease_id, lease_until
    ) VALUES (
      'product_quality_evidence',
      'product_quality_assessments',
      gen_random_uuid(),
      'error-code-' || lower(v_code),
      gen_random_uuid(),
      v_evidence,
      v_hash,
      v_lease,
      NOW() + INTERVAL '1 minute'
    )
    RETURNING id INTO v_event;

    v_status := public.fail_blockchain_traceability_event(
      v_event, v_lease, v_code, FALSE
    );
    v_expected_status := CASE
      WHEN v_code IN (
        'INTEGRITY_CONFLICT', 'EVIDENCE_HASH_MISMATCH', 'RECEIPT_MISMATCH'
      ) THEN 'integrity_conflict'
      ELSE 'failed'
    END;
    IF v_status IS DISTINCT FROM v_expected_status
       OR (SELECT last_error_code
           FROM public.blockchain_traceability_outbox
           WHERE id = v_event) IS DISTINCT FROM v_code THEN
      RAISE EXCEPTION 'B2 error code % was not persisted with expected status', v_code;
    END IF;
  END LOOP;

  v_lease := gen_random_uuid();
  v_evidence := jsonb_build_object(
    'schema_version', 1,
    'event_type', 'product_quality_evidence',
    'occurred_at', '2026-12-05T00:00:00.000000Z',
    'salt', gen_random_uuid()::TEXT
  );
  v_hash := encode(extensions.digest(convert_to(
    public.traceability_canonical_json(v_evidence), 'UTF8'
  ), 'sha256'), 'hex');
  INSERT INTO public.blockchain_traceability_outbox (
    event_type, source_table, source_record_id, source_revision, subject_ref,
    evidence_payload, evidence_hash, lease_id, lease_until
  ) VALUES (
    'product_quality_evidence',
    'product_quality_assessments',
    gen_random_uuid(),
    'error-code-null',
    gen_random_uuid(),
    v_evidence,
    v_hash,
    v_lease,
    NOW() + INTERVAL '1 minute'
  )
  RETURNING id INTO v_event;

  BEGIN
    PERFORM public.fail_blockchain_traceability_event(v_event, v_lease, NULL, FALSE);
    RAISE EXCEPTION 'B2 NULL worker error code was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'TRACEABILITY_ERROR_CODE_INVALID' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO public.blockchain_traceability_outbox (
      event_type, source_table, source_record_id, source_revision, subject_ref,
      evidence_payload, evidence_hash, last_error_code
    ) VALUES (
      'product_quality_evidence',
      'product_quality_assessments',
      gen_random_uuid(),
      'error-code-invalid',
      gen_random_uuid(),
      v_evidence,
      v_hash,
      'UNSUPPORTED_ERROR'
    );
    RAISE EXCEPTION 'B2 unsupported error code passed the table constraint';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$error_codes$;

SELECT 'local PostgreSQL supported error-code persistence checks passed' AS result;
