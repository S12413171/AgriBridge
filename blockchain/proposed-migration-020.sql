-- PROPOSAL ONLY. Do not apply to hosted Supabase without explicit owner approval.
-- This additive migration targets the schema produced by migrations 001-019.
-- It does not modify those migrations and performs no historical backfill.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE public.blockchain_traceability_entities (
  entity_type TEXT NOT NULL CHECK (entity_type IN ('product', 'order', 'farmer')),
  source_record_id UUID NOT NULL,
  opaque_ref UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (entity_type, source_record_id)
);

REVOKE ALL ON public.blockchain_traceability_entities FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.blockchain_traceability_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'product_quality_evidence',
    'order_created',
    'supplier_allocation',
    'consignment_verified',
    'verification_rejected',
    'verification_resolution',
    'dispatch_confirmed',
    'delivery_confirmed'
  )),
  source_table TEXT NOT NULL CHECK (source_table IN (
    'product_quality_assessments',
    'order_quality_evidence_snapshots',
    'orders',
    'order_supplier_allocations',
    'consignment_verifications',
    'consignment_resolution_events',
    'logistics_routes'
  )),
  source_record_id UUID NOT NULL,
  source_revision TEXT NOT NULL,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  order_item_id UUID REFERENCES public.order_items(id) ON DELETE SET NULL,
  farmer_id UUID REFERENCES public.farmers(id) ON DELETE SET NULL,
  buyer_id UUID REFERENCES public.buyers(id) ON DELETE SET NULL,
  verification_id UUID REFERENCES public.consignment_verifications(id) ON DELETE SET NULL,
  resolution_id UUID REFERENCES public.consignment_resolution_events(id) ON DELETE SET NULL,
  route_id UUID REFERENCES public.logistics_routes(id) ON DELETE SET NULL,
  subject_ref UUID NOT NULL,
  related_event_id UUID REFERENCES public.blockchain_traceability_outbox(id) ON DELETE RESTRICT,
  evidence_schema_version INTEGER NOT NULL DEFAULT 1 CHECK (evidence_schema_version > 0),
  evidence_payload JSONB NOT NULL CHECK (jsonb_typeof(evidence_payload) = 'object'),
  evidence_hash TEXT NOT NULL CHECK (evidence_hash ~ '^[0-9a-f]{64}$'),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'submitted', 'confirmed', 'failed', 'integrity_conflict')),
  submission_attempts INTEGER NOT NULL DEFAULT 0 CHECK (submission_attempts >= 0),
  receipt_poll_attempts INTEGER NOT NULL DEFAULT 0 CHECK (receipt_poll_attempts >= 0),
  reconciliation_attempts INTEGER NOT NULL DEFAULT 0 CHECK (reconciliation_attempts >= 0),
  retry_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_id UUID,
  lease_until TIMESTAMPTZ,
  chain_id NUMERIC(78, 0) CHECK (chain_id IS NULL OR chain_id > 0),
  contract_address TEXT CHECK (
    contract_address IS NULL OR contract_address ~ '^0x[0-9a-fA-F]{40}$'
  ),
  transaction_hash TEXT CHECK (
    transaction_hash IS NULL OR transaction_hash ~ '^0x[0-9a-fA-F]{64}$'
  ),
  confirmation_block_number BIGINT CHECK (
    confirmation_block_number IS NULL OR confirmation_block_number >= 0
  ),
  confirmation_block_hash TEXT CHECK (
    confirmation_block_hash IS NULL OR confirmation_block_hash ~ '^0x[0-9a-fA-F]{64}$'
  ),
  submitted_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  reorg_detected_at TIMESTAMPTZ,
  manual_recovery_count INTEGER NOT NULL DEFAULT 0 CHECK (manual_recovery_count >= 0),
  last_error_code TEXT CHECK (last_error_code IS NULL OR last_error_code IN (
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
  )),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_type, source_table, source_record_id, source_revision),
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  CHECK (
    status NOT IN ('submitted', 'confirmed')
    OR (transaction_hash IS NOT NULL AND chain_id IS NOT NULL AND contract_address IS NOT NULL)
  ),
  CHECK (
    status <> 'confirmed'
    OR (
      confirmed_at IS NOT NULL
      AND confirmation_block_number IS NOT NULL
      AND confirmation_block_hash IS NOT NULL
    )
  ),
  CHECK (
    (event_type = 'product_quality_evidence'
      AND source_table IN ('product_quality_assessments', 'order_quality_evidence_snapshots'))
    OR (event_type = 'order_created'
      AND source_table = 'orders')
    OR (event_type = 'supplier_allocation'
      AND source_table = 'order_supplier_allocations')
    OR (event_type IN ('consignment_verified', 'verification_rejected')
      AND source_table = 'consignment_verifications')
    OR (event_type = 'verification_resolution'
      AND source_table = 'consignment_resolution_events')
    OR (event_type = 'dispatch_confirmed'
      AND source_table = 'logistics_routes')
    OR (event_type = 'delivery_confirmed'
      AND source_table = 'orders')
  )
);

CREATE INDEX blockchain_traceability_outbox_pending_idx
  ON public.blockchain_traceability_outbox (
    (CASE status WHEN 'pending' THEN 0 WHEN 'submitted' THEN 1 ELSE 2 END),
    retry_after, created_at
  )
  WHERE status IN ('pending', 'submitted', 'confirmed');
CREATE INDEX blockchain_traceability_outbox_expired_lease_idx
  ON public.blockchain_traceability_outbox (lease_until)
  WHERE lease_until IS NOT NULL;
CREATE INDEX blockchain_traceability_outbox_order_idx
  ON public.blockchain_traceability_outbox (order_id, created_at DESC);
CREATE INDEX blockchain_traceability_outbox_product_idx
  ON public.blockchain_traceability_outbox (product_id, created_at DESC);
CREATE INDEX blockchain_traceability_outbox_farmer_idx
  ON public.blockchain_traceability_outbox (farmer_id, created_at DESC);

ALTER TABLE public.blockchain_traceability_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blockchain_traceability_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blockchain_traceability_entities, public.blockchain_traceability_outbox
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.blockchain_traceability_signer_leases (
  signer_address TEXT PRIMARY KEY CHECK (signer_address ~ '^0x[0-9a-fA-F]{40}$'),
  lease_id UUID NOT NULL,
  lease_until TIMESTAMPTZ NOT NULL
);
ALTER TABLE public.blockchain_traceability_signer_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blockchain_traceability_signer_leases
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.traceability_canonical_json(p_value JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_result TEXT;
BEGIN
  CASE jsonb_typeof(p_value)
    WHEN 'object' THEN
      SELECT '{' || COALESCE(string_agg(
        to_json(entry.key)::TEXT || ':' || public.traceability_canonical_json(entry.value),
        ',' ORDER BY entry.key COLLATE "C"
      ), '') || '}'
      INTO v_result
      FROM jsonb_each(p_value) AS entry(key, value);
      RETURN v_result;
    WHEN 'array' THEN
      SELECT '[' || COALESCE(string_agg(
        public.traceability_canonical_json(entry.value),
        ',' ORDER BY entry.ordinality
      ), '') || ']'
      INTO v_result
      FROM jsonb_array_elements(p_value) WITH ORDINALITY AS entry(value, ordinality);
      RETURN v_result;
    ELSE
      RETURN p_value::TEXT;
  END CASE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.traceability_iso_timestamp(p_value TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
STRICT
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT to_char(p_value AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$function$;

CREATE OR REPLACE FUNCTION public.traceability_opaque_ref(
  p_entity_type TEXT,
  p_source_record_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_ref UUID;
BEGIN
  INSERT INTO public.blockchain_traceability_entities (entity_type, source_record_id)
  VALUES (p_entity_type, p_source_record_id)
  ON CONFLICT (entity_type, source_record_id) DO NOTHING;

  SELECT entity.opaque_ref INTO v_ref
  FROM public.blockchain_traceability_entities AS entity
  WHERE entity.entity_type = p_entity_type
    AND entity.source_record_id = p_source_record_id;
  RETURN v_ref;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enqueue_traceability_event(
  p_event_type TEXT,
  p_source_table TEXT,
  p_source_record_id UUID,
  p_source_revision TEXT,
  p_product_id UUID,
  p_order_id UUID,
  p_order_item_id UUID,
  p_farmer_id UUID,
  p_buyer_id UUID,
  p_verification_id UUID,
  p_resolution_id UUID,
  p_route_id UUID,
  p_subject_ref UUID,
  p_related_event_id UUID,
  p_evidence JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $function$
DECLARE
  v_id UUID;
  v_payload JSONB;
BEGIN
  IF p_evidence IS NULL
     OR jsonb_typeof(p_evidence) <> 'object'
     OR (p_evidence->>'schema_version')::INTEGER IS DISTINCT FROM 1
     OR p_evidence ? 'salt'
     OR p_event_type NOT IN (
       'product_quality_evidence', 'order_created', 'supplier_allocation',
       'consignment_verified', 'verification_rejected', 'verification_resolution',
       'dispatch_confirmed', 'delivery_confirmed'
     )
     OR (p_event_type = 'product_quality_evidence'
       AND (p_source_table NOT IN (
         'product_quality_assessments', 'order_quality_evidence_snapshots'
       ) OR p_product_id IS NULL OR p_farmer_id IS NULL))
     OR (p_source_table = 'order_quality_evidence_snapshots'
       AND (p_order_id IS NULL OR p_order_item_id IS NULL OR p_buyer_id IS NULL))
     OR (p_event_type = 'order_created'
       AND (p_source_table <> 'orders' OR p_order_id IS NULL OR p_buyer_id IS NULL))
     OR (p_event_type = 'supplier_allocation'
       AND (p_source_table <> 'order_supplier_allocations'
         OR p_order_id IS NULL OR p_farmer_id IS NULL))
     OR (p_event_type IN ('consignment_verified', 'verification_rejected')
       AND (p_source_table <> 'consignment_verifications'
         OR p_order_id IS NULL OR p_order_item_id IS NULL
         OR p_farmer_id IS NULL OR p_verification_id IS NULL))
     OR (p_event_type = 'verification_resolution'
       AND (p_source_table <> 'consignment_resolution_events'
         OR p_order_id IS NULL OR p_order_item_id IS NULL
         OR p_farmer_id IS NULL OR p_resolution_id IS NULL))
     OR (p_event_type = 'dispatch_confirmed'
       AND (p_source_table <> 'logistics_routes' OR p_order_id IS NULL OR p_route_id IS NULL))
     OR (p_event_type = 'delivery_confirmed'
       AND (p_source_table <> 'orders' OR p_order_id IS NULL OR p_buyer_id IS NULL)) THEN
    RAISE EXCEPTION 'TRACEABILITY_EVIDENCE_INVALID';
  END IF;

  v_payload := p_evidence || jsonb_build_object('salt', gen_random_uuid()::TEXT);
  v_id := gen_random_uuid();
  INSERT INTO public.blockchain_traceability_outbox (
    id, event_type, source_table, source_record_id, source_revision,
    product_id, order_id, order_item_id, farmer_id, buyer_id,
    verification_id, resolution_id, route_id, subject_ref, related_event_id,
    evidence_schema_version, evidence_payload, evidence_hash
  )
  VALUES (
    v_id, p_event_type, p_source_table, p_source_record_id, p_source_revision,
    p_product_id, p_order_id, p_order_item_id, p_farmer_id, p_buyer_id,
    p_verification_id, p_resolution_id, p_route_id, p_subject_ref, p_related_event_id,
    1, v_payload,
    encode(digest(convert_to(public.traceability_canonical_json(v_payload), 'UTF8'), 'sha256'), 'hex')
  )
  ON CONFLICT (event_type, source_table, source_record_id, source_revision) DO NOTHING
  RETURNING id INTO v_id;

  IF FOUND THEN
    RETURN v_id;
  END IF;

  SELECT event.id, event.evidence_payload
  INTO v_id, v_payload
  FROM public.blockchain_traceability_outbox AS event
  WHERE event.event_type = p_event_type
    AND event.source_table = p_source_table
    AND event.source_record_id = p_source_record_id
    AND event.source_revision = p_source_revision
  FOR KEY SHARE;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'TRACEABILITY_IDEMPOTENCY_LOOKUP_FAILED';
  END IF;
  IF (v_payload - 'salt') IS DISTINCT FROM p_evidence THEN
    RAISE EXCEPTION 'TRACEABILITY_IDEMPOTENCY_CONFLICT';
  END IF;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.traceability_order_event_id(
  p_order_id UUID,
  p_event_type TEXT
)
RETURNS UUID
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  SELECT event.id
  FROM public.blockchain_traceability_outbox AS event
  WHERE event.source_table = 'orders'
    AND event.source_record_id = p_order_id
    AND event.event_type = p_event_type
  ORDER BY event.created_at
  LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.get_blockchain_traceability_event_descriptor(
  p_event_id UUID
)
RETURNS TABLE(id UUID, event_type TEXT, evidence_schema_version INTEGER)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT event.id, event.event_type, event.evidence_schema_version
  FROM public.blockchain_traceability_outbox AS event
  WHERE event.id = p_event_id;
$function$;

CREATE OR REPLACE FUNCTION public.traceability_capture_quality_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  PERFORM public.enqueue_traceability_event(
    'product_quality_evidence', 'product_quality_assessments',
    NEW.product_id, public.traceability_iso_timestamp(NEW.assessed_at),
    NEW.product_id, NULL, NULL, NEW.farmer_id, NULL, NULL, NULL, NULL,
    public.traceability_opaque_ref('product', NEW.product_id), NULL,
    jsonb_build_object(
      'schema_version', 1,
      'event_type', 'product_quality_evidence',
      'occurred_at', public.traceability_iso_timestamp(NEW.assessed_at),
      'detected_count', NEW.detected_count,
      'fresh_count', NEW.fresh_count,
      'defective_count', NEW.defective_count,
      'image_sha256', NEW.image_sha256,
      'assessment_snapshot_sha256',
        encode(extensions.digest(convert_to(public.traceability_canonical_json(jsonb_build_object(
          'image_sha256', NEW.image_sha256,
          'detected_count', NEW.detected_count,
          'fresh_count', NEW.fresh_count,
          'defective_count', NEW.defective_count,
          'visible_freshness_percentage', NEW.visible_freshness_percentage::TEXT,
          'detections', NEW.detections,
          'model_version', NEW.model_version,
          'assessed_at', public.traceability_iso_timestamp(NEW.assessed_at)
        )), 'UTF8'), 'sha256'), 'hex'),
      'visible_freshness_percentage',
        CASE WHEN NEW.visible_freshness_percentage IS NULL
          THEN NULL ELSE trim_scale(NEW.visible_freshness_percentage)::TEXT END,
      'model_version', NEW.model_version
    )
  );
  RETURN NEW;
END;
$function$;

CREATE TRIGGER blockchain_traceability_quality_event
AFTER INSERT OR UPDATE ON public.product_quality_assessments
FOR EACH ROW EXECUTE FUNCTION public.traceability_capture_quality_event();

CREATE OR REPLACE FUNCTION public.traceability_capture_order_quality_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_farmer_id UUID;
  v_buyer_id UUID;
  v_order_event UUID;
  v_assessment JSONB := NEW.original_quality_assessment;
BEGIN
  IF NEW.evidence_status <> 'available' OR v_assessment IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT item.farmer_id, order_row.buyer_id
    INTO v_farmer_id, v_buyer_id
  FROM public.order_items AS item
  JOIN public.orders AS order_row ON order_row.id = item.order_id
  WHERE item.id = NEW.order_item_id AND item.order_id = NEW.order_id;
  IF v_farmer_id IS NULL OR v_buyer_id IS NULL THEN
    RAISE EXCEPTION 'TRACEABILITY_ORDER_SNAPSHOT_INVALID';
  END IF;
  v_order_event := public.traceability_order_event_id(NEW.order_id, 'order_created');

  PERFORM public.enqueue_traceability_event(
    'product_quality_evidence', 'order_quality_evidence_snapshots',
    NEW.order_item_id, 'order_time',
    NEW.product_id, NEW.order_id, NEW.order_item_id, v_farmer_id, v_buyer_id,
    NULL, NULL, NULL,
    public.traceability_opaque_ref('product', NEW.product_id), v_order_event,
    jsonb_build_object(
      'schema_version', 1,
      'event_type', 'product_quality_evidence',
      'occurred_at', public.traceability_iso_timestamp(NEW.captured_at),
      'evidence_origin', 'order_time_snapshot',
      'detected_count', (v_assessment->>'detected_count')::INTEGER,
      'fresh_count', (v_assessment->>'fresh_count')::INTEGER,
      'defective_count', (v_assessment->>'defective_count')::INTEGER,
      'image_sha256', v_assessment->>'image_sha256',
      'assessment_snapshot_sha256',
        encode(extensions.digest(convert_to(public.traceability_canonical_json(v_assessment), 'UTF8'), 'sha256'), 'hex'),
      'visible_freshness_percentage',
        CASE WHEN NULLIF(v_assessment->>'visible_freshness_percentage', '') IS NULL
          THEN NULL
          ELSE trim_scale((v_assessment->>'visible_freshness_percentage')::NUMERIC)::TEXT
        END,
      'model_version', v_assessment->>'model_version'
    )
  );
  RETURN NEW;
END;
$function$;

CREATE TRIGGER blockchain_traceability_order_quality_snapshot
AFTER INSERT ON public.order_quality_evidence_snapshots
FOR EACH ROW EXECUTE FUNCTION public.traceability_capture_order_quality_snapshot();

CREATE OR REPLACE FUNCTION public.traceability_capture_order_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_item_count INTEGER;
  v_supplier_count INTEGER;
  v_parent_event UUID;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.enqueue_traceability_event(
      'order_created', 'orders', NEW.id, 'created',
      NULL, NEW.id, NULL, NULL, NEW.buyer_id, NULL, NULL, NULL,
      public.traceability_opaque_ref('order', NEW.id), NULL,
      jsonb_build_object(
        'schema_version', 1,
        'event_type', 'order_created',
        'occurred_at', public.traceability_iso_timestamp(NEW.created_at),
        'status', 'pending'
      )
    );
    RETURN NEW;
  END IF;

  IF NEW.status = 'delivered' AND OLD.status IS DISTINCT FROM 'delivered' THEN
    SELECT COUNT(*), COUNT(DISTINCT item.farmer_id)
      INTO v_item_count, v_supplier_count
    FROM public.order_items AS item WHERE item.order_id = NEW.id;
    v_parent_event := public.traceability_order_event_id(NEW.id, 'order_created');
    PERFORM public.enqueue_traceability_event(
      'delivery_confirmed', 'orders', NEW.id, 'delivered',
      NULL, NEW.id, NULL, NULL, NEW.buyer_id, NULL, NULL, NULL,
      public.traceability_opaque_ref('order', NEW.id), v_parent_event,
      jsonb_build_object(
        'schema_version', 1,
        'event_type', 'delivery_confirmed',
        'occurred_at', public.traceability_iso_timestamp(NOW()),
        'item_count', v_item_count,
        'supplier_count', v_supplier_count,
        'status', 'delivered'
      )
    );
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER blockchain_traceability_order_event
AFTER INSERT OR UPDATE OF status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.traceability_capture_order_event();

CREATE OR REPLACE FUNCTION public.traceability_capture_allocation_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_parent_event UUID;
  v_line_count INTEGER;
  v_line_items JSONB;
BEGIN
  SELECT COUNT(*),
         COALESCE(jsonb_agg(
           jsonb_build_object(
             'product_ref', public.traceability_opaque_ref('product', item.product_id),
             'quantity', trim_scale(item.quantity)::TEXT,
             'unit', item.unit,
             'quality_snapshot_sha256',
               CASE WHEN snapshot.original_quality_assessment IS NULL THEN NULL
                 ELSE encode(extensions.digest(convert_to(
                   public.traceability_canonical_json(snapshot.original_quality_assessment),
                   'UTF8'
                 ), 'sha256'), 'hex')
               END
           ) ORDER BY item.id
         ), '[]'::JSONB)
    INTO v_line_count, v_line_items
  FROM public.order_items AS item
  LEFT JOIN public.order_quality_evidence_snapshots AS snapshot
    ON snapshot.order_item_id = item.id
  WHERE item.order_id = NEW.order_id AND item.farmer_id = NEW.farmer_id;
  v_parent_event := public.traceability_order_event_id(NEW.order_id, 'order_created');
  PERFORM public.enqueue_traceability_event(
    'supplier_allocation', 'order_supplier_allocations',
    NEW.order_id, NEW.farmer_id::TEXT,
    NULL, NEW.order_id, NULL, NEW.farmer_id, NULL, NULL, NULL, NULL,
    public.traceability_opaque_ref('farmer', NEW.farmer_id), v_parent_event,
    jsonb_build_object(
      'schema_version', 1,
      'event_type', 'supplier_allocation',
      'occurred_at', public.traceability_iso_timestamp(NEW.updated_at),
      'allocation_status', NEW.status,
      'line_count', v_line_count,
      'line_items', v_line_items
    )
  );
  RETURN NEW;
END;
$function$;

CREATE CONSTRAINT TRIGGER blockchain_traceability_allocation_event
AFTER INSERT ON public.order_supplier_allocations
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.traceability_capture_allocation_event();

CREATE OR REPLACE FUNCTION public.traceability_capture_verification_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_parent_event UUID;
  v_order_event UUID;
  v_event_type TEXT;
BEGIN
  SELECT event.id INTO v_parent_event
  FROM public.blockchain_traceability_outbox AS event
  WHERE event.event_type = 'supplier_allocation'
    AND event.order_id = NEW.order_id AND event.farmer_id = NEW.farmer_id
  ORDER BY event.created_at LIMIT 1;
  v_order_event := public.traceability_order_event_id(NEW.order_id, 'order_created');
  v_event_type := CASE WHEN NEW.decision = 'rejected'
    THEN 'verification_rejected' ELSE 'consignment_verified' END;

  PERFORM public.enqueue_traceability_event(
    v_event_type, 'consignment_verifications', NEW.id, 'recorded',
    NULL, NEW.order_id, NEW.order_item_id, NEW.farmer_id, NULL,
    NEW.id, NULL, NULL,
    public.traceability_opaque_ref('farmer', NEW.farmer_id),
    COALESCE(v_parent_event, v_order_event),
    jsonb_build_object(
      'schema_version', 1,
      'event_type', v_event_type,
      'occurred_at', public.traceability_iso_timestamp(NEW.verified_at),
      'decision', NEW.decision,
      'evidence_sha256', NEW.evidence_sha256
    )
  );
  RETURN NEW;
END;
$function$;

CREATE TRIGGER blockchain_traceability_verification_event
AFTER INSERT ON public.consignment_verifications
FOR EACH ROW EXECUTE FUNCTION public.traceability_capture_verification_event();

CREATE OR REPLACE FUNCTION public.traceability_capture_resolution_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_farmer_id UUID;
  v_parent_event UUID;
  v_event_type CONSTANT TEXT := 'verification_resolution';
BEGIN
  SELECT item.farmer_id INTO v_farmer_id
  FROM public.order_items AS item
  WHERE item.id = NEW.order_item_id AND item.order_id = NEW.order_id;
  IF v_farmer_id IS NULL THEN
    RAISE EXCEPTION 'TRACEABILITY_ALLOCATION_NOT_FOUND';
  END IF;

  SELECT event.id INTO v_parent_event
  FROM public.blockchain_traceability_outbox AS event
  WHERE event.verification_id = (
    SELECT verification.id
    FROM public.consignment_verifications AS verification
    WHERE verification.order_item_id = NEW.order_item_id
      AND verification.decision = 'rejected'
    ORDER BY verification.verified_at DESC, verification.id DESC
    LIMIT 1
  )
  ORDER BY event.created_at DESC LIMIT 1;
  IF v_parent_event IS NULL THEN
    SELECT event.id INTO v_parent_event
    FROM public.blockchain_traceability_outbox AS event
    WHERE event.event_type = 'supplier_allocation'
      AND event.order_id = NEW.order_id AND event.farmer_id = v_farmer_id
    ORDER BY event.created_at LIMIT 1;
  END IF;

  PERFORM public.enqueue_traceability_event(
    v_event_type, 'consignment_resolution_events', NEW.id, NEW.resolution,
    NULL, NEW.order_id, NEW.order_item_id, v_farmer_id, NULL, NULL, NEW.id, NULL,
    public.traceability_opaque_ref('farmer', v_farmer_id), v_parent_event,
    jsonb_build_object(
      'schema_version', 1,
      'event_type', v_event_type,
      'occurred_at', public.traceability_iso_timestamp(NEW.created_at),
      'resolution', NEW.resolution
    )
  );
  RETURN NEW;
END;
$function$;

CREATE TRIGGER blockchain_traceability_resolution_event
AFTER INSERT ON public.consignment_resolution_events
FOR EACH ROW EXECUTE FUNCTION public.traceability_capture_resolution_event();

CREATE OR REPLACE FUNCTION public.traceability_capture_dispatch_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_buyer_id UUID;
  v_item_count INTEGER;
  v_supplier_count INTEGER;
  v_parent_event UUID;
  v_route_snapshot_hash TEXT;
  v_allocation_snapshot_hash TEXT;
  v_verification_snapshot_hash TEXT;
BEGIN
  IF NEW.dispatch_snapshot IS NOT TRUE
    OR (TG_OP = 'UPDATE' AND OLD.dispatch_snapshot IS TRUE) THEN
    RETURN NEW;
  END IF;
  SELECT order_row.buyer_id INTO v_buyer_id
  FROM public.orders AS order_row WHERE order_row.id = NEW.order_id;
  SELECT COUNT(*), COUNT(DISTINCT item.farmer_id)
    INTO v_item_count, v_supplier_count
  FROM public.order_items AS item WHERE item.order_id = NEW.order_id;
  v_parent_event := public.traceability_order_event_id(NEW.order_id, 'order_created');
  v_route_snapshot_hash := encode(extensions.digest(convert_to(
    public.traceability_canonical_json(NEW.route_data), 'UTF8'
  ), 'sha256'), 'hex');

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
    INTO v_allocation_snapshot_hash
  FROM public.order_items AS item
  LEFT JOIN public.order_quality_evidence_snapshots AS snapshot
    ON snapshot.order_item_id = item.id
  WHERE item.order_id = NEW.order_id;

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
        WHERE verification.order_id = NEW.order_id
      ), '[]'::JSONB),
      'resolutions', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'resolution_id', resolution.id,
          'order_item_id', resolution.order_item_id,
          'resolution', resolution.resolution,
          'created_at', public.traceability_iso_timestamp(resolution.created_at)
        ) ORDER BY resolution.created_at, resolution.id)
        FROM public.consignment_resolution_events AS resolution
        WHERE resolution.order_id = NEW.order_id
      ), '[]'::JSONB)
    )
  ), 'UTF8'), 'sha256'), 'hex')
    INTO v_verification_snapshot_hash;

  PERFORM public.enqueue_traceability_event(
    'dispatch_confirmed', 'logistics_routes', NEW.id, 'dispatch_confirmed',
    NULL, NEW.order_id, NULL, NULL, v_buyer_id, NULL, NULL, NEW.id,
    public.traceability_opaque_ref('order', NEW.order_id), v_parent_event,
    jsonb_build_object(
      'schema_version', 1,
      'event_type', 'dispatch_confirmed',
      'occurred_at', public.traceability_iso_timestamp(NEW.dispatch_confirmed_at),
      'item_count', v_item_count,
      'supplier_count', v_supplier_count,
      'route_snapshot_sha256', v_route_snapshot_hash,
      'allocation_snapshot_sha256', v_allocation_snapshot_hash,
      'verification_snapshot_sha256', v_verification_snapshot_hash,
      'status', 'shipped'
    )
  );
  RETURN NEW;
END;
$function$;

CREATE TRIGGER blockchain_traceability_dispatch_event
AFTER INSERT OR UPDATE OF dispatch_snapshot ON public.logistics_routes
FOR EACH ROW EXECUTE FUNCTION public.traceability_capture_dispatch_event();

CREATE OR REPLACE FUNCTION public.blockchain_traceability_immutable_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF ROW(
    NEW.id, NEW.event_type, NEW.source_table, NEW.source_record_id, NEW.source_revision,
    NEW.subject_ref,
    NEW.related_event_id, NEW.evidence_schema_version, NEW.evidence_payload, NEW.evidence_hash,
    NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.id, OLD.event_type, OLD.source_table, OLD.source_record_id, OLD.source_revision,
    OLD.subject_ref,
    OLD.related_event_id, OLD.evidence_schema_version, OLD.evidence_payload, OLD.evidence_hash,
    OLD.created_at
  ) THEN
    RAISE EXCEPTION 'TRACEABILITY_EVIDENCE_IMMUTABLE';
  END IF;
  IF (OLD.product_id IS DISTINCT FROM NEW.product_id AND NEW.product_id IS NOT NULL)
    OR (OLD.order_id IS DISTINCT FROM NEW.order_id AND NEW.order_id IS NOT NULL)
    OR (OLD.order_item_id IS DISTINCT FROM NEW.order_item_id AND NEW.order_item_id IS NOT NULL)
    OR (OLD.farmer_id IS DISTINCT FROM NEW.farmer_id AND NEW.farmer_id IS NOT NULL)
    OR (OLD.buyer_id IS DISTINCT FROM NEW.buyer_id AND NEW.buyer_id IS NOT NULL)
    OR (OLD.verification_id IS DISTINCT FROM NEW.verification_id AND NEW.verification_id IS NOT NULL)
    OR (OLD.resolution_id IS DISTINCT FROM NEW.resolution_id AND NEW.resolution_id IS NOT NULL)
    OR (OLD.route_id IS DISTINCT FROM NEW.route_id AND NEW.route_id IS NOT NULL) THEN
    RAISE EXCEPTION 'TRACEABILITY_SOURCE_REFERENCE_IMMUTABLE';
  END IF;
  IF OLD.chain_id IS NOT NULL AND NEW.chain_id IS DISTINCT FROM OLD.chain_id
     OR OLD.contract_address IS NOT NULL
       AND NEW.contract_address IS DISTINCT FROM OLD.contract_address THEN
    RAISE EXCEPTION 'TRACEABILITY_CHAIN_IDENTITY_IMMUTABLE';
  END IF;
  IF OLD.status IN ('failed', 'integrity_conflict')
     AND ROW(
       NEW.status, NEW.submission_attempts, NEW.receipt_poll_attempts,
       NEW.reconciliation_attempts,
       NEW.retry_after, NEW.lease_id, NEW.lease_until, NEW.transaction_hash,
       NEW.confirmation_block_number, NEW.confirmation_block_hash, NEW.confirmed_at,
       NEW.last_error_code, NEW.manual_recovery_count
     ) IS DISTINCT FROM ROW(
       OLD.status, OLD.submission_attempts, OLD.receipt_poll_attempts,
       OLD.reconciliation_attempts,
       OLD.retry_after, OLD.lease_id, OLD.lease_until, OLD.transaction_hash,
       OLD.confirmation_block_number, OLD.confirmation_block_hash, OLD.confirmed_at,
       OLD.last_error_code, OLD.manual_recovery_count
     )
     AND current_setting('app.traceability_recovery_event', TRUE) IS DISTINCT FROM OLD.id::TEXT THEN
    RAISE EXCEPTION 'TRACEABILITY_TERMINAL_STATE_IMMUTABLE';
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$function$;

CREATE TRIGGER blockchain_traceability_outbox_immutable
BEFORE UPDATE ON public.blockchain_traceability_outbox
FOR EACH ROW EXECUTE FUNCTION public.blockchain_traceability_immutable_fields();

CREATE OR REPLACE FUNCTION public.blockchain_traceability_outbox_no_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'TRACEABILITY_OUTBOX_IMMUTABLE';
END;
$function$;

CREATE TRIGGER blockchain_traceability_outbox_no_delete
BEFORE DELETE ON public.blockchain_traceability_outbox
FOR EACH ROW EXECUTE FUNCTION public.blockchain_traceability_outbox_no_delete();

CREATE OR REPLACE FUNCTION public.claim_blockchain_traceability_events(
  p_limit INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS SETOF public.blockchain_traceability_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF p_limit IS NULL OR p_lease_seconds IS NULL
     OR p_limit < 1 OR p_limit > 50
     OR p_lease_seconds < 15 OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'TRACEABILITY_CLAIM_ARGUMENTS_INVALID';
  END IF;
  RETURN QUERY
  WITH candidates AS (
    SELECT event.id
    FROM public.blockchain_traceability_outbox AS event
    WHERE event.status IN ('pending', 'submitted', 'confirmed')
      AND event.retry_after <= NOW()
      AND (event.lease_until IS NULL OR event.lease_until <= NOW())
      AND (
        event.related_event_id IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.blockchain_traceability_outbox AS parent
          WHERE parent.id = event.related_event_id AND parent.status = 'confirmed'
        )
      )
    ORDER BY CASE event.status
        WHEN 'pending' THEN 0
        WHEN 'submitted' THEN 1
        ELSE 2
      END,
      event.retry_after, event.created_at, event.id
    FOR UPDATE SKIP LOCKED
    LIMIT p_limit
  )
  UPDATE public.blockchain_traceability_outbox AS event
  SET submission_attempts = event.submission_attempts
        + CASE WHEN event.status = 'pending' THEN 1 ELSE 0 END,
      receipt_poll_attempts = event.receipt_poll_attempts
        + CASE WHEN event.status = 'submitted' THEN 1 ELSE 0 END,
      reconciliation_attempts = event.reconciliation_attempts
        + CASE WHEN event.status = 'confirmed' THEN 1 ELSE 0 END,
      lease_id = gen_random_uuid(),
      lease_until = NOW() + make_interval(secs => p_lease_seconds)
  FROM candidates
  WHERE event.id = candidates.id
  RETURNING event.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.acquire_blockchain_traceability_signer_lease(
  p_signer_address TEXT,
  p_lease_seconds INTEGER DEFAULT 300
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_lease_id UUID := gen_random_uuid();
  v_acquired UUID;
BEGIN
  IF p_signer_address IS NULL
     OR p_signer_address !~ '^0x[0-9a-fA-F]{40}$'
     OR p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'TRACEABILITY_SIGNER_LEASE_ARGUMENTS_INVALID';
  END IF;
  INSERT INTO public.blockchain_traceability_signer_leases (signer_address, lease_id, lease_until)
  VALUES (lower(p_signer_address), v_lease_id, NOW() + make_interval(secs => p_lease_seconds))
  ON CONFLICT (signer_address) DO UPDATE
    SET lease_id = EXCLUDED.lease_id, lease_until = EXCLUDED.lease_until
    WHERE public.blockchain_traceability_signer_leases.lease_until <= NOW()
  RETURNING lease_id INTO v_acquired;
  RETURN v_acquired;
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_blockchain_traceability_signer_lease(
  p_signer_address TEXT,
  p_lease_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  DELETE FROM public.blockchain_traceability_signer_leases
  WHERE lower(signer_address) = lower(p_signer_address) AND lease_id = p_lease_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_blockchain_traceability_submitted(
  p_event_id UUID,
  p_lease_id UUID,
  p_transaction_hash TEXT,
  p_chain_id NUMERIC,
  p_contract_address TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.blockchain_traceability_outbox
  SET status = 'submitted',
      transaction_hash = p_transaction_hash,
      chain_id = p_chain_id,
      contract_address = p_contract_address,
      submitted_at = COALESCE(submitted_at, NOW()),
      retry_after = NOW() + make_interval(secs =>
        LEAST(3600, (5 * power(2, LEAST(receipt_poll_attempts, 9)))::INTEGER)),
      lease_id = NULL,
      lease_until = NULL,
      last_error_code = NULL
  WHERE id = p_event_id
    AND status IN ('pending', 'submitted')
    AND lease_id = p_lease_id
    AND lease_until > NOW()
    AND (chain_id IS NULL OR chain_id = p_chain_id)
    AND (contract_address IS NULL OR lower(contract_address) = lower(p_contract_address))
    AND p_transaction_hash ~ '^0x[0-9a-fA-F]{64}$'
    AND p_chain_id > 0
    AND p_contract_address ~ '^0x[0-9a-fA-F]{40}$';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_blockchain_traceability_event(
  p_event_id UUID,
  p_lease_id UUID,
  p_transaction_hash TEXT,
  p_chain_id NUMERIC,
  p_contract_address TEXT,
  p_block_number BIGINT,
  p_block_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.blockchain_traceability_outbox
  SET status = 'confirmed',
      transaction_hash = p_transaction_hash,
      chain_id = p_chain_id,
      contract_address = p_contract_address,
      confirmation_block_number = p_block_number,
      confirmation_block_hash = p_block_hash,
      reorg_detected_at = CASE
        WHEN status = 'confirmed'
          AND (
            transaction_hash IS DISTINCT FROM p_transaction_hash
            OR (confirmation_block_hash IS NOT NULL
              AND confirmation_block_hash IS DISTINCT FROM p_block_hash)
          ) THEN COALESCE(reorg_detected_at, NOW())
        ELSE reorg_detected_at
      END,
      confirmed_at = NOW(),
      retry_after = NOW() + INTERVAL '1 hour',
      lease_id = NULL,
      lease_until = NULL,
      last_error_code = NULL
  WHERE id = p_event_id
    AND status IN ('submitted', 'confirmed')
    AND lease_id = p_lease_id
    AND lease_until > NOW()
    AND (transaction_hash = p_transaction_hash OR status = 'confirmed')
    AND chain_id = p_chain_id
    AND lower(contract_address) = lower(p_contract_address)
    AND p_block_number >= 0
    AND p_block_hash ~ '^0x[0-9a-fA-F]{64}$';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fail_blockchain_traceability_event(
  p_event_id UUID,
  p_lease_id UUID,
  p_error_code TEXT,
  p_retryable BOOLEAN
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_status TEXT;
BEGIN
  IF p_error_code IS NULL OR p_error_code NOT IN (
    'CONFIG_INVALID', 'RPC_UNAVAILABLE', 'SIGNER_LOCK_BUSY', 'TX_SUBMISSION_UNKNOWN',
    'TX_REVERTED', 'RECEIPT_MISMATCH', 'EVIDENCE_HASH_MISMATCH',
    'INTEGRITY_CONFLICT', 'WORKER_INTERNAL', 'PARENT_EVENT_PENDING',
    'CONFIRMATION_PENDING'
  ) OR p_retryable IS NULL THEN
    RAISE EXCEPTION 'TRACEABILITY_ERROR_CODE_INVALID';
  END IF;
  UPDATE public.blockchain_traceability_outbox AS event
  SET status = CASE
        WHEN p_error_code IN (
          'INTEGRITY_CONFLICT', 'EVIDENCE_HASH_MISMATCH', 'RECEIPT_MISMATCH'
        ) THEN 'integrity_conflict'
        WHEN event.status = 'confirmed' THEN 'confirmed'
    WHEN event.status = 'submitted' AND p_retryable IS TRUE THEN 'submitted'
        WHEN p_retryable IS TRUE AND event.submission_attempts < 8 THEN
          CASE WHEN event.transaction_hash IS NULL THEN 'pending' ELSE 'submitted' END
        ELSE 'failed'
      END,
      last_error_code = p_error_code,
      retry_after = NOW() + make_interval(secs =>
        LEAST(3600, (5 * power(2, LEAST(
          CASE WHEN event.status = 'confirmed'
        THEN event.reconciliation_attempts
        WHEN event.status = 'submitted' THEN event.receipt_poll_attempts
        ELSE event.submission_attempts END,
          9
        )))::INTEGER)),
      lease_id = NULL,
      lease_until = NULL
  WHERE event.id = p_event_id
    AND event.status IN ('pending', 'submitted', 'confirmed')
    AND event.lease_id = p_lease_id
    AND event.lease_until > NOW()
  RETURNING event.status INTO v_status;
  RETURN v_status;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_blockchain_traceability_reorged(
  p_event_id UUID,
  p_lease_id UUID,
  p_confirmation_block_number BIGINT,
  p_observed_block_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_confirmation_block_number IS NULL
     OR (p_observed_block_hash IS NOT NULL
       AND p_observed_block_hash !~ '^0x[0-9a-fA-F]{64}$') THEN
    RAISE EXCEPTION 'TRACEABILITY_REORG_OBSERVATION_INVALID';
  END IF;
  UPDATE public.blockchain_traceability_outbox
  SET status = 'pending',
      transaction_hash = NULL,
      confirmation_block_number = NULL,
      confirmation_block_hash = NULL,
      confirmed_at = NULL,
      reorg_detected_at = COALESCE(reorg_detected_at, NOW()),
      retry_after = NOW(),
      lease_id = NULL,
      lease_until = NULL,
      last_error_code = NULL
  WHERE id = p_event_id
    AND status = 'confirmed'
    AND lease_id = p_lease_id
    AND lease_until > NOW()
    AND confirmation_block_number = p_confirmation_block_number
    AND confirmation_block_hash IS DISTINCT FROM p_observed_block_hash;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.recover_failed_blockchain_traceability_event(
  p_event_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM set_config('app.traceability_recovery_event', p_event_id::TEXT, TRUE);
  UPDATE public.blockchain_traceability_outbox
  SET status = 'pending',
      submission_attempts = 0,
      receipt_poll_attempts = 0,
      transaction_hash = CASE
        WHEN last_error_code = 'TX_REVERTED' THEN NULL
        ELSE transaction_hash
      END,
      confirmation_block_number = CASE
        WHEN last_error_code = 'TX_REVERTED' THEN NULL
        ELSE confirmation_block_number
      END,
      confirmation_block_hash = CASE
        WHEN last_error_code = 'TX_REVERTED' THEN NULL
        ELSE confirmation_block_hash
      END,
      confirmed_at = CASE
        WHEN last_error_code = 'TX_REVERTED' THEN NULL
        ELSE confirmed_at
      END,
      retry_after = NOW(),
      lease_id = NULL,
      lease_until = NULL,
      last_error_code = NULL,
      manual_recovery_count = manual_recovery_count + 1
  WHERE id = p_event_id
    AND status = 'failed'
    AND last_error_code IN ('TX_REVERTED');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_authorized_traceability_events(
  p_order_id UUID DEFAULT NULL,
  p_product_id UUID DEFAULT NULL,
  p_limit INTEGER DEFAULT 100,
  p_before_created_at TIMESTAMPTZ DEFAULT NULL,
  p_before_id UUID DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  event_type TEXT,
  evidence_schema_version INTEGER,
  evidence_hash TEXT,
  status TEXT,
  created_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  chain_id NUMERIC,
  contract_address TEXT,
  transaction_hash TEXT,
  confirmation_block_number BIGINT,
  confirmation_block_hash TEXT,
  last_error_code TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  IF (p_order_id IS NULL) = (p_product_id IS NULL) THEN
    RAISE EXCEPTION 'TRACEABILITY_QUERY_INVALID';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 201
     OR (p_before_created_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'TRACEABILITY_QUERY_INVALID';
  END IF;
  SELECT app_user.role INTO v_role
  FROM public.users AS app_user WHERE app_user.id = v_user_id;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_order_id IS NOT NULL AND NOT (
    v_role = 'admin'
    OR EXISTS (
      SELECT 1 FROM public.orders AS order_row
      JOIN public.buyers AS buyer ON buyer.id = order_row.buyer_id
      WHERE v_role = 'buyer'
        AND order_row.id = p_order_id AND buyer.user_id = v_user_id
    )
    OR EXISTS (
      SELECT 1 FROM public.order_items AS item
      JOIN public.farmers AS farmer ON farmer.id = item.farmer_id
      WHERE v_role = 'farmer'
        AND item.order_id = p_order_id AND farmer.user_id = v_user_id
    )
  ) THEN
    RAISE EXCEPTION 'TRACEABILITY_ACCESS_FORBIDDEN';
  END IF;
  IF p_product_id IS NOT NULL AND NOT (
    v_role = 'admin'
    OR EXISTS (
      SELECT 1 FROM public.products AS product
      JOIN public.farmers AS farmer ON farmer.id = product.farmer_id
      WHERE v_role = 'farmer'
        AND product.id = p_product_id AND farmer.user_id = v_user_id
    )
  ) THEN
    RAISE EXCEPTION 'TRACEABILITY_ACCESS_FORBIDDEN';
  END IF;

  RETURN QUERY
  SELECT event.id, event.event_type, event.evidence_schema_version,
         event.evidence_hash, event.status, event.created_at, event.submitted_at,
         event.confirmed_at, event.chain_id, event.contract_address,
         event.transaction_hash, event.confirmation_block_number,
         event.confirmation_block_hash, event.last_error_code
  FROM public.blockchain_traceability_outbox AS event
  WHERE (
      (p_order_id IS NOT NULL AND event.order_id = p_order_id)
      OR (p_product_id IS NOT NULL AND event.product_id = p_product_id)
    )
    AND (
      v_role = 'admin'
      OR EXISTS (
        SELECT 1
        FROM public.orders AS order_row
        JOIN public.buyers AS buyer ON buyer.id = order_row.buyer_id
        WHERE v_role = 'buyer'
          AND order_row.id = event.order_id AND buyer.user_id = v_user_id
      )
      OR EXISTS (
        SELECT 1
        FROM public.order_items AS item
        JOIN public.farmers AS farmer ON farmer.id = item.farmer_id
        WHERE v_role = 'farmer'
          AND item.order_id = event.order_id
          AND farmer.user_id = v_user_id
          AND (
            event.farmer_id = farmer.id
            OR event.product_id = item.product_id
            OR event.event_type IN ('order_created', 'dispatch_confirmed', 'delivery_confirmed')
          )
      )
      OR (
        p_product_id IS NOT NULL
        AND event.product_id = p_product_id
        AND EXISTS (
          SELECT 1
          FROM public.products AS product
          JOIN public.farmers AS farmer ON farmer.id = product.farmer_id
          WHERE v_role = 'farmer'
            AND product.id = p_product_id AND farmer.user_id = v_user_id
        )
      )
    )
    AND (
      p_before_created_at IS NULL
      OR (event.created_at, event.id) > (p_before_created_at, p_before_id)
    )
  ORDER BY event.created_at, event.id
  LIMIT p_limit;
END;
$function$;

ALTER FUNCTION public.traceability_canonical_json(JSONB) OWNER TO postgres;
ALTER FUNCTION public.traceability_iso_timestamp(TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.traceability_opaque_ref(TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION public.enqueue_traceability_event(TEXT, TEXT, UUID, TEXT, UUID, UUID, UUID, UUID, UUID, UUID, UUID, UUID, UUID, UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION public.traceability_order_event_id(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.get_blockchain_traceability_event_descriptor(UUID) OWNER TO postgres;
ALTER FUNCTION public.traceability_capture_quality_event() OWNER TO postgres;
ALTER FUNCTION public.traceability_capture_order_quality_snapshot() OWNER TO postgres;
ALTER FUNCTION public.traceability_capture_order_event() OWNER TO postgres;
ALTER FUNCTION public.traceability_capture_allocation_event() OWNER TO postgres;
ALTER FUNCTION public.traceability_capture_verification_event() OWNER TO postgres;
ALTER FUNCTION public.traceability_capture_resolution_event() OWNER TO postgres;
ALTER FUNCTION public.traceability_capture_dispatch_event() OWNER TO postgres;
ALTER FUNCTION public.blockchain_traceability_immutable_fields() OWNER TO postgres;
ALTER FUNCTION public.blockchain_traceability_outbox_no_delete() OWNER TO postgres;
ALTER FUNCTION public.claim_blockchain_traceability_events(INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.acquire_blockchain_traceability_signer_lease(TEXT, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.release_blockchain_traceability_signer_lease(TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION public.mark_blockchain_traceability_submitted(UUID, UUID, TEXT, NUMERIC, TEXT) OWNER TO postgres;
ALTER FUNCTION public.confirm_blockchain_traceability_event(UUID, UUID, TEXT, NUMERIC, TEXT, BIGINT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.fail_blockchain_traceability_event(UUID, UUID, TEXT, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION public.mark_blockchain_traceability_reorged(UUID, UUID, BIGINT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.recover_failed_blockchain_traceability_event(UUID) OWNER TO postgres;
ALTER FUNCTION public.get_authorized_traceability_events(UUID, UUID, INTEGER, TIMESTAMPTZ, UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.traceability_canonical_json(JSONB),
  public.traceability_iso_timestamp(TIMESTAMPTZ),
  public.traceability_opaque_ref(TEXT, UUID),
  public.enqueue_traceability_event(TEXT, TEXT, UUID, TEXT, UUID, UUID, UUID, UUID, UUID, UUID, UUID, UUID, UUID, UUID, JSONB),
  public.traceability_order_event_id(UUID, TEXT),
  public.get_blockchain_traceability_event_descriptor(UUID),
  public.traceability_capture_quality_event(),
  public.traceability_capture_order_quality_snapshot(),
  public.traceability_capture_order_event(),
  public.traceability_capture_allocation_event(),
  public.traceability_capture_verification_event(),
  public.traceability_capture_resolution_event(),
  public.traceability_capture_dispatch_event(),
  public.blockchain_traceability_immutable_fields(),
  public.blockchain_traceability_outbox_no_delete(),
  public.claim_blockchain_traceability_events(INTEGER, INTEGER),
  public.acquire_blockchain_traceability_signer_lease(TEXT, INTEGER),
  public.release_blockchain_traceability_signer_lease(TEXT, UUID),
  public.mark_blockchain_traceability_submitted(UUID, UUID, TEXT, NUMERIC, TEXT),
  public.confirm_blockchain_traceability_event(UUID, UUID, TEXT, NUMERIC, TEXT, BIGINT, TEXT),
  public.fail_blockchain_traceability_event(UUID, UUID, TEXT, BOOLEAN),
  public.mark_blockchain_traceability_reorged(UUID, UUID, BIGINT, TEXT),
  public.recover_failed_blockchain_traceability_event(UUID),
  public.get_authorized_traceability_events(UUID, UUID, INTEGER, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.claim_blockchain_traceability_events(INTEGER, INTEGER),
  public.get_blockchain_traceability_event_descriptor(UUID),
  public.acquire_blockchain_traceability_signer_lease(TEXT, INTEGER),
  public.release_blockchain_traceability_signer_lease(TEXT, UUID),
  public.mark_blockchain_traceability_submitted(UUID, UUID, TEXT, NUMERIC, TEXT),
  public.confirm_blockchain_traceability_event(UUID, UUID, TEXT, NUMERIC, TEXT, BIGINT, TEXT),
  public.fail_blockchain_traceability_event(UUID, UUID, TEXT, BOOLEAN),
  public.mark_blockchain_traceability_reorged(UUID, UUID, BIGINT, TEXT),
  public.recover_failed_blockchain_traceability_event(UUID)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.get_authorized_traceability_events(
  UUID, UUID, INTEGER, TIMESTAMPTZ, UUID
)
  TO authenticated;

COMMIT;
