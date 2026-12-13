# Start the Smartboss mock in Docker, reusing the n8n webhook secret from D:\n8n\.env (value is never printed)
param([string]$N8nEnv = "D:\n8n\.env")
Set-Location $PSScriptRoot
$dockerArgs = @("compose")
if (Test-Path $N8nEnv) { $dockerArgs += @("--env-file", $N8nEnv) } else { Write-Warning "$N8nEnv not found: webhooks will be unsigned and n8n will reject them" }
$dockerArgs += @("up", "-d", "--build")
docker @dockerArgs
if ($LASTEXITCODE -eq 0) { Write-Host "Smartboss mock: http://localhost:8090" }
