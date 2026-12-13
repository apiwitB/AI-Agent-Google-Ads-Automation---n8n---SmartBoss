"""Build signed webhookData JSON for execute_workflow. usage: make_webhook.py <scenario_id> [--spec tests/scenarios.json]
Prints {"webhookData": {...}} (never prints the secret)."""
import sys, json, time, hmac, hashlib, datetime, pathlib, argparse
root = pathlib.Path(__file__).resolve().parent
ap = argparse.ArgumentParser()
ap.add_argument('scenario_id')
ap.add_argument('--spec', default=None, help='scenario spec (default tests/scenarios.json)')
args = ap.parse_args()
spec_path = pathlib.Path(args.spec) if args.spec else root/'scenarios.json'
sc = {s['id']: s for s in json.load(open(spec_path, encoding='utf-8'))['scenarios']}[args.scenario_id]
secret = ''
for line in open(r'D:\n8n\.env', encoding='utf-8'):
    if line.startswith('SMARTBOSS_WEBHOOK_SECRET='):
        secret = line.split('=', 1)[1].strip().strip('"\'')
now = int(time.time())
ts = now - 600 if sc.get('sign') == 'old' else now
ev = sc['event']
if ev == 'ping':
    data = {"message": "MOCK ping"}
else:
    data = {"id": sc['proposal_id'], "code": "MOCK-2569-0001", "type": sc.get('type', 'set_campaign_budget'), "customer_id": "0000000000"}
    if sc.get('reason'): data['reason'] = sc['reason']
    if isinstance(sc.get('data_extra'), dict): data.update(sc['data_extra'])
body = {"event": ev, "org_id": "MOCK-ORG",
        "sent_at": datetime.datetime.fromtimestamp(now, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z'),
        "_mock": True, "data": data}
raw = json.dumps(body, separators=(',', ':'), ensure_ascii=False)
sig = 'sha256=' + hmac.new(secret.encode(), f'{ts}.{raw}'.encode(), hashlib.sha256).hexdigest()
if sc.get('sign') == 'forged': sig = 'sha256=' + '0'*64
print(json.dumps({"webhookData": {"method": "POST", "headers": {"content-type": "application/json", "x-smartboss-event": ev, "x-smartboss-timestamp": str(ts), "x-smartboss-signature": sig}, "body": body}}, ensure_ascii=False))
