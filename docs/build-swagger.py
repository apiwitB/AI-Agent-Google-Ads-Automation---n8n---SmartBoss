"""สร้าง docs/swagger-ui.html จากไฟล์ *.openapi.yaml

ใช้: python docs/build-swagger.py
แล้วเปิด docs/swagger-ui.html ในเบราว์เซอร์ได้เลย (ไม่ต้องมีเซิร์ฟเวอร์)
ไฟล์ HTML ฝังเนื้อหา YAML ไว้ในตัว จึงต้องรันสคริปต์นี้ใหม่ทุกครั้งที่แก้ YAML
ต้องต่อเน็ตเพื่อโหลด Swagger UI และ js-yaml จาก cdnjs
"""
import json
from pathlib import Path

DOCS = Path(__file__).resolve().parent
SPECS = [
    ("smartboss", "Smartboss Ads API (n8n ↔ Smartboss)", "smartboss-ads.openapi.yaml"),
    ("google", "Google Ads REST (เฉพาะที่โปรเจคใช้)", "google-ads-used.openapi.yaml"),
    ("gads_data", "Google Ads — ข้อมูลที่ดึงได้ (Connection Test)", "google-ads-read-data.openapi.json"),
]

SWAGGER_VERSION = "5.17.14"
JSYAML_VERSION = "4.1.0"

specs_js = {}
for key, _title, filename in SPECS:
    text = (DOCS / filename).read_text(encoding="utf-8")
    # กัน </script> ในเนื้อหาปิดแท็กก่อนเวลา
    specs_js[key] = json.dumps(text, ensure_ascii=False).replace("</", "<\\/")

options = "\n".join(
    f'      <option value="{key}">{title}</option>' for key, title, _ in SPECS
)
specs_obj = ",\n".join(f"    {key}: {specs_js[key]}" for key, _t, _f in SPECS)

html = f"""<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Smartboss Ads Agent — API Docs</title>
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/{SWAGGER_VERSION}/swagger-ui.min.css">
  <style>
    body {{ margin: 0; background: #fafafa; }}
    .bar {{ display: flex; gap: 12px; align-items: center; padding: 10px 20px; background: #1b1b1b; color: #fff; font-family: sans-serif; }}
    .bar select {{ font-size: 14px; padding: 4px 8px; }}
    .note {{ margin: 0; padding: 10px 20px; background: #fff8e1; border-bottom: 1px solid #f0d98a; font-family: sans-serif; font-size: 13px; color: #5c4a00; }}
    .note code {{ background: #fff; padding: 1px 4px; border-radius: 3px; }}
  </style>
</head>
<body>
  <div class="bar">
    <strong>Smartboss Ads Agent — API Docs</strong>
    <select id="pick">
{options}
    </select>
  </div>
  <p class="note" id="note"></p>
  <div id="ui"></div>

  <script src="https://cdnjs.cloudflare.com/ajax/libs/js-yaml/{JSYAML_VERSION}/js-yaml.min.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/{SWAGGER_VERSION}/swagger-ui-bundle.min.js"></script>
  <script>
    var SPECS = {{
{specs_obj}
    }};
    var NOTES = {{
      smartboss: 'Swagger UI ไม่แสดงหัวข้อ webhooks: Smartboss → n8n ส่ง POST ไปที่ Webhook URL พร้อม header <code>X-Smartboss-Event</code> (bot.message | proposal.approved | proposal.rejected | ping), <code>X-Smartboss-Timestamp</code>, <code>X-Smartboss-Signature</code> (sha256=HMAC) รายละเอียดอยู่ในไฟล์ YAML หัวข้อ <code>webhooks</code> ส่วน response ที่เอกสารไม่ได้ระบุจะแสดงเป็น object ทั่วไป',
      gads_data: 'ผลจริงจาก Connection Test (อ่านอย่างเดียว) ทุก operation คือ <code>POST /customers/{{customerId}}/googleAds:search</code> path แยกตาม node เพื่อให้อ่านง่าย ตารางสรุปอยู่ในแต่ละ operation ตัวอย่าง response มาจากผลจริง สร้างใหม่ด้วย <code>gen_read_spec.js</code>',
      google: 'ไม่ใช่ spec ทางการของ Google สรุปเฉพาะ endpoint ที่ workflow ใช้ ใช้ลองเรียกจากหน้านี้ไม่ได้ถ้าไม่มี OAuth token'
    }};
    // แทน $ref ภายใน (#/...) ด้วยเนื้อหาจริงก่อนส่งให้ Swagger UI
    // เพราะตอนเปิดผ่าน file:// resolver ของ OpenAPI 3.1 จะใช้ URL หน้าเว็บเป็น base
    // แล้วอ่าน #/components/... ไม่ได้ (Resolver error ... Evaluation failed on URI)
    function inlineRefs(root) {{
      function lookup(ref) {{
        return ref.slice(2).split('/').reduce(function (o, p) {{
          return o == null ? o : o[p.replace(/~1/g, '/').replace(/~0/g, '~')];
        }}, root);
      }}
      function walk(node, stack) {{
        if (Array.isArray(node)) return node.map(function (n) {{ return walk(n, stack); }});
        if (!node || typeof node !== 'object') return node;
        var ref = node.$ref;
        if (typeof ref === 'string' && ref.indexOf('#/') === 0 && stack.indexOf(ref) < 0) {{
          var target = lookup(ref);
          if (target !== undefined) {{
            var rest = Object.assign({{}}, node); delete rest.$ref;
            return Object.assign(walk(target, stack.concat(ref)), walk(rest, stack));
          }}
        }}
        var out = {{}};
        for (var k in node) out[k] = walk(node[k], stack);
        return out;
      }}
      return walk(root, []);
    }}
    function load(key) {{
      document.getElementById('note').innerHTML = NOTES[key] || '';
      SwaggerUIBundle({{
        spec: inlineRefs(jsyaml.load(SPECS[key])),
        dom_id: '#ui',
        deepLinking: true,
        docExpansion: 'list',
        defaultModelsExpandDepth: 0,
        presets: [SwaggerUIBundle.presets.apis]
      }});
    }}
    document.getElementById('pick').addEventListener('change', function (e) {{ load(e.target.value); }});
    load('smartboss');
  </script>
</body>
</html>
"""

out = DOCS / "swagger-ui.html"
out.write_text(html, encoding="utf-8")
print(f"เขียน {out} ({out.stat().st_size:,} bytes)")
