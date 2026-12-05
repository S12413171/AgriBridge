param(
  [string]$PostgresBin = 'D:\postgresql-17.12-2-windows-x64-binaries\pgsql\bin',
  [int]$Port = 55432,
  [string]$Database = 'agribridge_validation',
  [switch]$Recreate
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$psql = Join-Path $PostgresBin 'psql.exe'
$createdb = Join-Path $PostgresBin 'createdb.exe'
$dropdb = Join-Path $PostgresBin 'dropdb.exe'
$pgIsReady = Join-Path $PostgresBin 'pg_isready.exe'
$hostName = '127.0.0.1'

if ($Database -ne 'agribridge_validation') {
  throw 'This validation script is restricted to the disposable agribridge_validation database.'
}
foreach ($binary in @($psql, $createdb, $dropdb, $pgIsReady)) {
  if (-not (Test-Path $binary)) { throw "Required PostgreSQL binary is missing: $binary" }
}
& $pgIsReady -h $hostName -p $Port -U postgres
if ($LASTEXITCODE -ne 0) { throw 'The local PostgreSQL server is not ready.' }

if ($Recreate) {
  & $dropdb -h $hostName -p $Port -U postgres --if-exists $Database
  if ($LASTEXITCODE -ne 0) { throw 'Could not drop the disposable validation database.' }
}
$databaseExists = & $psql -h $hostName -p $Port -U postgres -d postgres -Atc `
  "SELECT 1 FROM pg_database WHERE datname = '$Database'"
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect local PostgreSQL databases.' }
if (-not $databaseExists) {
  & $createdb -h $hostName -p $Port -U postgres $Database
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the disposable validation database.' }
}

$bootstrap = Join-Path $PSScriptRoot 'postgres-b2-bootstrap.sql'
& $psql -h $hostName -p $Port -U postgres -d $Database -v ON_ERROR_STOP=1 -f $bootstrap
if ($LASTEXITCODE -ne 0) { throw 'Local Supabase compatibility bootstrap failed.' }

$migrations = Get-ChildItem (Join-Path $root 'supabase\migrations') -Filter '*.sql' |
  Where-Object { $_.BaseName -match '^\d{3}_' -and $_.BaseName -notmatch '^018_' } |
  Sort-Object Name
foreach ($migration in $migrations) {
  & $psql -h $hostName -p $Port -U postgres -d $Database -v ON_ERROR_STOP=1 -f $migration.FullName
  if ($LASTEXITCODE -ne 0) { throw "Local migration failed: $($migration.Name)" }
}

$proposal = Join-Path $root 'blockchain\proposed-migration-020.sql'
& $psql -h $hostName -p $Port -U postgres -d $Database -v ON_ERROR_STOP=1 -f $proposal
if ($LASTEXITCODE -ne 0) { throw 'Proposal migration 020 failed locally.' }

$cleanupSql = 'TRUNCATE public.users CASCADE;'
& $psql -h $hostName -p $Port -U postgres -d $Database -v ON_ERROR_STOP=1 -c $cleanupSql
if ($LASTEXITCODE -ne 0) { throw 'Could not clear local seed data before validation.' }

$fixture = Join-Path $PSScriptRoot 'postgres-b2.sql'
& $psql -h $hostName -p $Port -U postgres -d $Database -v ON_ERROR_STOP=1 -f $fixture
if ($LASTEXITCODE -ne 0) { throw 'B2 PostgreSQL lifecycle validation failed.' }

$security = Join-Path $PSScriptRoot 'postgres-b2-security.sql'
& $psql -h $hostName -p $Port -U postgres -d $Database -v ON_ERROR_STOP=1 -f $security
if ($LASTEXITCODE -ne 0) { throw 'B2 PostgreSQL security and worker-state validation failed.' }

$errorCodes = Join-Path $PSScriptRoot 'postgres-b2-error-codes.sql'
& $psql -h $hostName -p $Port -U postgres -d $Database -v ON_ERROR_STOP=1 -f $errorCodes
if ($LASTEXITCODE -ne 0) { throw 'B2 PostgreSQL error-code validation failed.' }

$blockchainDirectory = Join-Path $root 'blockchain'
Push-Location $blockchainDirectory
try {
  & node --import tsx scripts/postgres-b2-validation.ts
  if ($LASTEXITCODE -ne 0) { throw 'B2 PostgreSQL concurrency and hash validation failed.' }
}
finally {
  Pop-Location
}

Write-Output 'Partial local PostgreSQL validation passed. Migration 018 was skipped because pgvector is unavailable.'
