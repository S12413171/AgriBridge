import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const migration = await readFile(
  new URL('../supabase/migrations/016_core_database_integrity_and_permissions.sql', import.meta.url),
  'utf8',
)
const authSeed = await readFile(new URL('./seed-demo-auth.mjs', import.meta.url), 'utf8')
const inventoryRoute = await readFile(new URL('../src/app/api/inventory/route.ts', import.meta.url), 'utf8')
const orderMigration = await readFile(
  new URL('../supabase/migrations/011_atomic_order_alias_and_integrity_fix.sql', import.meta.url),
  'utf8',
)
const legacyMigration = await readFile(
  new URL('../supabase/migrations/015_physical_consignment_verification.sql', import.meta.url),
  'utf8',
)
const imageStorageMigration = await readFile(
  new URL('../supabase/migrations/012_product_images_quality_and_farmer_order_views.sql', import.meta.url),
  'utf8',
)
const initialSchema = await readFile(
  new URL('../supabase/migrations/001_initial_schema.sql', import.meta.url),
  'utf8',
)
const dispatchMigration = await readFile(
  new URL('../supabase/migrations/014_dispatch_route_snapshots.sql', import.meta.url),
  'utf8',
)
const evidenceDocumentation = await readFile(
  new URL('../docs/historical-product-image-evidence.md', import.meta.url),
  'utf8',
)

test('provisions seeded identities without duplicate public profiles and trusts only server app metadata for admins', () => {
  assert.match(migration, /NEW\.raw_user_meta_data->>'role'/i)
  assert.match(migration, /NEW\.raw_user_meta_data->>'display_name'/i)
  assert.match(migration, /NEW\.raw_app_meta_data->>'agribridge_provisioner'\s*=\s*'seed-demo-auth'/i)
  assert.match(migration, /NEW\.raw_app_meta_data->>'marketplace_role'/i)
  assert.match(migration, /v_role = 'admin' AND v_is_trusted_provisioner IS NOT TRUE/i)
  assert.match(migration, /COALESCE\([\s\S]*raw_app_meta_data->>'agribridge_provisioner'[\s\S]*FALSE/i)
  assert.match(migration, /NEW\.raw_user_meta_data->>'role'[\s\S]*REGISTRATION_INPUT_INVALID/i)
  assert.match(migration, /ALTER FUNCTION public\.provision_marketplace_auth_user\(\) OWNER TO postgres/i)
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.provision_marketplace_auth_user\(\)[\s\S]*FROM PUBLIC, anon, authenticated, service_role/i)
  assert.match(migration, /DROP TRIGGER IF EXISTS on_marketplace_auth_user_created ON auth\.users/i)
  assert.match(migration, /CREATE TRIGGER on_marketplace_auth_user_created[\s\S]*EXECUTE FUNCTION public\.provision_marketplace_auth_user\(\)/i)
  assert.match(dispatchMigration, /FUNCTION public\.confirm_marketplace_dispatch_with_route\([\s\S]*p_order_id UUID,[\s\S]*p_vehicle_capacity_kg NUMERIC,[\s\S]*p_notes TEXT,[\s\S]*p_route_data JSONB/i)
  assert.match(migration, /FUNCTION public\.confirm_marketplace_dispatch_with_route\([\s\S]*p_order_id UUID,[\s\S]*p_vehicle_capacity_kg NUMERIC,[\s\S]*p_notes TEXT,[\s\S]*p_route_data JSONB/i)
  assert.match(migration, /WHERE LOWER\(u\.email\) = LOWER\(NEW\.email\)[\s\S]*FOR UPDATE/i)
  assert.match(migration, /IF v_existing_user_id = NEW\.id OR v_is_trusted_provisioner THEN\s+RETURN NEW;/i)
  assert.match(migration, /IF v_role = 'farmer' THEN[\s\S]*ELSIF v_role = 'buyer' THEN[\s\S]*END IF;/i)

  assert.match(authSeed, /display_name: account\.email\.split\('@'\)\[0\]/)
  assert.match(authSeed, /\.\.\.\(account\.role === 'admin' \? \{\} : \{ role: account\.role \}\)/)
  assert.match(authSeed, /agribridge_provisioner: 'seed-demo-auth'/)
  assert.match(authSeed, /marketplace_role: account\.role/)
  assert.match(authSeed, /supabase\.rpc\('link_demo_auth_identity'/)
})

test('allows listing-image insertion only and keeps historical objects out of farmer cleanup', () => {
  assert.match(imageStorageMigration, /CREATE POLICY "Farmers upload own product images"/i)
  assert.match(migration, /DROP POLICY IF EXISTS "Farmers replace own product images"/i)
  assert.match(migration, /DROP POLICY IF EXISTS "Farmers delete own product images"/i)
  assert.match(inventoryRoute, /imagePath = `\$\{farmerId\}\/\$\{itemId\}\/\$\{randomUUID\(\)\}\.\$\{extension\}`/)
  assert.match(inventoryRoute, /upsert: false/)
  assert.match(inventoryRoute, /admin\.storage\.from\('agribridge-products'\)\.remove\(\[path\]\)/)
  assert.match(inventoryRoute, /getSupabaseAdmin\(\)\.storage\.from\('agribridge-products'\)\.remove\(\[imagePath\]\)/)
  assert.match(inventoryRoute, /This product has order history and cannot be deleted/i)
  assert.match(inventoryRoute, /error\?\.code === '23503'[\s\S]*This product has order history/i)
  assert.match(initialSchema, /product_id UUID NOT NULL REFERENCES products\(id\)/i)
})

test('captures order-time evidence under product row locks and preserves missing legacy evidence as unavailable', () => {
  assert.match(orderMigration, /FROM public\.products AS p[\s\S]*ORDER BY p\.id\s+FOR UPDATE/i)
  assert.match(migration, /FROM public\.products\s+WHERE id = p_product_id AND farmer_id = v_farmer_id\s+FOR UPDATE/i)
  assert.match(legacyMigration, /AFTER INSERT ON public\.order_items[\s\S]*EXECUTE FUNCTION public\.capture_order_quality_evidence_snapshot/i)
  assert.match(migration, /original_image_url[\s\S]*original_image_sha256/i)
  assert.match(migration, /v_image_url,[\s\S]*COALESCE\(v_image_sha256, v_assessment->>'image_sha256'\)/i)
  assert.match(legacyMigration, /'unavailable', 'legacy_migration'/i)
  assert.doesNotMatch(migration, /UPDATE public\.order_quality_evidence_snapshots[\s\S]*SET original_image_url\s*=/i)
})

test('documents the remaining public-bucket privacy limitation without fabricating old images', () => {
  assert.match(evidenceDocumentation, /bucket remains public/i)
  assert.match(evidenceDocumentation, /does not copy images into a private evidence bucket/i)
  assert.match(evidenceDocumentation, /does not substitute a current listing image/i)
})
