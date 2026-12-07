param(
  [string]$PostgresBin = 'D:\postgresql-17.12-2-windows-x64-binaries\pgsql\bin'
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

$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
$listener.Stop()

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('agribridge-ml8b-' + [guid]::NewGuid().ToString('N'))
$dataDirectory = Join-Path $tempRoot 'cluster'
$database = 'postgres'
$started = $false
$concurrencyChecks = 0
$permissionChecks = 0

function Invoke-LocalPsql {
  param([string]$DatabaseName, [string[]]$PsqlArguments = @())
  $previousErrorPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $output = & $psql -X -h $hostName -p $port -U postgres -d $DatabaseName @PsqlArguments 2>&1
  $ErrorActionPreference = $previousErrorPreference
  if ($LASTEXITCODE -ne 0) {
    $detail = ($output | Out-String).Trim()
    throw "Local PostgreSQL command failed in database '$DatabaseName': $detail"
  }
  return $output
}

function Assert-RoleCommandDenied {
  param([string]$Role, [string]$Sql)
  $previousErrorPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $output = & $psql -X -h $hostName -p $port -U postgres -d $database -c "SET ROLE $Role; $Sql" 2>&1
  $ErrorActionPreference = $previousErrorPreference
  if ($LASTEXITCODE -eq 0) { throw "$Role unexpectedly executed a prohibited SQL operation." }
  $script:permissionChecks++
}

try {
  New-Item -ItemType Directory -Path $tempRoot | Out-Null
  Write-Output 'Initializing isolated temporary PostgreSQL cluster.'
  $initOutput = & $initdb -D $dataDirectory -U postgres --auth-local=trust --auth-host=trust --no-locale --encoding=UTF8 2>&1
  if ($LASTEXITCODE -ne 0) { throw "initdb failed: $(($initOutput | Out-String).Trim())" }

  $log = Join-Path $tempRoot 'postgres.log'
  $serverError = Join-Path $tempRoot 'postgres-error.log'
  $serverArguments = @('-D', $dataDirectory, '-h', $hostName, '-p', "$port", '-c', "listen_addresses=$hostName", '-c', 'max_connections=20', '-c', 'fsync=off')
  $serverProcess = Start-Process -FilePath $postgres -ArgumentList $serverArguments -PassThru -WindowStyle Hidden -WorkingDirectory $PostgresBin -RedirectStandardOutput $log -RedirectStandardError $serverError
  $started = $true
  $ready = $false
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    & $pgIsReady -h $hostName -p $port -U postgres *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    if ($serverProcess.HasExited) {
      throw "Temporary PostgreSQL exited before accepting connections: $(Get-Content -LiteralPath $serverError -Raw)"
    }
    Start-Sleep -Milliseconds 250
  }
  if (-not $ready) { throw 'Temporary PostgreSQL did not become ready on its isolated loopback port.' }

  Write-Output "Applying Supabase role shims and migration 023 to the isolated cluster on 127.0.0.1:$port."
  Invoke-LocalPsql $database @('-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $PSScriptRoot 'postgres-ml8b-bootstrap.sql')) | Out-Null
  Invoke-LocalPsql $database @('-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $root 'supabase\migrations\023_agmarknet_market_price_observations.sql')) | Out-Null
  Write-Output 'Migration 023 executed successfully; running concurrent connection checks.'

  # Race two independent psql processes against an empty lease slot.
  $ownerA = '40000000-0000-4000-8000-000000000004'
  $ownerB = '50000000-0000-4000-8000-000000000005'
  $raceA = Join-Path $tempRoot 'race-a.sql'
  $raceB = Join-Path $tempRoot 'race-b.sql'
  @("BEGIN;", "SELECT pg_catalog.pg_sleep(0.25);", "SELECT public.acquire_market_price_sync_lease('$ownerA', 30);", "COMMIT;") | Set-Content -LiteralPath $raceA -Encoding ascii
  @("BEGIN;", "SELECT pg_catalog.pg_sleep(0.25);", "SELECT public.acquire_market_price_sync_lease('$ownerB', 30);", "COMMIT;") | Set-Content -LiteralPath $raceB -Encoding ascii
  $outA = Join-Path $tempRoot 'race-a.out'
  $errA = Join-Path $tempRoot 'race-a.err'
  $outB = Join-Path $tempRoot 'race-b.out'
  $errB = Join-Path $tempRoot 'race-b.err'
  $psqlArgsA = @('-X', '-A', '-t', '-h', $hostName, '-p', "$port", '-U', 'postgres', '-d', $database, '-v', 'ON_ERROR_STOP=1', '-f', $raceA)
  $psqlArgsB = @('-X', '-A', '-t', '-h', $hostName, '-p', "$port", '-U', 'postgres', '-d', $database, '-v', 'ON_ERROR_STOP=1', '-f', $raceB)
  $processA = Start-Process -FilePath $psql -ArgumentList $psqlArgsA -PassThru -WindowStyle Hidden -RedirectStandardOutput $outA -RedirectStandardError $errA
  $processB = Start-Process -FilePath $psql -ArgumentList $psqlArgsB -PassThru -WindowStyle Hidden -RedirectStandardOutput $outB -RedirectStandardError $errB
  $processA.WaitForExit()
  $processB.WaitForExit()
  $processA.Refresh()
  $processB.Refresh()
  $raceErrorA = Get-Content -LiteralPath $errA -Raw
  $raceErrorB = Get-Content -LiteralPath $errB -Raw
  if ($raceErrorA -or $raceErrorB) {
    throw "Concurrent lease psql sessions failed: OUT-A=$(Get-Content -LiteralPath $outA -Raw) ERR-A=$raceErrorA OUT-B=$(Get-Content -LiteralPath $outB -Raw) ERR-B=$raceErrorB"
  }
  $resultsA = Get-Content -LiteralPath $outA | Where-Object { $_ -match '^(t|f)$' }
  $resultsB = Get-Content -LiteralPath $outB | Where-Object { $_ -match '^(t|f)$' }
  $raceResults = @($resultsA) + @($resultsB)
  $hasCompleteOutputA = (Get-Content -LiteralPath $outA -Raw) -match 'BEGIN[\s\S]*COMMIT'
  $hasCompleteOutputB = (Get-Content -LiteralPath $outB -Raw) -match 'BEGIN[\s\S]*COMMIT'
  $trueCount = @($raceResults | Where-Object { $_ -eq 't' }).Count
  $falseCount = @($raceResults | Where-Object { $_ -eq 'f' }).Count
  if (-not $hasCompleteOutputA -or -not $hasCompleteOutputB -or $trueCount -ne 1 -or $falseCount -ne 1) {
    throw "Concurrent acquisition did not produce exactly one winner and one rejection: $($raceResults -join ',')"
  }
  $winner = if ($resultsA -contains 't') { $ownerA } else { $ownerB }
  Invoke-LocalPsql $database @('-v', 'ON_ERROR_STOP=1', '-c', "SELECT public.release_market_price_sync_lease('$winner');") | Out-Null
  $concurrencyChecks++
  Write-Output 'PASS: simultaneous acquisition on separate PostgreSQL connections produced one lease owner and one rejection.'

  $assertionOutput = Invoke-LocalPsql $database @('-A', '-t', '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $PSScriptRoot 'postgres-ml8b-assertions.sql'))
  $assertionText = $assertionOutput | Out-String
  $countMatch = [regex]::Match($assertionText, 'SQL_ASSERTION_COUNT=(\d+)')
  if (-not $countMatch.Success) { throw 'The SQL assertion file did not report its assertion count.' }
  $sqlAssertions = [int]$countMatch.Groups[1].Value

  $unauthorizedSql = "SELECT public.acquire_market_price_sync_lease('60000000-0000-4000-8000-000000000006', 30);"
  Assert-RoleCommandDenied 'anon' $unauthorizedSql
  Assert-RoleCommandDenied 'authenticated' $unauthorizedSql
  Assert-RoleCommandDenied 'anon' "SELECT * FROM public.ingest_market_price_observations('60000000-0000-4000-8000-000000000006', '[]'::jsonb);"
  Assert-RoleCommandDenied 'authenticated' "SELECT public.finalize_market_price_sync_run('60000000-0000-4000-8000-000000000006', '70000000-0000-4000-8000-000000000007', 'failed', '{}'::jsonb, NULL);"
  Assert-RoleCommandDenied 'service_role' "INSERT INTO public.market_price_sync_runs (owner_id, source, commodity, status) VALUES ('60000000-0000-4000-8000-000000000006', 'test', 'Tomato', 'running');"
  Assert-RoleCommandDenied 'service_role' "UPDATE public.market_price_sync_runs SET status = 'failed';"
  Write-Output 'PASS: 6 actual prohibited role operations were rejected by PostgreSQL.'

  $authorizedRpc = Invoke-LocalPsql $database @('-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', "SET ROLE service_role; SELECT public.acquire_market_price_sync_lease('80000000-0000-4000-8000-000000000008', 30); SELECT public.release_market_price_sync_lease('80000000-0000-4000-8000-000000000008');")
  $authorizedResults = @($authorizedRpc | Where-Object { "$_" -match '^(t|f)$' })
  if ($authorizedResults.Count -ne 2 -or $authorizedResults[0] -ne 't' -or $authorizedResults[1] -ne 't') {
    throw "service_role could not execute authorized lease RPCs: $($authorizedRpc | Out-String)"
  }

  $authenticatedRead = Invoke-LocalPsql $database @('-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', 'SET ROLE authenticated; SELECT count(*) FROM public.agricultural_market_price_observations;')
  if (($authenticatedRead | Where-Object { "$_" -match '^\d+$' } | Select-Object -Last 1) -ne '2') {
    throw 'Authenticated role did not read observation rows allowed by RLS.'
  }
  Assert-RoleCommandDenied 'anon' 'SELECT count(*) FROM public.agricultural_market_price_observations;'
  Assert-RoleCommandDenied 'service_role' 'SELECT count(*) FROM public.agricultural_market_price_observations;'

  Write-Output "PASS: PostgreSQL 17.12 migration and validation completed; SQL assertions=$sqlAssertions, separate-connection concurrency checks=$concurrencyChecks, actual permission denials=$permissionChecks."
  Write-Output "Temporary database: $database on 127.0.0.1:$port (isolated cluster)."
}
finally {
  if ($started) {
    $stopOutput = Join-Path $tempRoot 'pg-stop.out'
    $stopError = Join-Path $tempRoot 'pg-stop.err'
    $stopProcess = Start-Process -FilePath $pgCtl -ArgumentList @('-D', $dataDirectory, '-m', 'fast', '-w', 'stop') -PassThru -WindowStyle Hidden -RedirectStandardOutput $stopOutput -RedirectStandardError $stopError
    $stopProcess.WaitForExit()
    $stopProcess.Refresh()
    & $pgIsReady -h $hostName -p $port -U postgres *> $null
    if ($LASTEXITCODE -eq 0) { Write-Warning "Temporary PostgreSQL may still be running: $(Get-Content -LiteralPath $stopOutput -Raw) $(Get-Content -LiteralPath $stopError -Raw)" }
  }
  $tempPrefix = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
  $resolvedTempRoot = [System.IO.Path]::GetFullPath($tempRoot)
  $leaf = [System.IO.Path]::GetFileName($resolvedTempRoot)
  if (($resolvedTempRoot.StartsWith($tempPrefix, [System.StringComparison]::OrdinalIgnoreCase)) -and
    ($leaf.StartsWith('agribridge-ml8b-', [System.StringComparison]::OrdinalIgnoreCase))) {
    Remove-Item -LiteralPath $resolvedTempRoot -Recurse -Force -ErrorAction SilentlyContinue
  } else {
    Write-Warning "Refusing cleanup because the temporary target did not pass path checks: $resolvedTempRoot"
  }
}
