param(
  [string]$PostgresBin = 'D:\postgresql-17.12-2-windows-x64-binaries\pgsql\bin',
  [int]$Port = 55432
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$hostName = '127.0.0.1'
$psql = Join-Path $PostgresBin 'psql.exe'
$initdb = Join-Path $PostgresBin 'initdb.exe'
$pgCtl = Join-Path $PostgresBin 'pg_ctl.exe'
$postgres = Join-Path $PostgresBin 'postgres.exe'
$pgIsReady = Join-Path $PostgresBin 'pg_isready.exe'
$requiredBinaries = @($psql, $initdb, $pgCtl, $postgres, $pgIsReady)
foreach ($binary in $requiredBinaries) {
  if (-not (Test-Path -LiteralPath $binary)) { throw "Required PostgreSQL binary is missing: $binary" }
}

$portProbe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
try {
  $portProbe.Start()
} catch {
  throw "Refusing to use 127.0.0.1:$Port because the port is already occupied."
} finally {
  $portProbe.Stop()
}

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('agribridge-ml14b-' + [guid]::NewGuid().ToString('N'))
$dataDirectory = Join-Path $tempRoot 'cluster'
$database = 'postgres'
$started = $false
$allowTempCleanup = $true
$deniedChecks = 0
$migrationCount = 0
$skippedMigrations = @()

function Invoke-LocalPsql {
  param([string[]]$PsqlArguments)
  $previousErrorPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $output = & $psql -X -h $hostName -p $Port -U postgres -d $database @PsqlArguments 2>&1
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorPreference
  if ($exitCode -ne 0) {
    throw "Local PostgreSQL command failed (exit $exitCode): $(($output | Out-String).Trim())"
  }
  return $output
}

function Assert-RoleCommandDenied {
  param([string]$Role, [string]$Sql)
  $previousErrorPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $output = & $psql -X -h $hostName -p $Port -U postgres -d $database -v ON_ERROR_STOP=1 -c "SET ROLE $Role; $Sql" 2>&1
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorPreference
  if ($exitCode -eq 0) {
    throw "$Role unexpectedly executed prohibited SQL: $Sql"
  }
  if (($output | Out-String) -notmatch 'permission denied|violates row-level security policy') {
    throw "Expected a PostgreSQL permission/RLS denial for $Role, got: $(($output | Out-String).Trim())"
  }
  $script:deniedChecks++
  Write-Output "PASS: PostgreSQL denied $Role operation: $Sql"
}

try {
  New-Item -ItemType Directory -Path $tempRoot | Out-Null
  Write-Output "Initializing fresh isolated PostgreSQL cluster on 127.0.0.1:$Port."
  $initOutput = & $initdb -D $dataDirectory -U postgres --auth-local=trust --auth-host=trust --no-locale --encoding=UTF8 2>&1
  if ($LASTEXITCODE -ne 0) { throw "initdb failed: $(($initOutput | Out-String).Trim())" }

  $serverLog = Join-Path $tempRoot 'postgres.log'
  $serverError = Join-Path $tempRoot 'postgres-error.log'
  $serverArguments = @(
    '-D', $dataDirectory, '-h', $hostName, '-p', "$Port",
    '-c', "listen_addresses=$hostName", '-c', 'max_connections=30', '-c', 'fsync=off'
  )
  $serverProcess = Start-Process -FilePath $postgres -ArgumentList $serverArguments -PassThru `
    -WindowStyle Hidden -WorkingDirectory $PostgresBin `
    -RedirectStandardOutput $serverLog -RedirectStandardError $serverError
  $started = $true
  $allowTempCleanup = $false
  $ready = $false
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    & $pgIsReady -h $hostName -p $Port -U postgres *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    if ($serverProcess.HasExited) {
      throw "Temporary PostgreSQL exited before accepting connections: $(Get-Content -LiteralPath $serverError -Raw)"
    }
    Start-Sleep -Milliseconds 250
  }
  if (-not $ready) { throw 'Temporary PostgreSQL did not accept loopback connections within the startup window.' }

  Write-Output 'Applying the established Supabase compatibility bootstrap.'
  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $PSScriptRoot 'postgres-b2-bootstrap.sql')) | Out-Null

  $migrations = Get-ChildItem (Join-Path $root 'supabase\migrations') -Filter '*.sql' |
    Where-Object { $_.BaseName -match '^\d{3}_' -and [int]$_.BaseName.Substring(0, 3) -lt 26 } |
    Sort-Object Name
  foreach ($migration in $migrations) {
    if ($migration.BaseName -match '^018_') {
      $skippedMigrations += $migration.Name
      Write-Output "SKIP: $($migration.Name) (pgvector is unavailable in this isolated installation)."
      continue
    }
    if ($migration.BaseName -match '^022_') {
      Write-Output 'Preparing the established pre-022 physical-verification fixture.'
      Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $PSScriptRoot 'physical-verification-pre-022.sql')) | Out-Null
    }
    Write-Output "Applying prerequisite $($migration.Name)."
    Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-f', $migration.FullName) | Out-Null
    $migrationCount++
  }

  Write-Output 'Loading deterministic pre-migration order and inventory fixtures.'
  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $PSScriptRoot 'postgres-ml14b-fixture.sql')) | Out-Null

  Write-Output 'Executing migration 026 against the isolated PostgreSQL database.'
  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $root 'supabase\migrations\026_public_market_demand_intelligence.sql')) | Out-Null

  Write-Output 'Running actual SQL behavior and privilege assertions.'
  $assertionOutput = Invoke-LocalPsql @('-A', '-t', '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $PSScriptRoot 'postgres-ml14b-assertions.sql'))
  $assertionText = $assertionOutput | Out-String
  $countMatch = [regex]::Match($assertionText, 'SQL_ASSERTION_COUNT=(\d+)')
  if (-not $countMatch.Success) { throw "SQL assertions did not report their count: $assertionText" }
  $assertionCount = [int]$countMatch.Groups[1].Value
  if ($assertionText -match 'FAIL:') { throw "SQL assertions reported a failure: $assertionText" }
  Write-Output $assertionText

  foreach ($role in @('anon', 'authenticated', 'service_role')) {
    Assert-RoleCommandDenied $role 'SELECT * FROM public.market_demand_coverage;'
    Assert-RoleCommandDenied $role 'SELECT * FROM public.market_insights_excluded_orders;'
    Assert-RoleCommandDenied $role 'SELECT * FROM public.market_insights_excluded_farmers;'
  }
  Assert-RoleCommandDenied 'service_role' "SELECT public.get_public_market_demand((date_trunc('month', CURRENT_DATE)::date - 31), (date_trunc('month', CURRENT_DATE)::date - 1));"

  foreach ($role in @('anon', 'authenticated')) {
    $rpcOutput = Invoke-LocalPsql @('-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', "SET ROLE $role; SELECT public.get_public_market_demand((date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date)::date - 1 - 29), (date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date)::date - 1));")
    if (($rpcOutput | Out-String) -notmatch '"commodities"') { throw "$role could not read public demand through the authorized RPC." }
    Write-Output "PASS: $role executed the public demand RPC."
  }

  Write-Output "PASS: PostgreSQL migration chain applied ($migrationCount prerequisite migrations); migration 026 succeeded; SQL assertions=$assertionCount; actual permission denials=$deniedChecks."
  if ($skippedMigrations.Count -gt 0) { Write-Output "Skipped prerequisites: $($skippedMigrations -join ', ')" }
  Write-Output "Temporary cluster: 127.0.0.1:$Port (database '$database')."
} finally {
  if ($started) {
    $stopOutput = & $pgCtl -D $dataDirectory -m fast -w stop 2>&1
    $stopExitCode = $LASTEXITCODE
    $statusOutput = & $pgCtl -D $dataDirectory status 2>&1
    $statusExitCode = $LASTEXITCODE
    $serverProcess.Refresh()
    $ownedListener = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
      Where-Object { $_.OwningProcess -eq $serverProcess.Id })

    if ($statusExitCode -ne 0 -and $serverProcess.HasExited -and $ownedListener.Count -eq 0) {
      $allowTempCleanup = $true
    } else {
      Write-Warning "Temporary PostgreSQL is not confirmed stopped; preserving its data directory. pg_ctl stop exit=$stopExitCode, status exit=$statusExitCode. Stop output: $(($stopOutput | Out-String).Trim()) Status output: $(($statusOutput | Out-String).Trim())"
    }
  }

  $tempPrefix = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
  $resolvedTempRoot = [System.IO.Path]::GetFullPath($tempRoot)
  $leaf = [System.IO.Path]::GetFileName($resolvedTempRoot)
  if ($allowTempCleanup -and
    $resolvedTempRoot.StartsWith($tempPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and
    $leaf.StartsWith('agribridge-ml14b-', [System.StringComparison]::OrdinalIgnoreCase)) {
    Remove-Item -LiteralPath $resolvedTempRoot -Recurse -Force -ErrorAction SilentlyContinue
  } elseif (-not $allowTempCleanup) {
    Write-Warning "Refusing to delete the temporary data directory while PostgreSQL may still be running: $resolvedTempRoot"
  } else {
    Write-Warning "Refusing cleanup because the temporary target did not pass path checks: $resolvedTempRoot"
  }
}
