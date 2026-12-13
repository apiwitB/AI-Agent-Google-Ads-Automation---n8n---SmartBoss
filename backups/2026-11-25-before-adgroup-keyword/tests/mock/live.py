import json,urllib.request as u
B='http://localhost:5678/webhook/sb-mock/'
def post(path,body,hdr=None):
    r=u.Request(B+path,json.dumps(body).encode(),{'Content-Type':'application/json'})
    try: return json.load(u.urlopen(r))
    except u.HTTPError as e: return {'http':e.code,**json.load(e)}
def get(path):
    return json.load(u.urlopen(B+path))
g=lambda q,sc='auto',op='search':post(f'gads?scenario={sc}&op={op}',{'query':q})
r=g('SELECT segments.date FROM campaign')['results']
ids=[];[ids.append(x['campaign']['id']) for x in r if x['campaign']['id'] not in ids]
print(len(r),ids)
b=[x for x in r if x['campaign']['id']=='900001']
S=lambda f:sum(float(x['metrics'][f]) for x in b)
print('brand',S('impressions'),S('clicks'),S('costMicros')/1e6,S('conversions'),S('conversionsValue'),sum(x['metrics']['searchBudgetLostImpressionShare'] for x in b)/30)
print([x['metrics']['clicks'] for x in b[:7]])
n=g('segments.date','nodata')['results'];print('nodata',len(n),{x['campaign']['id'] for x in n})
cur=lambda i,sc:g(f'SELECT campaign.campaign_budget, campaign_budget.amount_micros FROM campaign WHERE campaign.id = {i}',sc)['results'][0]['campaignBudget']['amountMicros']
print('cur',cur(900001,'stale'),cur(900001,'auto'),cur(900003,'auto'))
rb=lambda i:g(f'SELECT campaign_budget.amount_micros FROM campaign WHERE campaign.id = {i}')['results'][0]['campaignBudget']['amountMicros']
print('rb before',rb(900001))
print(post('gads?scenario=auto&op=mutate',{'operations':[{'update':{'resourceName':'customers/0000000000/campaignBudgets/900001','amountMicros':'1800000000'}}]})['results'])
print('rb after',rb(900001),'rb 900003',rb(900003))
K=lambda k:json.dumps(k,indent=2,ensure_ascii=False)
brand={'campaign_id':'900001','campaign_name':'B','roas':6.2,'budget_lost_is_pct':38,'cpa':311,'cost':44900,'budget_amount':1500}
disp={'campaign_id':'900005','campaign_name':'D','roas':0.9,'budget_lost_is_pct':0,'cpa':2600,'cost':23400,'budget_amount':800}
oa=lambda m:json.loads(post('openai/chat/completions',{'messages':m,'tools':[]})['choices'][0]['message']['content'])['output']
an=lambda k:oa([{'role':'system','content':'คุณคือนักวิเคราะห์ Google Ads'},{'role':'user','content':'KPI 30 วันล่าสุดของแคมเปญนี้ (คำนวณแล้ว):\n'+K(k)}])
print(an(brand)['summary']);print(an(disp)['summary'])
op=lambda k:oa([{'role':'system','content':'คุณคือผู้เชี่ยวชาญปรับ Google Ads'},{'role':'user','content':'KPI:\n'+K(k)+'\n\nข้อติจาก Manager รอบก่อน (ต้องแก้ตามนี้): ไม่มี (รอบแรก)'}])
print(op({**brand,'campaign_id':'900003','roas':3.1,'budget_lost_is_pct':4})['action'], op(brand)['action'],op(brand)['proposed_amount'])
print('mgr tool',post('openai/chat/completions',{'messages':[{'role':'system','content':'AI Manager'},{'role':'user','content':'x'}],'tools':[{'function':{'name':'get_past_proposals'}}]})['choices'][0]['message']['tool_calls'][0]['function']['name'])
p=get('sb?scenario=auto&ep=/api/agent/ads/proposals');print('props',len(p['proposals']))
print(post('sb?scenario=auto&ep=/api/agent/ads/proposals/xEDITx/claim',{})['proposal']['approved'])
print(post('sb?scenario=auto&ep=/api/agent/ads/proposals/x409/claim',{}).get('http'))
