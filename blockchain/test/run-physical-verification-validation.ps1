param(
  [string]$PostgresBin = 'D:\postgresql-17.12-2-windows-x64-binaries\pgsql\bin',
  [int]$Port = 55432,
  [switch]$Recreate
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$database = 'agribridge_physical_validation'
$hostName = '127.0.0.1'
$psql = Join-Path $PostgresBin 'psql.exe'
$createdb = Join-Path $PostgresBin 'createdb.exe'
$dropdb = Join-Path $PostgresBin 'dropdb.exe'
$pgIsReady = Join-Path $PostgresBin 'pg_isready.exe'

foreach ($binary in @($psql, $createdb, $dropdb, $pgIsReady)) {
  if (-not (Test-Path $binary)) { throw "Required PostgreSQL binary is missing: $binary" }
}
& $pgIsReady -h $hostName -p $Port -U postgres
if ($LASTEXITCODE -ne 0) { throw 'The local PostgreSQL server is not ready.' }

if ($Recreate) {
  & $dropdb -h $hostName -p $Port -U postgres --if-exists $database
  if ($LASTEXITCODE -ne 0) { throw 'Could not drop the disposable physical-validation database.' }
}
$databaseExists = & $psql -h $hostName -p $Port -U postgres -d postgres -Atc `
  "SELECT 1 FROM pg_database WHERE datname = '$database'"
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect local PostgreSQL databases.' }
if (-not $databaseExists) {
  & $createdb -h $hostName -p $Port -U postgres $database
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the disposable physical-validation database.' }
}

$bootstrap = Join-Path $PSScriptRoot 'postgres-b2-bootstrap.sql'
& $psql -h $hostName -p $Port -U postgres -d $database -v ON_ERROR_STOP=1 -f $bootstrap
if ($LASTEXITCODE -ne 0) { throw 'Local Supabase compatibility bootstrap failed.' }

$migrations = Get-ChildItem (Join-Path $root 'supabase\migrations') -Filter '*.sql' |
  Where-Object { $_.BaseName -match '^\d{3}_' -and $_.BaseName -notmatch '^018_' } |
  Sort-Object Name
foreach ($migration in $migrations) {
  if ($migration.BaseName -eq '022_physical_verification_product_identity') {
    $legacyFixture = Join-Path $PSScriptRoot 'physical-verification-pre-022.sql'
    & $psql -h $hostName -p $Port -U postgres -d $database -v ON_ERROR_STOP=1 -f $legacyFixture
    if ($LASTEXITCODE -ne 0) { throw 'Pre-022 legacy evidence fixture failed.' }
  }
  & $psql -h $hostName -p $Port -U postgres -d $database -v ON_ERROR_STOP=1 -f $migration.FullName
  if ($LASTEXITCODE -ne 0) { throw "Local migration failed: $($migration.Name)" }
}

$regressionTests = Join-Path $PSScriptRoot 'physical-verification-pending-migrations.sql'
& $psql -h $hostName -p $Port -U postgres -d $database -v ON_ERROR_STOP=1 -f $regressionTests
if ($LASTEXITCODE -ne 0) { throw 'Physical verification SQL regression validation failed.' }

Write-Output 'Local-only PostgreSQL validation passed. Migrations 001-017 and 019-022 were applied; 018 was skipped because pgvector is unavailable.'
