// Batch-generate art via Volcengine Ark (Seedream). Zero dependencies.
//   ARK_API_KEY=... node tools/ark/generate.mjs [--only id1,id2] [--force]
// Reads tools/ark/manifest.json, writes assets/ark-raw/<id>.<ext> + generated.json.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/ark/manifest.json'), 'utf8'));
const KEY = process.env.ARK_API_KEY;
const BASE = process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
const MODEL = process.env.ARK_IMAGE_MODEL || 'doubao-seedream-5-0-pro-260628';
const RAW = path.join(ROOT, 'assets/ark-raw');
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const force = args.includes('--force');
const concurrency = Number(process.env.ARK_CONCURRENCY || 2);

if (!KEY) {
  console.error('缺少 ARK_API_KEY。请用环境变量传入，例：ARK_API_KEY=xxx node tools/ark/generate.mjs');
  process.exit(1);
}
fs.mkdirSync(RAW, { recursive: true });
const logPath = path.join(RAW, 'generated.json');
const log = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : {};

const fmtStyle = (asset) => `${MANIFEST.style}${asset.subject ? `, ${asset.subject}` : ''}`;

async function generateOne(asset) {
  const ext = 'jpeg';
  const file = path.join(RAW, `${asset.id}.${ext}`);
  if (!force && fs.existsSync(file) && fs.statSync(file).size > 1000) {
    console.log(`skip ${asset.id}`);
    return true;
  }
  const body = {
    model: MODEL,
    prompt: fmtStyle(asset),
    size: asset.size || '1024x1024',
    response_format: 'url',
    watermark: false,
  };
  const started = Date.now();
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(`${BASE}/images/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`HTTP ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
      const item = data.data?.[0];
      if (!item?.url) throw new Error('no image url in response');
      const img = await fetch(item.url);
      if (!img.ok) throw new Error(`download HTTP ${img.status}`);
      fs.writeFileSync(file, Buffer.from(await img.arrayBuffer()));
      log[asset.id] = { prompt: body.prompt, model: MODEL, size: body.size, output: item.output_format || ext, ms: Date.now() - started, at: new Date().toISOString() };
      fs.writeFileSync(logPath, JSON.stringify(log, null, 2));
      console.log(`ok ${asset.id} ${(Date.now() - started) / 1000}s`);
      return true;
    } catch (err) {
      console.warn(`retry ${asset.id} (${attempt}/3): ${err.message}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  return false;
}

const queue = MANIFEST.assets.filter((a) => !only || only.includes(a.id));
let failed = 0;
let index = 0;
async function worker() {
  while (index < queue.length) {
    const asset = queue[index++];
    const ok = await generateOne(asset);
    if (!ok) failed += 1;
  }
}
await Promise.all(Array.from({ length: Math.max(1, Math.min(4, concurrency)) }, worker));
console.log(`done: ${queue.length - failed}/${queue.length} generated`);
process.exit(failed ? 1 : 0);
