if ($env:NODE_ENV -eq "production" -or $env:DUKAANMITRA_CLIENT_MODE -eq "desktop") {
    Write-Host "[BLOCKED] start.ps1 is a LOCAL DEVELOPER launcher and must not spawn local microservices on end-user machines." -ForegroundColor Red
    Write-Host "Use the DukaanMitra Desktop Shell instead: npm run desktop:shell" -ForegroundColor Yellow
    exit 1
}
Write-Host "[LOCAL DEV ONLY] Starting DukaanMitra-OS local development microservices..." -ForegroundColor Cyan
Set-Location -Path $PSScriptRoot
node scripts/start-dev.js @args
