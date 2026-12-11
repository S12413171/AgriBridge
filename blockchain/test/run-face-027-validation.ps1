param(
  [string]$PostgresBin = 'D:\postgresql-17.12-2-windows-x64-binaries\pgsql\bin',
  [int]$Port = 55427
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
foreach ($binary in @($psql, $initdb, $pgCtl, $postgres, $pgIsReady)) {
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

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('agribridge-face027-' + [guid]::NewGuid().ToString('N'))
$dataDirectory = Join-Path $tempRoot 'cluster'
$database = 'postgres'
$started = $false
$allowCleanup = $false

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

function Assert-RoleDenied {
  param([string]$Role, [string]$Sql)
  $previousErrorPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $output = & $psql -X -h $hostName -p $Port -U postgres -d $database -v ON_ERROR_STOP=1 -c "SET ROLE $Role; $Sql" 2>&1
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorPreference
  if ($exitCode -eq 0) { throw "$Role unexpectedly executed prohibited SQL: $Sql" }
  if (($output | Out-String) -notmatch 'permission denied|violates row-level security policy') {
    throw "Expected PostgreSQL permission/RLS denial for $Role, got: $(($output | Out-String).Trim())"
  }
}

try {
  New-Item -ItemType Directory -Path $tempRoot | Out-Null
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
  $ready = $false
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    & $pgIsReady -h $hostName -p $Port -U postgres *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    if ($serverProcess.HasExited) {
      throw "Temporary PostgreSQL exited before accepting connections: $(Get-Content -LiteralPath $serverError -Raw)"
    }
    Start-Sleep -Milliseconds 250
  }
  if (-not $ready) { throw 'Temporary PostgreSQL did not accept loopback connections.' }

  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $PSScriptRoot 'postgres-b2-bootstrap.sql')) | Out-Null
  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-c', 'CREATE TABLE public.users (id UUID PRIMARY KEY, email TEXT UNIQUE);') | Out-Null
  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $root 'supabase\migrations\027_experimental_face_verification.sql')) | Out-Null
  Write-Output 'PASS: migration 027 executed on isolated PostgreSQL 17.12.'

  $assertionOutput = Invoke-LocalPsql @('-A', '-t', '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $PSScriptRoot 'face-027-assertions.sql'))
  $assertionText = $assertionOutput | Out-String
  $countMatch = [regex]::Match($assertionText, 'SQL_ASSERTION_COUNT=(\d+)')
  if (-not $countMatch.Success) { throw 'FACE-027 assertions did not report a count.' }
  $assertionCount = [int]$countMatch.Groups[1].Value
  if ($assertionText -match 'FAIL:') { throw "FACE-027 assertions reported a failure: $assertionText" }

  Assert-RoleDenied 'anon' 'SELECT * FROM public.face_verification_templates;'
  Assert-RoleDenied 'authenticated' 'SELECT * FROM public.face_verification_challenges;'
  Assert-RoleDenied 'anon' "SELECT public.issue_face_verification_challenge('10000000-0000-4000-8000-000000000001','verify',repeat('a',64),repeat('b',64),jsonb_build_array('center','turn_left','turn_right'),clock_timestamp()+interval '2 minutes',clock_timestamp()-interval '10 minutes');"
  Assert-RoleDenied 'authenticated' "SELECT public.consume_face_verification_challenge(repeat('a',64),'10000000-0000-4000-8000-000000000001',repeat('b',64),'verify',clock_timestamp());"

  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-c', "INSERT INTO public.users(id,email) VALUES ('30000000-0000-4000-8000-000000000003','race@example.test');") | Out-Null
  $raceFiles = @()
  $raceProcesses = @()
  for ($index = 0; $index -lt 10; $index++) {
    $raceFile = Join-Path $tempRoot "race-$index.sql"
    $hash = $index.ToString('X').PadLeft(64, '0')
    @(
      'DO $race$',
      'BEGIN',
      '  BEGIN',
      "    PERFORM public.issue_face_verification_challenge('30000000-0000-4000-8000-000000000003','verify','$hash',repeat('b',64),jsonb_build_array('center','turn_left','turn_right'),clock_timestamp()+interval '2 minutes',clock_timestamp()-interval '10 minutes');",
      "    RAISE NOTICE 'issued';",
      '  EXCEPTION WHEN raise_exception THEN',
      "    IF SQLERRM = 'FACE_CHALLENGE_RATE_LIMITED' THEN RAISE NOTICE 'rejected'; ELSE RAISE; END IF;",
      '  END;',
      'END;',
      '$race$;'
    ) | Set-Content -LiteralPath $raceFile -Encoding ascii
    $raceFiles += $raceFile
    $out = Join-Path $tempRoot "race-$index.out"
    $err = Join-Path $tempRoot "race-$index.err"
    $args = @('-X', '-h', $hostName, '-p', "$Port", '-U', 'postgres', '-d', $database, '-v', 'ON_ERROR_STOP=1', '-f', $raceFile)
    $raceProcesses += Start-Process -FilePath $psql -ArgumentList $args -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $out -RedirectStandardError $err
  }
  foreach ($process in $raceProcesses) { $process.WaitForExit() }
  $issued = 0
  $rejected = 0
  for ($index = 0; $index -lt 10; $index++) {
    $raceError = Get-Content -LiteralPath (Join-Path $tempRoot "race-$index.err") -Raw
    if ($raceError -match 'ERROR') {
      throw "Concurrent challenge issuance failed for process ${index}: $raceError"
    }
    $output = (Get-Content -LiteralPath (Join-Path $tempRoot "race-$index.out") -Raw) +
      (Get-Content -LiteralPath (Join-Path $tempRoot "race-$index.err") -Raw)
    if ($output -match 'issued') { $issued++ }
    if ($output -match 'rejected') { $rejected++ }
  }
  if ($issued -ne 5 -or $rejected -ne 5) {
    throw "Concurrent challenge issuance expected 5 issued and 5 rejected; got $issued/$rejected."
  }
  Write-Output 'PASS: concurrent challenge issuance produced exactly five winners and five rate-limit rejections.'

  $challengeHash = '9' * 64
  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-c', "INSERT INTO public.users(id,email) VALUES ('40000000-0000-4000-8000-000000000004','consume@example.test');") | Out-Null
  Invoke-LocalPsql @('-v', 'ON_ERROR_STOP=1', '-c', "SET ROLE service_role; SELECT public.issue_face_verification_challenge('40000000-0000-4000-8000-000000000004','verify','$challengeHash',repeat('d',64),jsonb_build_array('center','turn_left','turn_right'),clock_timestamp()+interval '2 minutes',clock_timestamp()-interval '10 minutes');") | Out-Null
  $consumeFiles = @()
  $consumeProcesses = @()
  for ($index = 0; $index -lt 2; $index++) {
    $consumeFile = Join-Path $tempRoot "consume-$index.sql"
    @(
      "SET ROLE service_role;",
      "SELECT count(*) FROM public.consume_face_verification_challenge('$challengeHash','40000000-0000-4000-8000-000000000004',repeat('d',64),'verify',clock_timestamp());"
    ) | Set-Content -LiteralPath $consumeFile -Encoding ascii
    $consumeFiles += $consumeFile
    $out = Join-Path $tempRoot "consume-$index.out"
    $err = Join-Path $tempRoot "consume-$index.err"
    $args = @('-X', '-A', '-t', '-h', $hostName, '-p', "$Port", '-U', 'postgres', '-d', $database, '-v', 'ON_ERROR_STOP=1', '-f', $consumeFile)
    $consumeProcesses += Start-Process -FilePath $psql -ArgumentList $args -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $out -RedirectStandardError $err
  }
  foreach ($process in $consumeProcesses) { $process.WaitForExit() }
  $consumeCounts = @()
  for ($index = 0; $index -lt 2; $index++) {
    $consumeError = Get-Content -LiteralPath (Join-Path $tempRoot "consume-$index.err") -Raw
    if ($consumeError -match 'ERROR') {
      throw "Concurrent challenge consumption failed for process ${index}: $consumeError"
    }
    $consumeCounts += @((Get-Content -LiteralPath (Join-Path $tempRoot "consume-$index.out") -Raw) -split '\r?\n' |
      Where-Object { $_ -match '^\d+$' } |
      ForEach-Object { $_.Trim() })
  }
  if (@($consumeCounts | Where-Object { $_ -eq '1' }).Count -ne 1 -or
      @($consumeCounts | Where-Object { $_ -eq '0' }).Count -ne 1) {
    throw "Concurrent challenge consumption did not produce exactly one winner: $($consumeCounts -join ',')"
  }
  Write-Output 'PASS: concurrent challenge consumption produced exactly one winner and one replay rejection.'

  Write-Output "PASS: migration 027 validation completed; SQL assertions=$assertionCount; role denials=4."
}
finally {
  if ($started) {
    & $pgCtl -D $dataDirectory -m fast -w stop *> $null
    & $pgIsReady -h $hostName -p $Port -U postgres *> $null
    if ($LASTEXITCODE -ne 0) { $allowCleanup = $true }
  }
  $tempPrefix = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
  $resolvedTempRoot = [System.IO.Path]::GetFullPath($tempRoot)
  $leaf = [System.IO.Path]::GetFileName($resolvedTempRoot)
  if ($allowCleanup -and $resolvedTempRoot.StartsWith($tempPrefix, [StringComparison]::OrdinalIgnoreCase) -and
      $leaf.StartsWith('agribridge-face027-', [StringComparison]::OrdinalIgnoreCase)) {
    Remove-Item -LiteralPath $resolvedTempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
