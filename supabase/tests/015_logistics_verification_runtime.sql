-- Disposable/local PostgreSQL or Supabase verification for migrations 014 and 015.
-- This file is not safe for hosted or production execution.

\set ON_ERROR_STOP on

DO $$
BEGIN
  IF current_setting('server_version', true) IS NULL THEN
    RAISE EXCEPTION 'POSTGRESQL_RUNTIME_REQUIRED';
  END IF;
END $$;

BEGIN;

CREATE TEMP TABLE logistics_runtime_assertions (
  name TEXT PRIMARY KEY,
  passed BOOLEAN NOT NULL
);

INSERT INTO logistics_runtime_assertions VALUES
  ('verification-stop-type', EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'route_stops_type_check'
      AND pg_get_constraintdef(oid) LIKE '%verification%'
  ));

INSERT INTO logistics_runtime_assertions VALUES
  ('verification-proximity-column', EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'verification_points'
      AND column_name = 'max_device_distance_km'
  ));

INSERT INTO logistics_runtime_assertions VALUES
  ('order-evidence-snapshot-table', EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'order_quality_evidence_snapshots'
  ));

INSERT INTO logistics_runtime_assertions VALUES
  ('dispatch-snapshot-trigger', EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'orders_require_verified_consignments'
      AND NOT tgisinternal
  ));

INSERT INTO logistics_runtime_assertions VALUES
  ('immutable-route-stop-trigger', EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'dispatch_route_stops_are_immutable'
      AND NOT tgisinternal
  ));

INSERT INTO logistics_runtime_assertions VALUES
  ('consignment-immutability-trigger', EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'consignment_verifications_are_immutable'
      AND NOT tgisinternal
  ));

DO $$
DECLARE
  v_failed TEXT;
BEGIN
  SELECT name INTO v_failed
  FROM logistics_runtime_assertions
  WHERE passed IS FALSE
  LIMIT 1;
  IF v_failed IS NOT NULL THEN
    RAISE EXCEPTION 'RUNTIME_LOGISTICS_ASSERTION_FAILED:%', v_failed;
  END IF;
END $$;

ROLLBACK;
