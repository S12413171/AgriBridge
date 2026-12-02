\set ON_ERROR_STOP on
\echo 'PostgreSQL connection and transaction safety'
BEGIN TRANSACTION READ ONLY;
SELECT current_database() AS database_name,
       current_user AS connected_role,
       current_setting('server_version') AS postgres_version,
       current_setting('transaction_read_only') AS transaction_read_only;

\echo 'Applied migration version rows (review 001-017 against the CLI listing)'
SELECT version
FROM supabase_migrations.schema_migrations
ORDER BY version;

\echo 'Relevant function signatures, owners, security mode, and role execution'
SELECT p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS arguments,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer,
       p.provolatile AS volatility,
       p.proconfig AS settings,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute,
       has_function_privilege('postgres', p.oid, 'EXECUTE') AS postgres_execute
FROM pg_proc AS p
JOIN pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = ANY (ARRAY[
    'current_buyer_profile_id',
    'current_farmer_profile_id',
    'provision_marketplace_auth_user',
    'link_demo_auth_identity',
    'capture_order_quality_evidence_snapshot',
    'get_marketplace_consignment_verification_context',
    'save_farmer_product',
    'set_farmer_product_availability',
    'update_marketplace_order_status',
    'get_marketplace_order_route_context',
    'get_marketplace_dispatch_route_snapshot',
    'confirm_marketplace_dispatch_with_route',
    'record_marketplace_consignment_verification',
    'record_marketplace_consignment_resolution',
    'block_dispatch_without_verified_consignments',
    'immutable_dispatch_snapshot',
    'immutable_dispatch_route_stop',
    'immutable_consignment_verification',
    'is_admin'
  ])
ORDER BY p.proname, pg_get_function_identity_arguments(p.oid);

\echo 'Relevant non-internal triggers and definitions'
SELECT ns.nspname AS schema_name,
       rel.relname AS table_name,
       trg.tgname AS trigger_name,
       pg_get_userbyid(rel.relowner) AS table_owner,
       pg_get_triggerdef(trg.oid, true) AS definition,
       proc.proname AS function_name
FROM pg_trigger AS trg
JOIN pg_class AS rel ON rel.oid = trg.tgrelid
JOIN pg_namespace AS ns ON ns.oid = rel.relnamespace
JOIN pg_proc AS proc ON proc.oid = trg.tgfoid
WHERE NOT trg.tgisinternal
  AND (
    (ns.nspname = 'auth' AND rel.relname = 'users')
    OR (ns.nspname = 'public' AND rel.relname = ANY (ARRAY[
      'products',
      'orders',
      'order_items',
      'logistics_routes',
      'route_stops',
      'consignment_verifications',
      'consignment_resolution_events',
      'verification_points'
    ]))
  )
ORDER BY ns.nspname, rel.relname, trg.tgname;

\echo 'Relevant constraints and definitions'
SELECT ns.nspname AS schema_name,
       rel.relname AS table_name,
       con.conname AS constraint_name,
       con.contype AS constraint_type,
       con.convalidated AS validated,
       pg_get_constraintdef(con.oid, true) AS definition
FROM pg_constraint AS con
JOIN pg_class AS rel ON rel.oid = con.conrelid
JOIN pg_namespace AS ns ON ns.oid = rel.relnamespace
WHERE ns.nspname = 'public'
  AND rel.relname = ANY (ARRAY[
    'users',
    'farmers',
    'buyers',
    'products',
    'orders',
    'order_items',
    'logistics_routes',
    'order_quality_evidence_snapshots',
    'consignment_verifications',
    'consignment_resolution_events',
    'logistics_dispatch_snapshots',
    'route_stops',
    'verification_points'
  ])
ORDER BY rel.relname, con.conname;

\echo 'RLS state and row-level policies'
SELECT ns.nspname AS schema_name,
       rel.relname AS table_name,
       rel.relrowsecurity AS rls_enabled,
       rel.relforcerowsecurity AS rls_forced,
       pol.polname AS policy_name,
       pol.polcmd AS command,
       ARRAY(
         SELECT CASE WHEN role_oid = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(role_oid) END
         FROM unnest(pol.polroles) AS policy_roles(role_oid)
       ) AS roles,
       pg_get_expr(pol.polqual, pol.polrelid) AS using_expression,
       pg_get_expr(pol.polwithcheck, pol.polrelid) AS check_expression
FROM pg_class AS rel
JOIN pg_namespace AS ns ON ns.oid = rel.relnamespace
LEFT JOIN pg_policy AS pol ON pol.polrelid = rel.oid
WHERE (ns.nspname = 'public' AND rel.relname = ANY (ARRAY[
         'users',
         'farmers',
         'buyers',
         'products',
         'orders',
         'order_items',
         'logistics_routes',
         'order_quality_evidence_snapshots',
         'consignment_verifications',
         'consignment_resolution_events',
         'logistics_dispatch_snapshots',
         'route_stops',
         'verification_points'
       ]))
   OR (ns.nspname = 'storage' AND rel.relname = 'objects')
ORDER BY ns.nspname, rel.relname, pol.polname;

\echo 'Column privileges used by authenticated application routes and service-role inventory checks'
SELECT table_name,
       column_name,
       grantee,
       privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND grantee IN ('authenticated', 'service_role')
  AND (
    (table_name = 'orders' AND column_name = ANY (ARRAY[
      'id', 'order_reference', 'buyer_id', 'status', 'total_amount',
      'logistics_cost', 'logistics_savings', 'intermediary_savings',
      'delivery_address', 'delivery_lat', 'delivery_lng',
      'estimated_delivery_date', 'notes', 'created_at', 'updated_at'
    ]))
    OR (table_name = 'order_items' AND column_name = ANY (ARRAY[
      'id', 'order_id', 'product_id', 'farmer_id', 'quantity',
      'unit', 'price_per_unit', 'subtotal', 'created_at'
    ]))
    OR (table_name = 'order_quality_evidence_snapshots'
        AND column_name = ANY (ARRAY['product_id', 'original_image_url', 'original_image_sha256']))
    OR (table_name = 'logistics_routes'
        AND column_name = ANY (ARRAY[
          'id', 'order_id', 'route_data', 'dispatch_snapshot',
          'vehicle_capacity_kg', 'dispatch_confirmed_at'
        ]))
    OR (table_name = 'consignment_verifications' AND column_name = 'id')
  )
ORDER BY table_name, column_name, grantee, privilege_type;

\echo 'Table-level order permissions'
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated', 'service_role')
  AND table_name IN ('orders', 'order_items', 'logistics_routes', 'order_quality_evidence_snapshots', 'consignment_verifications')
ORDER BY table_name, grantee, privilege_type;

\echo 'Migration 016 digest constraints'
SELECT conrelid::regclass AS table_name,
       conname AS constraint_name,
       convalidated AS validated,
       pg_get_constraintdef(oid, true) AS definition
FROM pg_constraint
WHERE conname IN ('products_image_sha256_format', 'order_quality_snapshot_image_sha256_format')
ORDER BY conname;

\echo 'Read-only cross-buyer authorization check for the retained route snapshot'
SELECT id::text AS buyer2_user_id
FROM auth.users
WHERE email = 'buyer2@demo.com'
\gset
SELECT set_config('request.jwt.claim.sub', :'buyer2_user_id', true) IS NOT NULL AS buyer_claim_set;
SELECT set_config(
         'request.jwt.claims',
         jsonb_build_object('sub', :'buyer2_user_id')::text,
         true
       ) IS NOT NULL AS buyer_claims_set;
SELECT auth.uid() = :'buyer2_user_id'::uuid AS simulated_identity_matches;
SET LOCAL ROLE authenticated;
DO $test$
DECLARE
  v_snapshot JSONB;
BEGIN
  BEGIN
    v_snapshot := public.get_marketplace_dispatch_route_snapshot(
      'e6f27003-05bf-4615-818e-5577e34c901a'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'ORDER_NOT_FOUND' THEN
      RAISE NOTICE 'PASS: unrelated buyer cannot retrieve the retained route snapshot';
      RETURN;
    END IF;
    RAISE;
  END;

  RAISE EXCEPTION 'FAIL: unrelated buyer unexpectedly received a route snapshot';
END;
$test$;
RESET ROLE;

COMMIT;
