param(
    [switch]$ConfirmHistoricalDatasetRedistributionAuthorized,
    [ValidateRange(60, 604800)]
    [int]$ExpiresInSeconds = 86400
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$envFile = Join-Path $repoRoot '.env.local'
$secretFile = Join-Path $env:TEMP 'price-forecast-artifact-url'
$temporarySecretFile = Join-Path $env:TEMP ("price-forecast-artifact-url." + [Guid]::NewGuid().ToString('N') + '.tmp')
$archiveFile = Join-Path $env:TEMP ("price-forecast-artifacts." + [Guid]::NewGuid().ToString('N') + '.zip')

function Read-LocalEnvValue {
    param([string[]]$Lines, [string]$Name)

    foreach ($line in $Lines) {
        if ($line -match ('^\s*' + [Regex]::Escape($Name) + '\s*=\s*(.*?)\s*$')) {
            $value = $Matches[1].Trim()
            if ($value.Length -ge 2 -and
                (($value.StartsWith('"') -and $value.EndsWith('"')) -or
                 ($value.StartsWith("'") -and $value.EndsWith("'")))) {
                return $value.Substring(1, $value.Length - 2)
            }
            return $value
        }
    }
    return $null
}

try {
    if (-not $ConfirmHistoricalDatasetRedistributionAuthorized) {
        throw 'Historical dataset redistribution has not been confirmed.'
    }
    if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
        throw 'Repository .env.local was not found.'
    }

    $envLines = Get-Content -LiteralPath $envFile
    $supabaseUrl = Read-LocalEnvValue -Lines $envLines -Name 'NEXT_PUBLIC_SUPABASE_URL'
    $serviceRoleKey = Read-LocalEnvValue -Lines $envLines -Name 'SUPABASE_SERVICE_ROLE_KEY'
    if ([string]::IsNullOrWhiteSpace($supabaseUrl) -or [string]::IsNullOrWhiteSpace($serviceRoleKey)) {
        throw 'Supabase project credentials are missing.'
    }
    $baseUri = [Uri]$supabaseUrl.TrimEnd('/')
    if ($baseUri.Scheme -ne 'https' -or -not $baseUri.Host) {
        throw 'Supabase URL must use HTTPS.'
    }

    $bundleScript = Join-Path $PSScriptRoot '..\artifact_bundle.py'
    $models = Join-Path $repoRoot 'models\price-forecast'
    $historical = 'D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet'
    & python $bundleScript package --model-dir $models --historical-path $historical --output $archiveFile
    if ($LASTEXITCODE -ne 0) {
        throw 'Artifact bundle verification failed.'
    }

    $objectPath = 'price-forecast/forecast-artifacts.zip'
    $encodedPath = ($objectPath -split '/' | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/'
    $bucketUri = [Uri]::new($baseUri, '/storage/v1/bucket/model-artifacts')
    $bucket = Invoke-RestMethod -Method Get -Uri $bucketUri -Headers @{
        apikey = $serviceRoleKey
        Authorization = "Bearer $serviceRoleKey"
    }
    if ($bucket.public -ne $false) {
        throw 'The target Storage bucket must be private.'
    }

    $objectUri = [Uri]::new($baseUri, "/storage/v1/object/model-artifacts/$encodedPath")
    Invoke-WebRequest -Method Post -Uri $objectUri -InFile $archiveFile -Headers @{
        apikey = $serviceRoleKey
        Authorization = "Bearer $serviceRoleKey"
        'x-upsert' = 'true'
    } -ContentType 'application/zip' -UseBasicParsing | Out-Null

    $signUri = [Uri]::new($baseUri, "/storage/v1/object/sign/model-artifacts/$encodedPath")
    $body = @{ expiresIn = $ExpiresInSeconds } | ConvertTo-Json -Compress
    $signedResponse = Invoke-RestMethod -Method Post -Uri $signUri -Headers @{
        apikey = $serviceRoleKey
        Authorization = "Bearer $serviceRoleKey"
    } -ContentType 'application/json' -Body $body

    $signedPath = [string]$signedResponse.signedURL
    if ([string]::IsNullOrWhiteSpace($signedPath)) {
        throw 'Supabase did not return a signed URL.'
    }
    if ($signedPath -match '^https://') {
        $signedUri = [Uri]$signedPath
    } elseif ($signedPath.StartsWith('/storage/v1/')) {
        $signedUri = [Uri]::new($baseUri, $signedPath)
    } elseif ($signedPath.StartsWith('/object/')) {
        $signedUri = [Uri]::new($baseUri, "/storage/v1$signedPath")
    } else {
        throw 'Supabase returned an unexpected signed URL path.'
    }
    if ($signedUri.Scheme -ne 'https' -or $signedUri.Host -ne $baseUri.Host) {
        throw 'Supabase returned a signed URL for an unexpected host.'
    }

    [System.IO.File]::WriteAllText($temporarySecretFile, '')
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    & icacls.exe $temporarySecretFile /inheritance:r /grant:r "$($currentUser):(R,W)" *> $null
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not restrict permissions on the local secret file.'
    }
    [System.IO.File]::WriteAllText($temporarySecretFile, $signedUri.AbsoluteUri, [System.Text.Encoding]::ASCII)
    Move-Item -LiteralPath $temporarySecretFile -Destination $secretFile -Force
    Write-Output "Manifest-verified bundle uploaded to the private bucket. BuildKit secret saved to $secretFile; expires in $ExpiresInSeconds seconds."
} catch {
    if (Test-Path -LiteralPath $temporarySecretFile) {
        Remove-Item -LiteralPath $temporarySecretFile -Force -ErrorAction SilentlyContinue
    }
    throw 'Price-forecast artifact deployment failed. Check authorization, local artifacts, .env.local, and private bucket access.'
} finally {
    if (Test-Path -LiteralPath $archiveFile) {
        Remove-Item -LiteralPath $archiveFile -Force -ErrorAction SilentlyContinue
    }
}
