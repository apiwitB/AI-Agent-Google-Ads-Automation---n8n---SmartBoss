# เริ่ม workflows 2.1 (Postgres + หน้าเว็บ) ใน Docker
# - ครั้งแรกสร้าง .env พร้อมรหัส Postgres แบบสุ่ม (ไม่พิมพ์ค่าออกมา)
# - อ่าน SMARTBOSS_WEBHOOK_SECRET จาก D:\n8n\.env ตัวเดียวกับที่ n8n ใช้ตรวจลายเซ็น
param([string]$N8nEnv = "D:\n8n\.env")
Set-Location $PSScriptRoot
if (-not (Test-Path ".env")) {
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $pw = -join ($bytes | ForEach-Object { $_.ToString("x2") })
  "POSTGRES_PASSWORD=$pw" | Out-File -Encoding ascii ".env"
  Write-Host "created .env (random POSTGRES_PASSWORD)"
}
if (-not (docker network ls --format "{{.Name}}" | Select-String -SimpleMatch -Quiet "n8n_default")) {
  Write-Warning "network n8n_default not found: start n8n (D:\n8n) first"
  exit 1
}
$dockerArgs = @("compose", "--env-file", ".env")
if (Test-Path $N8nEnv) { $dockerArgs += @("--env-file", $N8nEnv) } else { Write-Warning "$N8nEnv not found: webhooks will be unsigned and n8n will reject them" }
$dockerArgs += @("up", "-d", "--build")
docker @dockerArgs
if ($LASTEXITCODE -eq 0) { Write-Host "workflows 2.1: http://localhost:8091 - Postgres 127.0.0.1:5433 (db/user smartboss)" }
