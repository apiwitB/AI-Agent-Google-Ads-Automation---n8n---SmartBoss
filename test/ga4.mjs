// ลอง login + อ่าน GA4 แบบอ่านอย่างเดียว ด้วย service account key
// ใช้: node ga4.mjs [ที่อยู่ไฟล์ key]  (ไม่ใส่ = ไฟล์ .json ในโฟลเดอร์ Downloads/GA4-TAG-KEY หรือ env GA4_KEY_FILE)
// key อยู่นอกโปรเจกต์ ห้ามคัดลอกเข้ามา (repo เป็น public)
import { GoogleAuth } from "google-auth-library";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const keyDir = path.join(os.homedir(), "Downloads", "GA4-TAG-KEY");
const keyFile = process.argv[2] || process.env.GA4_KEY_FILE
  || path.join(keyDir, fs.readdirSync(keyDir).find((f) => f.endsWith(".json")) || "key.json");

const show = (e) => {
  const d = e.response?.data?.error;
  return d ? `${d.code} ${d.status}: ${d.message.slice(0, 300)}` : String(e.message).slice(0, 300);
};

const auth = new GoogleAuth({ keyFile, scopes: ["https://www.googleapis.com/auth/analytics.readonly"] });
let client;
try {
  client = await auth.getClient();
  await client.getAccessToken();
  console.log("1) login: ผ่าน ·", client.email);
} catch (e) {
  console.log("1) login: ไม่ผ่าน ·", show(e));
  process.exit(1);
}

let properties = [];
try {
  const r = await client.request({ url: "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200" });
  properties = (r.data.accountSummaries || []).flatMap((a) =>
    (a.propertySummaries || []).map((p) => ({ account: a.displayName, id: p.property.split("/")[1], name: p.displayName })));
  console.log("2) property ที่เห็น:", properties.length || "ไม่มีเลย (ยังไม่ได้เพิ่มอีเมลนี้เป็น Viewer ใน GA4)");
  for (const p of properties) console.log("    Property ID", p.id, "|", p.name, "| account:", p.account);
} catch (e) {
  console.log("2) รายชื่อ property: ไม่ผ่าน ·", show(e));
}

for (const p of properties.slice(0, 5)) {
  try {
    const r = await client.request({
      method: "POST",
      url: `https://analyticsdata.googleapis.com/v1beta/properties/${p.id}:runReport`,
      data: {
        dateRanges: [{ startDate: "28daysAgo", endDate: "yesterday" }],
        dimensions: [{ name: "hostName" }],
        metrics: [{ name: "sessions" }, { name: "keyEvents" }],
        limit: "10",
      },
    });
    console.log(`3) อ่าน property ${p.id} (28 วัน): ผ่าน`);
    for (const row of r.data.rows || [])
      console.log("    โดเมน", row.dimensionValues[0].value, "| sessions", row.metricValues[0].value, "| key events", row.metricValues[1].value);
    if (!r.data.rows) console.log("    ไม่มีข้อมูลในช่วงนี้");
  } catch (e) {
    console.log(`3) อ่าน property ${p.id}: ไม่ผ่าน ·`, show(e));
  }
}
