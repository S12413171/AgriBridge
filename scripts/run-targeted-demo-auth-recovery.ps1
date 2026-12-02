$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

Push-Location $projectRoot
$securePassword = $null
$passwordPointer = [IntPtr]::Zero
try {
    $approval = Read-Host 'Type RECOVER ONLY FARMER2 FARMER3 BUYER2 to confirm the approved three-account recovery'
    if ($approval -cne 'RECOVER ONLY FARMER2 FARMER3 BUYER2') {
        throw 'Confirmation did not match; no passwords were changed.'
    }

    $securePassword = Read-Host 'Enter a new demo password (minimum 12 characters; keep it in your password manager)' -AsSecureString
    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    if ($plainPassword.Length -lt 12) {
        throw 'Password must be at least 12 characters; no passwords were changed.'
    }

    $env:AGRIBRIDGE_TARGETED_RECOVERY_PASSWORD = $plainPassword
    & node --env-file=.env.local scripts/recover-demo-auth-passwords.mjs --approve-targeted-recovery
    if ($LASTEXITCODE -ne 0) {
        throw "Targeted recovery verification failed with exit code $LASTEXITCODE."
    }
}
finally {
    Remove-Item Env:AGRIBRIDGE_TARGETED_RECOVERY_PASSWORD -ErrorAction SilentlyContinue
    if ($passwordPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    }
    $plainPassword = $null
    $securePassword = $null
    Pop-Location
}
