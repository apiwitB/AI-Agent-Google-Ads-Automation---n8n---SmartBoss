# ส่ง webhook แบบ SmartBoss (เซ็นลายเซ็นให้) เข้า Smartboss Ads Agent v2
# ก่อนรัน: ใน n8n เปิด node Smartboss Webhook แล้วกด "Listen for test event"
# ตัวอย่าง:
#   .\postman\send-signed-webhook.ps1                                  # approve MOCK-P-0001
#   .\postman\send-signed-webhook.ps1 -Id MOCK-P-EDIT-0002             # approve แต่คนแก้เป็น 2,000
#   .\postman\send-signed-webhook.ps1 -Id MOCK-P-409-0004              # claim ไม่ได้
#   .\postman\send-signed-webhook.ps1 -Event proposal.rejected -Id MOCK-P-0005
#   .\postman\send-signed-webhook.ps1 -Sign forged                     # ลายเซ็นปลอม
param(
  [string]$Event = 'proposal.approved',
  [string]$Id = 'MOCK-P-0001',
  [ValidateSet('valid', 'forged', 'old')][string]$Sign = 'valid',
  [string]$Url = 'http://localhost:5678/webhook-test/smartboss-ads-agent-v2',
  [string]$EnvFile = 'D:\n8n\.env'
)

$line = Get-Content $EnvFile | Where-Object { $_ -like 'SMARTBOSS_WEBHOOK_SECRET=*' } | Select-Object -First 1
if (-not $line) { throw "ไม่พบ SMARTBOSS_WEBHOOK_SECRET ใน $EnvFile" }
$secret = $line.Substring('SMARTBOSS_WEBHOOK_SECRET='.Length).Trim()

$data = [ordered]@{ id = $Id; code = 'MOCK-2569-0001'; type = 'set_campaign_budget'; customer_id = '0000000000' }
if ($Event -eq 'proposal.rejected') { $data.reason = 'MOCK reject: +60% too much' }
$raw = ([ordered]@{ event = $Event; org_id = 'MOCK-ORG'; sent_at = (Get-Date).ToUniversalTime().ToString('o'); _mock = $true; data = $data } | ConvertTo-Json -Compress -Depth 5)

$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
if ($Sign -eq 'old') { $ts -= 600 }
$hmac = New-Object System.Security.Cryptography.HMACSHA256 (,[Text.Encoding]::UTF8.GetBytes($secret))
$hash = $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("$ts.$raw"))
$sig = 'sha256=' + (($hash | ForEach-Object { $_.ToString('x2') }) -join '')
if ($Sign -eq 'forged') { $sig = 'sha256=' + ('0' * 64) }

$headers = @{ 'X-Smartboss-Event' = $Event; 'X-Smartboss-Timestamp' = "$ts"; 'X-Smartboss-Signature' = $sig }
Write-Host "POST $Url  event=$Event id=$Id sign=$Sign"
try {
  $res = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $Url -Headers $headers -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($raw))
  Write-Host "HTTP $($res.StatusCode) $([Text.Encoding]::UTF8.GetString($res.RawContentStream.ToArray()))"
} catch {
  Write-Host "ส่งไม่สำเร็จ: $($_.Exception.Message)"
  Write-Host 'ถ้าเป็น 404 ให้กด Listen for test event ใน n8n ก่อน'
}
