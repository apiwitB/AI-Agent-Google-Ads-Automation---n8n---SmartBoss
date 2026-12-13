#!/usr/bin/env python3
"""Build the Ads Agent v2 auto-test HTML report (page fragment, stdlib only).

Usage: python tests/report/build_report.py [results.json] [out.html]
Defaults: tests/results/results.json -> tests/report/ads-agent-v2-test-report.html
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))

# Shared design tokens: (name, light, dark)
TOKENS = [
    ("bg", "#ffffff", "#0b0d0c"),
    ("surface", "#f5f7f6", "#141816"),
    ("surface-2", "#eaeeec", "#1d231f"),
    ("text", "#111413", "#e8ece9"),
    ("muted", "#5b6560", "#97a39c"),
    ("border", "#d5dbd8", "#2a322d"),
    ("accent", "#00a862", "#2ee08d"),
    ("on-accent", "#ffffff", "#04120b"),
    ("focus", "#0a7cff", "#6db3ff"),
    ("pass", "#0b7a47", "#3ddc91"),
    ("pass-bg", "#e1f5ea", "#12301f"),
    ("fail", "#c62828", "#ff7b72"),
    ("fail-bg", "#fde8e6", "#3a1715"),
    ("error", "#a15c00", "#ffb454"),
    ("error-bg", "#fff1d9", "#352610"),
    ("z-start", "#3b4a8f", "#9db1ff"),
    ("z-start-bg", "#e6e9f8", "#1c2340"),
    ("z-data", "#00718a", "#5fd3ee"),
    ("z-data-bg", "#dff3f8", "#11303a"),
    ("z-ai", "#7a3fb5", "#cfa0ff"),
    ("z-ai-bg", "#f0e6fa", "#2c1c40"),
    ("z-gate", "#8a5a00", "#f0c36a"),
    ("z-gate-bg", "#faf0d8", "#33280f"),
    ("z-human", "#a8326f", "#ff9ccb"),
    ("z-human-bg", "#fae3ef", "#3d1830"),
    ("z-money", "#b3261e", "#ff8f87"),
    ("z-money-bg", "#fbe4e2", "#3d1a17"),
    ("z-notify", "#0b7a47", "#7be8b3"),
    ("z-notify-bg", "#e1f5ea", "#12301f"),
    ("z-other", "#5b6560", "#97a39c"),
    ("z-other-bg", "#eaeeec", "#1d231f"),
]


def token_block(idx, indent="  "):
    return "\n".join("%s--%s: %s;" % (indent, t[0], t[idx]) for t in TOKENS)


CSS = """
:root{
__LIGHT__
  color-scheme: light;
  --font: "IBM Plex Sans Thai", system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: "IBM Plex Mono", ui-monospace, Consolas, monospace;
  --display: "Space Grotesk", "IBM Plex Sans Thai", system-ui, sans-serif;
}
@media (prefers-color-scheme: dark){
  :root:not([data-theme="light"]){
__DARK2__
    color-scheme: dark;
  }
}
:root[data-theme="dark"]{
__DARK__
  color-scheme: dark;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0; background:var(--bg); color:var(--text);
  font-family:var(--font); font-size:15px; line-height:1.5;
  padding-block: 20px 56px;
  padding-left: max(16px, env(safe-area-inset-left, 0px));
  padding-right: max(16px, env(safe-area-inset-right, 0px));
  font-variant-numeric: tabular-nums;
}
.wrap{max-width:1100px;margin:0 auto;min-width:0}
h1,h2,h3{font-family:var(--display),var(--font);margin:0;line-height:1.2}
h1{font-size:1.5rem;letter-spacing:-.01em}
h2{font-size:1.15rem}
h3{font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:18px 0 8px;font-weight:600}
code,.mono{font-family:var(--mono);font-size:.86em}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:3px}
.hdr{border-bottom:2px solid var(--accent);padding-bottom:14px;margin-bottom:18px}
.hdr .meta{display:flex;flex-wrap:wrap;gap:6px 18px;color:var(--muted);font-size:.85rem;margin-top:6px}
.hdr .meta span{min-width:0;overflow-wrap:anywhere}
.totals{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}
.tot{background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:6px 12px;min-width:0}
.tot b{font-family:var(--display);font-size:1.3rem;display:block;line-height:1.1}
.tot small{color:var(--muted);font-size:.75rem}
.tot.p b{color:var(--pass)} .tot.f b{color:var(--fail)}
.note{margin-top:12px;padding:8px 12px;border-left:3px solid var(--error);background:var(--error-bg);color:var(--text);font-size:.85rem;border-radius:0 4px 4px 0}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}
.bar .sp{flex:1}
button,input{font:inherit;color:inherit}
.btn{background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:5px 12px;cursor:pointer;min-height:34px}
.btn[aria-pressed="true"]{background:var(--accent);color:var(--on-accent);border-color:var(--accent);font-weight:600}
input[type=search]{background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:5px 10px;min-height:34px;min-width:0;width:100%;max-width:280px}
.scroll{overflow-x:auto;border:1px solid var(--border);border-radius:6px;max-width:100%}
table{border-collapse:collapse;width:100%;font-size:.86rem}
th,td{padding:6px 10px;text-align:left;vertical-align:top;border-bottom:1px solid var(--border)}
th{background:var(--surface);font-weight:600;font-size:.76rem;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);white-space:nowrap}
tr:last-child td{border-bottom:0}
td.num,th.num{text-align:right;white-space:nowrap}
.ov tbody tr{cursor:pointer}
.ov tbody tr:hover td{background:var(--surface)}
.ov tbody tr:focus-visible{outline-offset:-2px}
.ov td.t{min-width:200px}
.chip{display:inline-block;padding:1px 8px;border-radius:999px;font-size:.74rem;font-weight:600;white-space:nowrap;border:1px solid transparent;line-height:1.55}
.chip.pass{background:var(--pass-bg);color:var(--pass)}
.chip.fail{background:var(--fail-bg);color:var(--fail)}
.chip.error{background:var(--error-bg);color:var(--error)}
.chip.neutral{background:var(--surface-2);color:var(--muted)}
.z-start{background:var(--z-start-bg);color:var(--z-start)}
.z-data{background:var(--z-data-bg);color:var(--z-data)}
.z-ai{background:var(--z-ai-bg);color:var(--z-ai)}
.z-gate{background:var(--z-gate-bg);color:var(--z-gate)}
.z-human{background:var(--z-human-bg);color:var(--z-human)}
.z-money{background:var(--z-money-bg);color:var(--z-money)}
.z-notify{background:var(--z-notify-bg);color:var(--z-notify)}
.z-other{background:var(--z-other-bg);color:var(--z-other)}
section.sc{margin-top:34px;padding-top:14px;border-top:2px solid var(--border);scroll-margin-top:12px}
section.sc.bad{border-top-color:var(--fail)}
section.sc>header{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:baseline}
section.sc>header h2{min-width:0;overflow-wrap:anywhere}
.sub{color:var(--muted);font-size:.82rem;display:flex;flex-wrap:wrap;gap:4px 14px;margin:4px 0 0}
tr.cfail td{background:var(--fail-bg)}
tr.cfail td:first-child{box-shadow:inset 3px 0 0 var(--fail)}
.errbox{border:1px solid var(--error);background:var(--error-bg);border-radius:6px;padding:8px 12px;margin:12px 0}
.errbox b{color:var(--error)}
.errbox .mono{overflow-wrap:anywhere}
.tl{list-style:none;margin:0;padding:0;border:1px solid var(--border);border-radius:6px}
.tl>li{padding:8px 10px;border-bottom:1px solid var(--border);min-width:0}
.tl>li:last-child{border-bottom:0}
.tl>li.nerr{background:var(--error-bg);box-shadow:inset 3px 0 0 var(--error)}
.tl .row{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;min-width:0}
.tl .ord{color:var(--muted);min-width:2.2em;text-align:right;font-family:var(--mono);font-size:.8rem}
.tl .nm{font-family:var(--mono);font-size:.86rem;overflow-wrap:anywhere;min-width:0}
.outs{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;padding-left:2.2em}
.out{font-size:.76rem;border:1px solid var(--border);border-radius:4px;padding:0 6px;color:var(--muted)}
.out.has{color:var(--text);border-color:var(--accent);background:var(--surface)}
details{margin-top:4px;padding-left:2.2em}
summary{cursor:pointer;color:var(--muted);font-size:.78rem;width:max-content;max-width:100%}
pre{margin:6px 0 0;padding:8px 10px;background:var(--surface);border:1px solid var(--border);border-radius:6px;max-height:260px;overflow:auto;font-family:var(--mono);font-size:.78rem;line-height:1.45;white-space:pre}
.empty{padding:14px;color:var(--muted);text-align:center}
.foot{margin-top:40px;color:var(--muted);font-size:.78rem}
@media (max-width:560px){ body{font-size:14px} h1{font-size:1.25rem} .outs,details{padding-left:0} }
@media (prefers-reduced-motion: reduce){ *{animation:none!important;transition:none!important;scroll-behavior:auto!important} }
@media (prefers-reduced-motion: no-preference){ html{scroll-behavior:smooth} }
"""

BODY = """
<div class="wrap">
  <header class="hdr">
    <h1>Ads Agent v2 — รายงานผลเทสอัตโนมัติ</h1>
    <div class="meta" id="meta"></div>
    <div class="totals" id="totals"></div>
    <div class="note" id="note">ข้อมูลทั้งหมดเป็น MOCK (โหมด debug) ไม่มีการแตะ Google Ads จริง</div>
  </header>
  <h3 style="margin-top:0">ภาพรวม</h3>
  <div class="bar" role="group" aria-label="ตัวกรอง">
    <button type="button" class="btn" data-f="all" aria-pressed="true">ทั้งหมด</button>
    <button type="button" class="btn" data-f="fail" aria-pressed="false">เฉพาะที่ไม่ผ่าน</button>
    <span class="sp"></span>
    <input type="search" id="q" placeholder="ค้นหา node ใน timeline" aria-label="ค้นหา node ใน timeline">
  </div>
  <div class="scroll"><table class="ov" id="ov">
    <thead><tr><th>id</th><th>สถานการณ์</th><th>kind</th><th>mock_scenario</th><th>exec</th><th>สถานะ</th><th class="num">checks</th><th>ผล</th></tr></thead>
    <tbody></tbody>
  </table></div>
  <div id="secs"></div>
  <p class="foot" id="foot"></p>
</div>
"""

JS = r"""
(function(){
var DATA = JSON.parse(document.getElementById('report-data').textContent);
var ZONES = {
  start:{label:'ตั้งต้น',cls:'z-start',names:['Daily 06:00','Heartbeat Every 5 Min','Smartboss Webhook','Verify Signature','Workflow Config','Route Trigger','Send Heartbeat']},
  data:{label:'ข้อมูล',cls:'z-data',names:['Debug Mode? (Fetch)','MOCK · Fetch Campaign Metrics','Fetch Campaign Metrics 30 Days','Split Daily Rows','Flatten Daily Rows','Send Rows To Smartboss','Mark Sync Complete','Total Per Campaign','Compute KPI','Enough Data?','Show Not Enough Data On Dashboard']},
  ai:{label:'AI',cls:'z-ai',names:['Analysis Agent','Optimization Agent','Has Proposal?','Draft Proposal','Manager Agent','Attach Review','Send Back For Revision?','Chat Summary','get_past_proposals']},
  gate:{label:'ด่านตัดสิน',cls:'z-gate',names:['Pass Business Rules?','Log Rule Violation','Confidence ≥ 80%?','Once Per Campaign Per Day','Prepare Auto Change','Value Still Matches?']},
  human:{label:'คนอนุมัติ',cls:'z-human',names:['Create Approval Card','Claim Proposal','Log Claim Refused','Prepare Approved Change','Close Rejected Proposal']},
  money:{label:'แตะงบ',cls:'z-money',names:['Kill Switch Off?','Log Kill Switch Block','Read Current Budget','Apply New Budget','Read Back Budget']},
  notify:{label:'แจ้งผล / log',cls:'z-notify',names:['Result: Applied','Result: Failed','Result: Stale','Write Audit Log','Route Outcome','Report Result To Smartboss','Post Auto Change In Chat','Offer Undo Card','Ask Human With New Value','Post Auto Failure In Chat']}
};
var OTHER = {label:'อื่นๆ',cls:'z-other'};
var ZLOOK = {};
Object.keys(ZONES).forEach(function(k){ZONES[k].names.forEach(function(n){ZLOOK[n]=ZONES[k];});});
function zoneOf(name){
  if (ZLOOK[name]) return ZLOOK[name];
  if (/^GPT-/.test(name) || /^JSON Fixer/.test(name) || /JSON Schema$/.test(name)) return ZONES.ai;
  if (/^Debug Mode\? \(/.test(name) || /^MOCK · /.test(name)) return ZONES.money;
  return OTHER;
}
var BRANCHES = {
  'Route Trigger':['daily','heartbeat','approved','rejected'],
  'Route Outcome':['human','auto applied','auto stale','auto failed'],
  'Claim Proposal':['success','error'],
  'Apply New Budget':['success','error'],
  'MOCK · Apply New Budget':['success','error']
};
function branchLabel(name,i){
  if (/\?( \([^)]*\))?$/.test(name)) return ['True','False'][i] || ('out '+i);
  var b = BRANCHES[name];
  return (b && b[i]) || ('out '+i);
}
function h(tag,attrs,kids){
  var e=document.createElement(tag);
  if(attrs) Object.keys(attrs).forEach(function(k){
    if(k==='class') e.className=attrs[k]; else if(k==='text') e.textContent=attrs[k]; else e.setAttribute(k,attrs[k]);});
  (kids||[]).forEach(function(c){ if(c==null) return; e.appendChild(typeof c==='string'?document.createTextNode(c):c);});
  return e;
}
function fmt(v){
  if (v===undefined) return '—';
  if (typeof v==='string') return v;
  return JSON.stringify(v);
}
function chip(cls,text){return h('span',{class:'chip '+cls,text:text});}
function resChip(s){ return s.pass ? chip('pass','ผ่าน') : chip('fail','ไม่ผ่าน'); }
function stChip(st){ return chip(st==='success'?'pass':(st==='error'?'error':'neutral'), st||'—'); }
function counts(s){var t=s.checks.length,p=s.checks.filter(function(c){return c.pass;}).length;return [p,t];}

var sc = DATA.scenarios || [];
var sum = DATA.summary || {};
var total = sum.total!=null?sum.total:sc.length;
var passed = sum.passed!=null?sum.passed:sc.filter(function(s){return s.pass;}).length;
var failed = sum.failed!=null?sum.failed:total-passed;

var meta=document.getElementById('meta');
[['run', DATA.run_at||'—'],['workflow', DATA.workflow_id||'—']].forEach(function(p){
  meta.appendChild(h('span',{},[p[0]+': ',h('code',{text:p[1]})]));
});
var tot=document.getElementById('totals');
[['p',passed+' / '+total,'ผ่าน'],['f',String(failed),'ไม่ผ่าน'],['',String(total),'สถานการณ์ทั้งหมด']].forEach(function(t){
  tot.appendChild(h('div',{class:'tot '+t[0]},[h('b',{text:t[1]}),h('small',{text:t[2]})]));
});

var tbody=document.querySelector('#ov tbody');
var secs=document.getElementById('secs');
var ovRows=[], secEls=[];

function renderChecks(s){
  var head=h('tr',{},['type','node','path','expected','actual','ผล'].map(function(x){return h('th',{text:x});}));
  var tb=h('tbody');
  s.checks.forEach(function(c){
    var path = c.path ? c.path : (c.branch!=null ? 'out '+c.branch+(c.label?' ('+c.label+')':'') : (c.label||''));
    if (c.run!=null) path += '  [run '+c.run+']';
    var tr=h('tr',{class:c.pass?'':'cfail'},[
      h('td',{},[h('code',{text:c.type})]),
      h('td',{},[h('code',{text:c.node||'—'})]),
      h('td',{},[h('code',{text:path||'—'})]),
      h('td',{},[h('code',{text:fmt(c.expected)})]),
      h('td',{},[h('code',{text:fmt(c.actual)})]),
      h('td',{},[c.pass?chip('pass','pass'):chip('fail','FAIL')])
    ]);
    tb.appendChild(tr);
  });
  return h('div',{class:'scroll'},[h('table',{},[h('thead',{},[head]),tb])]);
}
function renderTimeline(s){
  var ol=h('ol',{class:'tl'});
  (s.nodes||[]).slice().sort(function(a,b){return (a.order||0)-(b.order||0);}).forEach(function(n){
    var z=zoneOf(n.name);
    var row=h('div',{class:'row'},[
      h('span',{class:'ord',text:String(n.order!=null?n.order:'')}),
      h('span',{class:'nm',text:n.name}),
      chip(z.cls,z.label)
    ]);
    if (n.run>0) row.appendChild(chip('neutral','run '+n.run));
    row.appendChild(stChip(n.status));
    var li=h('li',{class:n.status==='error'?'nerr':'', 'data-name':n.name.toLowerCase()},[row]);
    var outs=n.outputs||[];
    if (outs.length){
      var o=h('div',{class:'outs'});
      outs.forEach(function(cnt,i){
        o.appendChild(h('span',{class:'out'+(cnt>0?' has':''),text:branchLabel(n.name,i)+': '+cnt}));
      });
      li.appendChild(o);
    }
    if (n.error){
      li.appendChild(h('div',{class:'outs'},[h('span',{class:'mono',text:typeof n.error==='string'?n.error:JSON.stringify(n.error)})]));
    }
    if (n.sample!=null){
      li.appendChild(h('details',{},[h('summary',{text:'sample JSON'}),h('pre',{text:JSON.stringify(n.sample,null,2)})]));
    }
    ol.appendChild(li);
  });
  return ol;
}
function renderAudit(rows){
  var cols=[];
  rows.forEach(function(r){Object.keys(r).forEach(function(k){if(cols.indexOf(k)<0)cols.push(k);});});
  var tb=h('tbody');
  rows.forEach(function(r){tb.appendChild(h('tr',{},cols.map(function(k){return h('td',{},[h('code',{text:r[k]===undefined?'—':fmt(r[k])})]);})));});
  return h('div',{class:'scroll'},[h('table',{},[h('thead',{},[h('tr',{},cols.map(function(k){return h('th',{text:k});}))]),tb])]);
}

sc.forEach(function(s){
  var cp=counts(s), sid='sc-'+s.id;
  var tr=h('tr',{tabindex:'0',role:'link','aria-label':'ไปที่ '+s.id,'data-pass':s.pass?'1':'0'},[
    h('td',{},[h('code',{text:s.id})]),
    h('td',{class:'t',text:s.title}),
    h('td',{},[chip('neutral',s.kind)]),
    h('td',{},[h('code',{text:s.mock_scenario||'—'})]),
    h('td',{class:'num'},[h('code',{text:s.execution_id||'—'})]),
    h('td',{},[stChip(s.status)]),
    h('td',{class:'num',text:cp[0]+'/'+cp[1]}),
    h('td',{},[resChip(s)])
  ]);
  function go(){var e=document.getElementById(sid); if(e){e.scrollIntoView(); e.querySelector('h2').focus();}}
  tr.addEventListener('click',go);
  tr.addEventListener('keydown',function(ev){if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();go();}});
  tbody.appendChild(tr); ovRows.push(tr);

  var sec=h('section',{class:'sc'+(s.pass?'':' bad'),id:sid,'data-pass':s.pass?'1':'0'});
  var hd=h('header',{},[h('h2',{tabindex:'-1',text:s.id+' — '+s.title}),resChip(s),stChip(s.status)]);
  sec.appendChild(hd);
  var sub=h('p',{class:'sub'});
  [['kind',s.kind],['mock_scenario',s.mock_scenario],['execution',s.execution_id],['checks',cp[0]+'/'+cp[1]],['duration',s.duration_ms!=null?(s.duration_ms/1000).toFixed(2)+' s':'—']].forEach(function(p){
    sub.appendChild(h('span',{},[p[0]+': ',h('code',{text:String(p[1]==null?'—':p[1])})]));
  });
  sec.appendChild(sub);
  if (s.error){
    sec.appendChild(h('div',{class:'errbox',role:'alert'},[h('b',{text:'Execution error'}),' ที่ node ',h('code',{text:s.error.node||'—'}),h('div',{class:'mono',text:s.error.message||''})]));
  }
  sec.appendChild(h('h3',{text:'Checks'}));
  sec.appendChild(renderChecks(s));
  sec.appendChild(h('h3',{text:'Node timeline ('+(s.nodes||[]).length+' runs)'}));
  var tl=renderTimeline(s);
  sec.appendChild(tl);
  var emp=h('div',{class:'empty',text:'ไม่พบ node ที่ค้นหา'}); emp.hidden=true; sec.appendChild(emp);
  if (s.audit_rows && s.audit_rows.length){
    sec.appendChild(h('h3',{text:'Audit rows ('+s.audit_rows.length+')'}));
    sec.appendChild(renderAudit(s.audit_rows));
  }
  secs.appendChild(sec); secEls.push({sec:sec,tl:tl,emp:emp});
});

// filter buttons
var mode='all';
function applyFilter(){
  ovRows.forEach(function(r){r.hidden = mode==='fail' && r.getAttribute('data-pass')==='1';});
  secEls.forEach(function(x){x.sec.hidden = mode==='fail' && x.sec.getAttribute('data-pass')==='1';});
}
Array.prototype.forEach.call(document.querySelectorAll('button[data-f]'),function(b){
  b.addEventListener('click',function(){
    mode=b.getAttribute('data-f');
    Array.prototype.forEach.call(document.querySelectorAll('button[data-f]'),function(x){x.setAttribute('aria-pressed',x===b?'true':'false');});
    applyFilter();
  });
});
// node search
document.getElementById('q').addEventListener('input',function(ev){
  var q=ev.target.value.trim().toLowerCase();
  secEls.forEach(function(x){
    var any=false;
    Array.prototype.forEach.call(x.tl.children,function(li){
      var m=!q || li.getAttribute('data-name').indexOf(q)>=0;
      li.hidden=!m; if(m) any=true;
    });
    x.emp.hidden = any;
  });
});
document.getElementById('foot').textContent = 'สร้างจาก ' + (DATA._source||'results.json') + ' · ' + sc.length + ' สถานการณ์';
if (DATA._mock===false) document.getElementById('note').hidden=true;
})();
"""


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "tests", "results", "results.json")
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "ads-agent-v2-test-report.html")
    with open(src, encoding="utf-8") as f:
        data = json.load(f)
    data["_source"] = os.path.basename(src)
    # JSON inside <script type="application/json">: escape "</" and U+2028/2029
    blob = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    blob = blob.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    css = (CSS.replace("__LIGHT__", token_block(1))
              .replace("__DARK2__", token_block(2, "    "))
              .replace("__DARK__", token_block(2)))
    page = (
        "<title>Ads Agent v2 Test Report</title>\n"
        '<meta name="claude:viewport-fit-sides" content="cover">\n'
        '<link rel="preconnect" href="https://fonts.googleapis.com">\n'
        '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n'
        '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;600'
        "&family=IBM+Plex+Sans+Thai:wght@400;600&family=Space+Grotesk:wght@500;700&display=swap\">\n"
        "<style>" + css + "</style>\n"
        + BODY +
        '<script type="application/json" id="report-data">' + blob + "</script>\n"
        "<script>" + JS + "</script>\n"
    )
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(page)
    print("wrote", out, "(%d bytes)" % len(page.encode("utf-8")))


if __name__ == "__main__":
    main()
