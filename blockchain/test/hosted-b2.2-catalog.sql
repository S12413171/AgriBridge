-- Read-only owner verification for hosted Supabase project btcfpfmiyuwqkxltimin.
-- Execute in the Supabase SQL Editor. This script does not write application data.

BEGIN;
SET LOCAL TRANSACTION READ ONLY;

SELECT 'A. migration 020' AS section,
       EXISTS (
         SELECT 1
         FROM supabase_migrations.schema_migrations
         WHERE version = '020'
            OR version LIKE '020%'
       ) AS migration_020_present;

SELECT 'B. blockchain tables' AS section,
       n.nspname AS schema_name,
       c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS force_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'blockchain_traceability_entities',
    'blockchain_traceability_outbox',
    'blockchain_traceability_signer_leases'
  )
ORDER BY c.relname;

SELECT 'C. lifecycle triggers' AS section,
       event_object_table AS table_name,
       trigger_name,
       action_timing,
       event_manipulation,
       action_orientation,
       COALESCE(action_statement, '') AS action_statement
FROM information_schema.triggers
WHERE event_object_schema = 'public'
  AND (
    trigger_name LIKE 'blockchain_traceability_%'
    OR trigger_name = 'blockchain_traceability_allocation_event'
  )
ORDER BY event_object_table, trigger_name, event_manipulation;

SELECT 'D. trigger enabled state' AS section,
       n.nspname AS schema_name,
       c.relname AS table_name,
       t.tgname AS trigger_name,
       CASE t.tgenabled
         WHEN 'O' THEN 'origin'
         WHEN 'D' THEN 'disabled'
         WHEN 'R' THEN 'replica'
         WHEN 'A' THEN 'always'
         ELSE t.tgenabled::TEXT
       END AS enabled_state
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal
  AND n.nspname = 'public'
  AND t.tgname LIKE 'blockchain_traceability_%'
ORDER BY c.relname, t.tgname;

SELECT 'E. constraints' AS section,
       n.nspname AS schema_name,
       c.relname AS table_name,
       con.conname AS constraint_name,
       CASE con.contype
         WHEN 'c' THEN 'check'
         WHEN 'f' THEN 'foreign_key'
         WHEN 'p' THEN 'primary_key'
         WHEN 'u' THEN 'unique'
         WHEN 'x' THEN 'exclude'
         ELSE con.contype::TEXT
       END AS constraint_type,
       pg_get_constraintdef(con.oid, TRUE) AS definition
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'blockchain_traceability_entities',
    'blockchain_traceability_outbox',
    'blockchain_traceability_signer_leases'
  )
ORDER BY c.relname, con.conname;

SELECT 'F. indexes' AS section,
       schemaname,
       tablename,
       indexname,
       indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN (
    'blockchain_traceability_entities',
    'blockchain_traceability_outbox',
    'blockchain_traceability_signer_leases'
  )
ORDER BY tablename, indexname;

SELECT 'G. table privileges' AS section,
       grantee,
       table_name,
       privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'blockchain_traceability_entities',
    'blockchain_traceability_outbox',
    'blockchain_traceability_signer_leases'
  )
ORDER BY table_name, grantee, privilege_type;

SELECT 'H. column privileges' AS section,
       grantee,
       table_name,
       column_name,
       privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name IN (
    'blockchain_traceability_entities',
    'blockchain_traceability_outbox',
    'blockchain_traceability_signer_leases'
  )
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
ORDER BY table_name, grantee, column_name, privilege_type;

SELECT 'I. worker/read/helper RPCs' AS section,
       p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS arguments,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer,
       p.proconfig AS search_path_config,
       COALESCE(r.rolname, 'NONE OF CHECKED ROLES') AS execute_role
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN LATERAL (
  SELECT r.rolname
  FROM pg_roles r
  WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')
    AND r.rolname IN ('anon', 'authenticated', 'service_role')
  ORDER BY r.rolname
  LIMIT 1
) r ON TRUE
WHERE n.nspname = 'public'
  AND p.proname IN (
    'claim_blockchain_traceability_events',
    'get_authorized_traceability_events',
    'get_blockchain_traceability_event_descriptor',
    'acquire_blockchain_traceability_signer_lease',
    'release_blockchain_traceability_signer_lease',
    'mark_blockchain_traceability_submitted',
    'confirm_blockchain_traceability_event',
    'fail_blockchain_traceability_event',
    'mark_blockchain_traceability_reorged',
    'recover_failed_blockchain_traceability_event',
    'traceability_canonical_json',
    'traceability_iso_timestamp',
    'traceability_opaque_ref',
    'enqueue_traceability_event',
    'traceability_order_event_id'
  )
ORDER BY p.proname, pg_get_function_identity_arguments(p.oid);

SELECT 'J. exact effective function ACL' AS section,
       p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS arguments,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute,
       EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'claim_blockchain_traceability_events',
    'get_authorized_traceability_events',
    'get_blockchain_traceability_event_descriptor',
    'acquire_blockchain_traceability_signer_lease',
    'release_blockchain_traceability_signer_lease',
    'mark_blockchain_traceability_submitted',
    'confirm_blockchain_traceability_event',
    'fail_blockchain_traceability_event',
    'mark_blockchain_traceability_reorged',
    'recover_failed_blockchain_traceability_event',
    'traceability_canonical_json',
    'traceability_iso_timestamp',
    'traceability_opaque_ref',
    'enqueue_traceability_event',
    'traceability_order_event_id'
  )
ORDER BY p.proname;

SELECT 'K. pgcrypto' AS section,
       e.extname,
       e.extversion,
       n.nspname AS installed_schema
FROM pg_extension e
JOIN pg_namespace n ON n.oid = e.extnamespace
WHERE e.extname = 'pgcrypto';

SELECT 'L. RLS policies' AS section,
       schemaname,
       tablename,
       policyname,
       permissive,
       roles,
       cmd,
       qual,
       with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'blockchain_traceability_entities',
    'blockchain_traceability_outbox',
    'blockchain_traceability_signer_leases'
  )
ORDER BY tablename, policyname;

ROLLBACK;

