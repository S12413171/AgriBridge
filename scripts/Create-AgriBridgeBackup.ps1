param(
    [Parameter(Mandatory = $true)]
    [string]$Destination,

    [switch]$IncludeGit,
    [switch]$IncludeRestricted,
    [switch]$IncludeExternalResearch,

    [string]$GpgRecipient,
    [ValidateSet("source", "full")]
    [string]$Mode = "source"
)

$ErrorActionPreference = "Stop"

$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$research = "D:\AgriBridge-ML"
$archive = "D:\AgriBridge-Archive\PreDeployment-Cleanup"
$destination = [System.IO.Path]::GetFullPath($Destination)
$runId = Get-Date -Format "yyyyMMdd-HHmmss"
$runRoot = Join-Path $destination ("AgriBridge-Backup-" + $runId)
$ordinaryRoot = Join-Path $runRoot "ordinary"
$restrictedRoot = Join-Path $runRoot "restricted"
$manifestDir = Join-Path $runRoot "manifests"
$ordinaryRepo = Join-Path $ordinaryRoot "AgriBridge"

New-Item -ItemType Directory -Force -Path $ordinaryRepo, $restrictedRoot, $manifestDir | Out-Null

$excludedDirs = @(
    ".git", "node_modules", ".next", "out", "build", ".venv", "venv",
    ".pytest_cache", "__pycache__", ".turbo", "coverage", "dist"
)

function Copy-RepositorySource {
    param([string]$Source, [string]$Target)

    $arguments = @(
        $Source,
        $Target,
        "/E",
        "/COPY:DAT",
        "/R:2",
        "/W:1",
        "/XJ",
        "/NFL",
        "/NDL",
        "/NP"
    )
    foreach ($directory in $excludedDirs) {
        $arguments += "/XD"
        $arguments += $directory
    }
    $arguments += "/XF"
    $arguments += ".env"
    $arguments += ".env.local"
    $arguments += "*.key"
    $arguments += "*.p12"
    $arguments += "*.pfx"

    & robocopy.exe @arguments
    if ($LASTEXITCODE -gt 7) {
        throw "Repository copy failed."
    }
}

function Write-ShaInventory {
    param([string]$Root, [string]$OutputJson, [string]$OutputCsv)

    $rows = foreach ($file in Get-ChildItem -LiteralPath $Root -Recurse -Force -File) {
        $hash = Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256
        [pscustomobject]@{
            relative_path = $file.FullName.Substring($Root.Length).TrimStart('\', '/')
            sha256 = $hash.Hash.ToLowerInvariant()
            size_bytes = $file.Length
        }
    }

    $rows | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $OutputJson -Encoding UTF8
    $rows | Export-Csv -LiteralPath $OutputCsv -NoTypeInformation -Encoding UTF8
}

Copy-RepositorySource -Source $repo -Target $ordinaryRepo

if ($IncludeGit) {
    $gitTarget = Join-Path $ordinaryRepo ".git"
    New-Item -ItemType Directory -Force -Path $gitTarget | Out-Null
    & robocopy.exe $repo\.git $gitTarget /E /COPY:DAT /R:2 /W:1 /NFL /NDL /NP
    if ($LASTEXITCODE -gt 7) {
        throw ".git copy failed."
    }
}

$archiveTarget = Join-Path $ordinaryRoot "PreDeployment-Cleanup"
if (Test-Path -LiteralPath $archive) {
    New-Item -ItemType Directory -Force -Path $archiveTarget | Out-Null
    & robocopy.exe $archive $archiveTarget /E /COPY:DAT /R:2 /W:1 /NFL /NDL /NP
    if ($LASTEXITCODE -gt 7) {
        throw "Archive copy failed."
    }
}

if ($IncludeExternalResearch) {
    $researchSourceTarget = Join-Path $ordinaryRoot "AgriBridge-ML-source"
    New-Item -ItemType Directory -Force -Path $researchSourceTarget | Out-Null
    & robocopy.exe $research $researchSourceTarget /E /COPY:DAT /R:2 /W:1 /NFL /NDL /NP `
        /XD ".venv" "__pycache__" ".pytest_cache" "data" "models" "notebooks" "figures"
    if ($LASTEXITCODE -gt 7) {
        throw "External research source copy failed."
    }
}

if ($IncludeRestricted) {
    $restrictedProject = Join-Path $restrictedRoot "project"
    New-Item -ItemType Directory -Force -Path $restrictedProject | Out-Null

    foreach ($name in @(".env.local", ".env")) {
        $source = Join-Path $repo $name
        if (Test-Path -LiteralPath $source) {
            Copy-Item -LiteralPath $source -Destination $restrictedProject -Force
        }
    }

    foreach ($relative in @(
        "models\price-forecast",
        "models\vegqual",
        "models\buffalo_l",
        "models\face_landmarker.task"
    )) {
        $source = Join-Path $repo $relative
        if (Test-Path -LiteralPath $source) {
            $destinationPath = Join-Path $restrictedProject $relative
            New-Item -ItemType Directory -Force -Path (Split-Path $destinationPath) | Out-Null
            if ((Get-Item $source).PSIsContainer) {
                & robocopy.exe $source $destinationPath /E /COPY:DAT /R:2 /W:1 /NFL /NDL /NP
            } else {
                Copy-Item -LiteralPath $source -Destination $destinationPath -Force
            }
        }
    }

    if ($IncludeExternalResearch -and (Test-Path -LiteralPath $research)) {
        $restrictedResearch = Join-Path $restrictedRoot "AgriBridge-ML-restricted"
        New-Item -ItemType Directory -Force -Path $restrictedResearch | Out-Null
        & robocopy.exe $research $restrictedResearch /E /COPY:DAT /R:2 /W:1 /NFL /NDL /NP `
            /XD ".venv" "__pycache__" ".pytest_cache" "reports" "scripts" "notebooks" "figures"
        if ($LASTEXITCODE -gt 7) {
            throw "Restricted research copy failed."
        }
    }
}

$ordinaryArchive = Join-Path $runRoot "AgriBridge-ordinary.zip"
Compress-Archive -Path (Join-Path $ordinaryRoot "*") -DestinationPath $ordinaryArchive -CompressionLevel Optimal

$ordinaryInventoryJson = Join-Path $manifestDir "ordinary-inventory.json"
$ordinaryInventoryCsv = Join-Path $manifestDir "ordinary-inventory.csv"
Write-ShaInventory -Root $ordinaryRoot -OutputJson $ordinaryInventoryJson -OutputCsv $ordinaryInventoryCsv

$restrictedArchive = $null
if ($IncludeRestricted) {
    $restrictedArchive = Join-Path $runRoot "AgriBridge-restricted.zip"
    Compress-Archive -Path (Join-Path $restrictedRoot "*") -DestinationPath $restrictedArchive -CompressionLevel Optimal

    $restrictedInventoryJson = Join-Path $manifestDir "restricted-inventory.json"
    $restrictedInventoryCsv = Join-Path $manifestDir "restricted-inventory.csv"
    Write-ShaInventory -Root $restrictedRoot -OutputJson $restrictedInventoryJson -OutputCsv $restrictedInventoryCsv

    if ($GpgRecipient) {
        $gpg = Get-Command gpg -ErrorAction SilentlyContinue
        if (-not $gpg) {
            throw "GPG is unavailable. Install GPG or omit -GpgRecipient and copy the restricted archive to owner-controlled encrypted storage."
        }
        $encrypted = $restrictedArchive + ".gpg"
        & gpg --batch --yes --trust-model always --recipient $GpgRecipient --output $encrypted --encrypt $restrictedArchive
        if ($LASTEXITCODE -ne 0) {
            throw "Restricted archive encryption failed."
        }
        Remove-Item -LiteralPath $restrictedArchive -Force
        $restrictedArchive = $encrypted
    }
}

$summary = [ordered]@{
    run_id = $runId
    created_at = (Get-Date).ToUniversalTime().ToString("o")
    repository = $repo
    destination = $runRoot
    included_git = [bool]$IncludeGit
    included_restricted = [bool]$IncludeRestricted
    included_external_research = [bool]$IncludeExternalResearch
    restricted_encrypted = [bool]$GpgRecipient
    ordinary_archive = $ordinaryArchive
    restricted_archive = $restrictedArchive
}
$summary | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $manifestDir "backup-summary.json") -Encoding UTF8

$verification = [ordered]@{
    ordinary_archive_sha256 = (Get-FileHash -LiteralPath $ordinaryArchive -Algorithm SHA256).Hash.ToLowerInvariant()
    ordinary_archive_size_bytes = (Get-Item -LiteralPath $ordinaryArchive).Length
    restricted_archive_sha256 = if ($restrictedArchive) { (Get-FileHash -LiteralPath $restrictedArchive -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
    restricted_archive_size_bytes = if ($restrictedArchive) { (Get-Item -LiteralPath $restrictedArchive).Length } else { $null }
}
$verification | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $manifestDir "backup-verification.json") -Encoding UTF8

Write-Output "Backup created: $runRoot"
Write-Output "Ordinary archive: $ordinaryArchive"
if ($restrictedArchive) {
    Write-Output "Restricted archive: $restrictedArchive"
}
