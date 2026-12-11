param(
    [ValidateRange(60, 604800)]
    [int]$ExpiresInSeconds = 86400
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$envFile = Join-Path $repoRoot '.env.local'
$secretFile = Join-Path $env:TEMP 'face-auth-model-artifact-urls'
$temporarySecretFile = Join-Path $env:TEMP ("face-auth-model-artifact-urls." + [Guid]::NewGuid().ToString('N') + '.tmp')

function Read-LocalEnvValue {
    param(
        [string[]]$Lines,
        [string]$Name
    )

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
    if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
        throw 'Repository .env.local was not found.'
    }

    $envLines = Get-Content -LiteralPath $envFile
    $supabaseUrl = Read-LocalEnvValue -Lines $envLines -Name 'NEXT_PUBLIC_SUPABASE_URL'
    $serviceRoleKey = Read-LocalEnvValue -Lines $envLines -Name 'SUPABASE_SERVICE_ROLE_KEY'
    if ([string]::IsNullOrWhiteSpace($supabaseUrl) -or [string]::IsNullOrWhiteSpace($serviceRoleKey)) {
        throw 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required in .env.local.'
    }

    $baseUri = [Uri]$supabaseUrl.TrimEnd('/')
    if ($baseUri.Scheme -ne 'https' -or -not $baseUri.Host) {
        throw 'SUPABASE_URL must be an HTTPS URL.'
    }

    $partNames = @(
        'buffalo_l_models.part01',
        'buffalo_l_models.part02',
        'buffalo_l_models.part03',
        'buffalo_l_models.part04',
        'buffalo_l_models.part05'
    )
    $urls = [System.Collections.Generic.List[string]]::new()
    foreach ($partName in $partNames) {
        $encodedName = [Uri]::EscapeDataString($partName)
        $requestUri = [Uri]::new($baseUri, "/storage/v1/object/sign/model-artifacts/$encodedName")
        $body = @{ expiresIn = $ExpiresInSeconds } | ConvertTo-Json -Compress
        $response = Invoke-RestMethod -Method Post -Uri $requestUri -Headers @{
            apikey = $serviceRoleKey
            Authorization = "Bearer $serviceRoleKey"
        } -ContentType 'application/json' -Body $body

        $signedPath = [string]$response.signedURL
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
        $urls.Add($signedUri.AbsoluteUri)
    }

    [System.IO.File]::WriteAllText($temporarySecretFile, '')
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    & icacls.exe $temporarySecretFile /inheritance:r /grant:r "$($currentUser):(R,W)" *> $null
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not restrict permissions on the local secret file.'
    }

    [System.IO.File]::WriteAllLines($temporarySecretFile, $urls.ToArray(), [System.Text.Encoding]::ASCII)
    Move-Item -LiteralPath $temporarySecretFile -Destination $secretFile -Force
    Write-Output "Five signed URLs saved to $secretFile (expires in $ExpiresInSeconds seconds)."
} catch {
    if (Test-Path -LiteralPath $temporarySecretFile) {
        Remove-Item -LiteralPath $temporarySecretFile -Force -ErrorAction SilentlyContinue
    }
    throw 'Could not create the local multipart model-artifact secret. Check .env.local, private bucket access, and local permissions.'
}

