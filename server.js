// Roshan Server v2.8 — Afghan Business Maker Pro + English for Afghan People AI chat
// (zero dependencies, Node 18+). Run: node server.js
//
// FREE AI (no money, no bank card) — set ONE of these in Render → Environment:
//   GEMINI_API_KEY      free key, Google account only: https://aistudio.google.com/apikey
//   GROQ_API_KEY        free key, no card:             https://console.groq.com/keys
//   OPENROUTER_API_KEY  free models, no card:          https://openrouter.ai/keys
//   OPENAI_API_KEY      paid (optional, only if you ever buy it)
// v2.3 PHOTO / VISION: /ai/chat also accepts an image (data URL in
// "image", or an image_url part in the last user message) and explains
// it. Vision providers: Gemini, Groq (qwen3.8 vision), OpenRouter,
// OpenAI — whichever free/paid key is set. No-key fallbacks are
// text-only, so a photo with no key gets an honest busy message.
// v2.4 IMAGE GENERATION: POST /ai/image {prompt} makes a picture for
// FREE (no money, no key) via Pollinations image service. Free limit:
// about 1 image every 45 seconds per network — if busy, the app says
// so honestly in Pashto and the user retries in a minute. Pashto/Dari
// prompts are first translated to an English image prompt by the free
// chat AI (Groq key etc.) when available. If GEMINI_API_KEY or
// OPENAI_API_KEY is set, those image models are tried as fallback.
// With NO key at all the server still tries free no-key providers
// (LLM7 + Pollinations). They are rate-limited and can be busy, so a free
// Gemini key is strongly recommended. Keys live ONLY here on the server —
// never put them in the app and never send them to anyone.
// Production: replace the JSON file DB with PostgreSQL/Supabase, and object
// storage (S3/R2) for user images.
'use strict';
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), crypto = require('crypto');
// tiny .env loader
try { for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; } } catch (e) {}
const PORT = process.env.PORT || 8787;
const SECRET = process.env.JWT_SECRET || 'CHANGE-ME-long-random-secret';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const API_KEY = (process.env.API_KEY || '').trim(); // optional app key check
const envKey = n => (process.env[n] || '').trim().replace(/^["']|["']$/g, '');
const DB_FILE = path.join(__dirname, 'db.json');
let db = { users: [], projects: {} };
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) {}
const save = () => fs.writeFileSync(DB_FILE, JSON.stringify(db));
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(user) { const p = b64({ sub: user.id, email: user.email, exp: Date.now() + 30 * 864e5 });
  return p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('base64url'); }
function auth(req) { const t = (req.headers.authorization || '').replace('Bearer ', ''); const [p, sig] = t.split('.');
  if (!p || crypto.createHmac('sha256', SECRET).update(p).digest('base64url') !== sig) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); if (o.exp < Date.now()) return null;
    return db.users.find(u => u.id === o.sub) || null; } catch (e) { return null; } }
function send(res, code, obj) { const s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Api-Key,X-Admin-Token', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' });
  res.end(s); }
function body(req) { return new Promise(r => { let d = ''; req.on('data', c => { d += c; if (d.length > 9e6) req.destroy(); });
  req.on('end', () => { try { r(JSON.parse(d || '{}')); } catch (e) { r({}); } }); }); }
function postJson(host, pathName, headers, payload, timeoutMs) { return new Promise((resolve, reject) => {
  const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const req = https.request({ host, path: pathName, method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(data) } },
    res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ code: res.statusCode, text: d })); });
  req.setTimeout(timeoutMs || 50000, () => req.destroy(new Error('timeout')));
  req.on('error', reject); req.end(data); }); }

// ---- Free AI providers, tried in order until one answers -------------------
// 1) Free keys (no card): Gemini, Groq, OpenRouter. 2) Paid OpenAI if set.
// 3) No-key free fallbacks: LLM7, Pollinations (rate-limited, may be busy).
function aiProviders() {
  const list = [];
  if (envKey('GEMINI_API_KEY')) list.push('gemini');
  if (envKey('GROQ_API_KEY')) list.push('groq');
  if (envKey('OPENROUTER_API_KEY')) list.push('openrouter');
  if (envKey('OPENAI_API_KEY')) list.push('openai');
  list.push('llm7-free', 'pollinations-free');
  return list;
}
async function openAiStyle(host, pathName, key, model, messages, temperature, timeoutMs) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = 'Bearer ' + key;
  const r = await postJson(host, pathName, headers, { model, messages, temperature, max_tokens: 900 }, timeoutMs || 30000);
  if (r.code !== 200) throw new Error(host + ' HTTP ' + r.code);
  const j = JSON.parse(r.text);
  const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!text) throw new Error(host + ' empty reply');
  return String(text).replace(/<think>[\s\S]*?<\/think>/gi,'').trim();
}
async function geminiChat(messages, temperature) {
  const model = process.env.GEMINI_MODEL || 'gemini-flash-latest';
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  const contents = messages.filter(m => m.role !== 'system')
    .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user',
      parts: Array.isArray(m.content) ? m.content.map(part => {
        if (part && part.type === 'image_url' && part.image_url && part.image_url.url) {
          const mm = String(part.image_url.url).match(/^data:(image\/[a-z+]+);base64,(.+)$/);
          if (mm) return { inlineData: { mimeType: mm[1], data: mm[2] } };
          return { text: '[photo]' };
        }
        return { text: String((part && part.text) || '') };
      }) : [{ text: String(m.content || '') }] }));
  const payload = { contents, generationConfig: { temperature } };
  if (system) payload.systemInstruction = { parts: [{ text: system }] };
  const r = await postJson('generativelanguage.googleapis.com',
    '/v1beta/models/' + model + ':generateContent',
    { 'Content-Type': 'application/json', 'x-goog-api-key': envKey('GEMINI_API_KEY') }, payload);
  if (r.code !== 200) throw new Error('gemini HTTP ' + r.code);
  const j = JSON.parse(r.text);
  const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
  const text = parts && parts.map(p => p.text || '').join('');
  if (!text) throw new Error('gemini empty reply');
  return text.trim();
}
async function aiChat(messages, temperature, hasImage) {
  const errors = [];
  // v2.3: photos only go to vision-capable providers (key required);
  // text keeps the full free chain including no-key fallbacks.
  const chain = hasImage
    ? aiProviders().filter(n => ['gemini','groq','openrouter','openai','pollinations-free'].includes(n))
    : aiProviders();
  if (hasImage && !chain.length) {
    const e0 = new Error('no vision provider key set');
    e0.providers = ['vision: no GEMINI/GROQ/OPENROUTER/OPENAI key on server'];
    throw e0;
  }
  for (const name of chain) {
    try {
      if (name === 'gemini') return { reply: await geminiChat(messages, temperature), provider: name };
      if (name === 'groq') { // llama-3.3-70b-versatile was retired on Groq free tier (2026-08-16)
        const models = hasImage
          ? [process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b',
             'qwen/qwen3.6-27b']
          : [process.env.GROQ_MODEL || 'openai/gpt-oss-20b', 'openai/gpt-oss-120b'];
        let lastErr;
        for (const model of [...new Set(models)]) {
          try { return { reply: await openAiStyle('api.groq.com', '/openai/v1/chat/completions',
            envKey('GROQ_API_KEY'), model, messages, temperature, hasImage ? 45000 : 18000), provider: name + ':' + model }; }
          catch (e) { lastErr = e; if (/timeout/.test(e.message)) break; }
        }
        throw lastErr;
      }
      if (name === 'openrouter') return { reply: await openAiStyle('openrouter.ai', '/api/v1/chat/completions',
        envKey('OPENROUTER_API_KEY'), hasImage ? (process.env.OPENROUTER_VISION_MODEL || 'meta-llama/llama-4-scout:free') : (process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free'), messages, temperature), provider: name };
      if (name === 'openai') return { reply: await openAiStyle('api.openai.com', '/v1/chat/completions',
        envKey('OPENAI_API_KEY'), process.env.OPENAI_MODEL || 'gpt-4o-mini', messages, temperature), provider: name };
      if (name === 'llm7-free') return { reply: await openAiStyle('api.llm7.io', '/v1/chat/completions',
        '', process.env.LLM7_MODEL || 'gpt-oss:20b', messages, temperature, 15000), provider: name };
      if (name === 'pollinations-free') return { reply: await openAiStyle('text.pollinations.ai', '/openai',
        '', hasImage ? (process.env.POLLINATIONS_VISION_MODEL || 'openai') : (process.env.POLLINATIONS_MODEL || 'gpt-oss'), messages, temperature, hasImage ? 45000 : 15000), provider: name };
    } catch (e) { errors.push(name + ': ' + e.message); }
  }
  const err = new Error('all AI providers failed (' + errors.join('; ') + ')');
  err.providers = errors;
  throw err;
}

// ---- Free image generation (v2.4) -------------------------------------------
// Primary: Pollinations image service — free, no key, no money.
// Free limit ~1 image / 45s per network (HTTP 402 FREE_LIMIT when busy).
// Fallbacks only if a key is set: Gemini image, OpenAI image (paid).
function getBinary(host, pathName, headers, timeoutMs, redirects) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host, path: pathName, method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0 (RoshanServer)', ...(headers || {}) } },
      res => {
        if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location && (redirects||0) < 4) {
          res.resume();
          try { const u = new URL(res.headers.location);
            return resolve(getBinary(u.hostname, u.pathname + u.search, headers, timeoutMs, (redirects||0)+1));
          } catch (e) { return reject(e); }
        }
        const chunks = []; let total = 0;
        res.on('data', c => { total += c.length; if (total > 12e6) req.destroy(new Error('image too big')); else chunks.push(c); });
        res.on('end', () => resolve({ code: res.statusCode,
          type: String(res.headers['content-type'] || ''), buf: Buffer.concat(chunks) }));
      });
    req.setTimeout(timeoutMs || 90000, () => req.destroy(new Error('timeout')));
    req.on('error', reject); req.end();
  });
}

// v3.5: Pollinations Classic now returns 503 "at its limit, Retry after 10s"
// (also 402/429). Old code gave up on 503 -> user saw "image not made".
// Fix: wait the stated time and retry, try other free models, shrink size,
// and serialize image jobs so we never hit our own rate limit.
const sleep935 = ms => new Promise(r => setTimeout(r, ms));
let imageQueue935 = Promise.resolve();
function queueImage935(fn){ const run = imageQueue935.then(fn, fn); imageQueue935 = run.catch(()=>{}); return run; }
function retrySecs935(buf, dflt){ try{ const m=String(buf||'').match(/Retry after (\d+)\s*s/i); if(m) return Math.min(60,Math.max(5,+m[1])); }catch(e){} return dflt||12; }
async function pollinationsImage(prompt, size) {
  const dim = imageSize931(size);
  const models = ['flux','turbo','sana'];
  let waited = 0, lastRetry = 12, lastErr = '';
  for (let round = 0; round < 4; round++) {
    for (const model of models) {
      const scale = round >= 2 ? 0.75 : 1;
      const w = Math.round(dim.w*scale/16)*16, h = Math.round(dim.h*scale/16)*16;
      const seed = Math.floor(Math.random() * 1e9);
      const pathName = '/prompt/' + encodeURIComponent(prompt) +
        '?width=' + w + '&height=' + h + '&seed=' + seed + '&model=' + model + '&enhance=true&nologo=true&safe=true&private=true';
      try {
        const r = await getBinary('image.pollinations.ai', pathName, {}, 75000);
        if ([402,429,503,502].includes(r.code)) { lastRetry = retrySecs935(r.buf.toString('utf8'), 10+round*8); lastErr = model+' HTTP '+r.code; continue; }
        if (r.code !== 200 || !/^image\//.test(r.type) || r.buf.length < 3000) { lastErr = model+' HTTP '+r.code; continue; }
        return { image: 'data:' + r.type.split(';')[0] + ';base64,' + r.buf.toString('base64'), provider: 'pollinations-free-'+model };
      } catch(e){ lastErr = model+' '+e.message; }
    }
    if (round < 3 && waited + lastRetry <= 120) { waited += lastRetry+2; await sleep935((lastRetry+2)*1000); }
  }
  const e = new Error('pollinations busy ('+lastErr+'), retry after ' + lastRetry + 's');
  e.busy = true; e.retryAfter = lastRetry; throw e;
}
async function geminiImage(prompt, size) {
  prompt = prompt + ' Aspect ratio: ' + imageSize931(size).ratio + '.';
  const model = process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image';
  const r = await postJson('generativelanguage.googleapis.com',
    '/v1beta/models/' + model + ':generateContent',
    { 'Content-Type': 'application/json', 'x-goog-api-key': envKey('GEMINI_API_KEY') },
    { contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ['IMAGE'] } }, 90000);
  if (r.code !== 200) throw new Error('gemini image HTTP ' + r.code);
  const j = JSON.parse(r.text);
  const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts || [];
  const inline = parts.map(x => x.inlineData || x.inline_data).find(Boolean);
  if (!inline || !inline.data) throw new Error('gemini image empty');
  return { image: 'data:' + (inline.mimeType || inline.mime_type || 'image/png') + ';base64,' + inline.data,
    provider: 'gemini-image' };
}
async function openaiImage(prompt, size) {
  const r = await postJson('api.openai.com', '/v1/images/generations',
    { 'Content-Type': 'application/json', Authorization: 'Bearer ' + envKey('OPENAI_API_KEY') },
    { model: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1', prompt, size: imageSize931(size).openai }, 120000);
  if (r.code !== 200) throw new Error('openai image HTTP ' + r.code);
  const j = JSON.parse(r.text);
  const b64img = j.data && j.data[0] && j.data[0].b64_json;
  if (!b64img) throw new Error('openai image empty');
  return { image: 'data:image/png;base64,' + b64img, provider: 'openai-image' };
}
function imageProviders() {
  const list = ['pollinations-free'];
  if (envKey('GEMINI_API_KEY')) list.push('gemini-image');
  if (envKey('OPENAI_API_KEY')) list.push('openai-image');
  return list;
}

/* ---- v3.0 TRUE photo edit (img2img), like ChatGPT as free allows ----
   Order: Gemini true edit (if key) -> Pollinations key edit (if key) ->
   Pollinations classic img2img (klein/flux, photo hosted briefly on THIS
   server so the model can fetch it) -> vision-describe + recreate fallback.
   Temp photos: random token, memory only, deleted after 10 minutes. */
const tmpImages = new Map();
function hostTmpImage(dataUrl, req) {
  const m = String(dataUrl).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) return '';
  const token = crypto.randomBytes(18).toString('hex');
  tmpImages.set(token, { type: m[1], buf: Buffer.from(m[2], 'base64'), exp: Date.now() + 10 * 60 * 1000 });
  setTimeout(() => tmpImages.delete(token), 10 * 60 * 1000).unref?.();
  const base = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '') ||
    ((req && req.headers && req.headers.host) ? 'https://' + req.headers.host : 'https://roshan-server-i6us.onrender.com');
  return base + '/ai/tmp-image/' + token + '.jpg';
}
async function editInstructionEnglish(prompt) {
  let en = prompt;
  if (/[\u0600-\u06FF]/.test(prompt)) {
    try {
      const out = await aiChat([
        { role: 'system', content: 'Translate this photo-edit request to ONE short English instruction. Reply ONLY with the instruction. Keep exactly what to change; do not describe any photo.' },
        { role: 'user', content: prompt }], 0.2, false);
      const x = String(out.reply || '').trim().replace(/^["']|["']$/g, '');
      if (x && x.length > 2 && x.length < 500) en = x;
    } catch (e) {}
  }
  return 'Edit this exact photo: ' + en + '. Keep the same person, same face, same identity, same pose, same body, same clothes and same composition unless the instruction says to change them. Change ONLY what the instruction asks. Photorealistic, sharp focus, professional quality.';
}
async function pollinationsEdit(prompt, editImage, req, size) {
  const dim = imageSize931(size);
  const url = hostTmpImage(editImage, req);
  if (!url) throw new Error('cannot host photo');
  const errors = [];
  for (const model of ['klein', 'flux', 'sana']) {
    let waited = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const seed = Math.floor(Math.random() * 1e9);
      const pathName = '/prompt/' + encodeURIComponent(prompt) + '?model=' + model +
        '&image=' + encodeURIComponent(url) +
        '&width=' + dim.w + '&height=' + dim.h + '&seed=' + seed + '&enhance=false&nologo=true&safe=true&private=true';
      try {
        const r = await getBinary('image.pollinations.ai', pathName, {}, 120000);
        if ([402,429,503,502].includes(r.code)) {
          let retry = retrySecs935(r.buf.toString('utf8'), 12);
          try {  } catch (e) {}
          if (attempt < 2 && waited + retry <= 120) { waited += retry + 2; await new Promise(res => setTimeout(res, (retry + 2) * 1000)); continue; }
          const e = new Error('pollinations edit free limit, retry after ' + retry + 's'); e.busy = true; e.retryAfter = retry; throw e;
        }
        if (r.code !== 200 || !/^image\//.test(r.type) || r.buf.length < 3000) throw new Error(model + ' HTTP ' + r.code);
        return { image: 'data:' + r.type.split(';')[0] + ';base64,' + r.buf.toString('base64'), provider: 'pollinations-edit-' + model, edited: true };
      } catch (e) { if (e.busy) throw e; errors.push(e.message); break; }
    }
  }
  throw new Error('pollinations edit failed (' + errors.join('; ') + ')');
}
async function geminiEdit(prompt, editImage, size) {
  prompt = prompt + ' Aspect ratio: ' + imageSize931(size).ratio + '.';
  const m = String(editImage).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) throw new Error('bad photo');
  const model = process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image';
  const r = await postJson('generativelanguage.googleapis.com',
    '/v1beta/models/' + model + ':generateContent',
    { 'Content-Type': 'application/json', 'x-goog-api-key': envKey('GEMINI_API_KEY') },
    { contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType: m[1], data: m[2] } }] }],
      generationConfig: { responseModalities: ['IMAGE'] } }, 120000);
  if (r.code !== 200) throw new Error('gemini edit HTTP ' + r.code);
  const j = JSON.parse(r.text);
  const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts || [];
  const inline = parts.map(x => x.inlineData || x.inline_data).find(Boolean);
  if (!inline || !inline.data) throw new Error('gemini edit empty');
  return { image: 'data:' + (inline.mimeType || inline.mime_type || 'image/png') + ';base64,' + inline.data, provider: 'gemini-edit', edited: true };
}
function postMultipart(host, pathName, headers, fields, fileField, fileName, fileType, fileBuf, timeoutMs) {
  return new Promise((resolve, reject) => {
    const boundary = '----roshan' + crypto.randomBytes(8).toString('hex');
    const chunks = [];
    for (const [k, v] of Object.entries(fields)) chunks.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + '\r\n'));
    chunks.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + fileField + '"; filename="' + fileName + '"\r\nContent-Type: ' + fileType + '\r\n\r\n'));
    chunks.push(fileBuf); chunks.push(Buffer.from('\r\n--' + boundary + '--\r\n'));
    const data = Buffer.concat(chunks);
    const req = https.request({ host, path: pathName, method: 'POST',
      headers: { ...headers, 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': data.length } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ code: res.statusCode, text: d, type: res.headers['content-type'] || '' })); });
    req.setTimeout(timeoutMs || 120000, () => req.destroy(new Error('timeout')));
    req.on('error', reject); req.end(data);
  });
}
async function pollinationsKeyEdit(prompt, editImage, size) {
  const m = String(editImage).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) throw new Error('bad photo');
  const key = envKey('POLLINATIONS_API_KEY');
  const errors = [];
  for (const model of ['kontext', 'klein']) {
    const r = await postMultipart('gen.pollinations.ai', '/v1/images/edits',
      { Authorization: 'Bearer ' + key },
      { model, prompt, n: '1', size: imageSize931(size).openai, response_format: 'b64_json' },
      'image[]', 'photo.jpg', m[1], Buffer.from(m[2], 'base64'), 150000);
    if (r.code === 200) {
      try { const j = JSON.parse(r.text); const b = j.data && j.data[0] && (j.data[0].b64_json || j.data[0].b64);
        if (b) return { image: 'data:image/png;base64,' + b, provider: 'pollinations-key-edit-' + model, edited: true }; } catch (e) {}
      errors.push(model + ' empty');
    } else errors.push(model + ' HTTP ' + r.code);
  }
  throw new Error('pollinations key edit failed (' + errors.join('; ') + ')');
}
async function makeImage(prompt, editImage, req, size) {
  const dim = imageSize931(size);
  // Pashto/Dari prompt -> English image prompt via free chat AI (best effort)
  let english = prompt;
  if (editImage) {
    const instruction = await editInstructionEnglish(prompt);
    const editErrors = [];
    const tries = [];
    if (envKey('GEMINI_API_KEY')) tries.push(() => geminiEdit(instruction, editImage, size));
    if (envKey('POLLINATIONS_API_KEY')) tries.push(() => pollinationsKeyEdit(instruction, editImage, size));
    tries.push(() => pollinationsEdit(instruction, editImage, req, size));
    for (const fn of tries) {
      try { const out = await fn(); return { ...out, prompt: instruction }; }
      catch (e) { editErrors.push(e.message); if (e.busy) { /* still try recreate below */ } }
    }
    console.error('true edit failed, recreate fallback:', editErrors.join('; '));
    english = instruction;
    // Photo edit: vision describes the photo + requested change, then
    // free image model creates the edited version (new image, similar).
    try {
      const out = await aiChat([
        { role: 'system', content: 'You create ONE detailed English prompt for an AI image generator to EDIT/recreate the user photo with their requested change. Describe the photo subjects, pose, clothes, background and colours accurately, then apply ONLY the requested change. Reply ONLY with the English image prompt, ultra detailed, sharp focus, professional quality.' },
        { role: 'user', content: [{ type: 'text', text: 'Edit request: ' + prompt }, { type: 'image_url', image_url: { url: editImage } }] }], 0.4, true);
      const tx = String(out.reply || '').trim();
      if (tx && tx.length > 10 && tx.length < 1200) english = tx;
    } catch (e) { /* fall through */ }
  } else {
    try {
      const out = await aiChat([
        { role: 'system', content: 'You turn a user request in ANY language into ONE detailed English prompt for a top AI image generator, ChatGPT-quality as free allows. Reply ONLY with the English image prompt, no quotes, no explanation. Keep the user meaning, subject, style, colours, place and mood exactly; never change who/what it is. Add subject detail, setting, foreground/background, lighting, camera or art style as fits, correct anatomy and hands, natural proportions, sharp focus, rich detail, professional composition, beautiful colours. Aspect ratio ' + dim.ratio + '. No watermark. No text, letters or logo unless the user asked for text/logo/poster.' },
        { role: 'user', content: prompt }], 0.4, false);
      const t = String(out.reply || '').trim().replace(/^["']|["']$/g, '');
      if (t && t.length > 3 && t.length < 900) english = t;
    } catch (e) { /* fall back to original prompt */ }
  }
  english = String(english || prompt).trim() + ', masterpiece, ultra-detailed, sharp focus, correct anatomy and hands, natural proportions, professional composition, rich beautiful colours, high quality, no watermark' + (/logo|poster|text|writing|لوګو|پوسټر|متن|نوشته/i.test(prompt) ? '' : ', no text');
  const errors = []; let busyErr = null;
  for (const name of imageProviders()) {
    try {
      const out = name === 'pollinations-free' ? await pollinationsImage(english, size)
        : name === 'gemini-image' ? await geminiImage(english, size)
        : await openaiImage(english, size);
      return { ...out, prompt: english, edited: !!out.edited, size: dim.name, width: dim.w, height: dim.h };
    } catch (e) { errors.push(name + ': ' + e.message); if (e.busy) busyErr = e; }
  }
  const err = new Error('all image providers failed (' + errors.join('; ') + ')');
  err.providers = errors; err.busy = !!busyErr;
  err.retryAfter = busyErr ? busyErr.retryAfter : 0;
  throw err;
}
const IMAGE_BUSY = 'وړیا عکس اوس بوخت دی، یوه دقیقه وروسته بیا هڅه وکړه. (Free image making is busy, try again in 1 minute.)';



// ---- v2.9 clean math: LaTeX -> plain symbols, NO code look -------------
// \[ \] \( \) removed, \frac{a}{b} -> (a)/(b), \sqrt{x} -> √(x),
// \approx ≈, \ge ≥, \pm ±, \cdot ×, ^2 ², \text{..}/\boxed{..} keep words.
function bracedMath(s, i) {
  let d = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '{') d++;
    else if (s[j] === '}') { d--; if (d === 0) return [s.slice(i + 1, j), j + 1]; }
  }
  return [s.slice(i + 1), s.length];
}
function argMath(s, i) {
  while (i < s.length && s[i] === ' ') i++;
  if (i >= s.length) return ['', i];
  if (s[i] === '{') return bracedMath(s, i);
  if (s[i] === '\\') {
    const m = s.slice(i).match(/^\\([a-zA-Z]+|.)/);
    if (m) return [m[0], i + m[0].length];
  }
  return [s[i], i + 1];
}
function supSubMath(t, sup) {
  const map = sup
    ? { '0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','+':'⁺','-':'⁻','=':'⁼','(':'⁽',')':'⁾','n':'ⁿ','i':'ⁱ','x':'ˣ' }
    : { '0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉','+':'₊','-':'₋','=':'₌','(':'₍',')':'₎','a':'ₐ','e':'ₑ','i':'ᵢ','n':'ₙ','x':'ₓ' };
  let out = '';
  for (const ch of t) { if (!map[ch]) return null; out += map[ch]; }
  return out || null;
}
function cleanMathReply(text) {
  const s = String(text == null ? '' : text)
    .replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '').replace(/`/g, '');
  const sym = { approx:'≈', ge:'≥', geq:'≥', geqslant:'≥', le:'≤', leq:'≤', leqslant:'≤',
    pm:'±', mp:'∓', cdot:'×', times:'×', div:'÷', ne:'≠', neq:'≠', equiv:'≡',
    Rightarrow:'⇒', rightarrow:'→', leftarrow:'←', leftrightarrow:'↔',
    infty:'∞', pi:'π', theta:'θ', alpha:'α', beta:'β', gamma:'γ', delta:'δ',
    Delta:'Δ', lambda:'λ', mu:'μ', sigma:'σ', phi:'φ', omega:'ω', Omega:'Ω',
    sum:'Σ', prod:'Π', int:'∫', in:'∈', notin:'∉', subset:'⊂', cup:'∪', cap:'∩',
    ldots:'…', cdots:'…', dots:'…', circ:'°', degree:'°', angle:'∠', perp:'⊥',
    parallel:'∥', propto:'∝', sim:'∼', cong:'≅', forall:'∀', exists:'∃',
    quad:' ', qquad:'  ', enspace:' ', thinspace:' ', medspace:' ' };
  const keep = { sin:1, cos:1, tan:1, cot:1, sec:1, csc:1, log:1, ln:1, lim:1,
    max:1, min:1, exp:1, det:1, gcd:1, lcm:1 };
  let out = '', i = 0;
  while (i < s.length) {
    const two = s.slice(i, i + 2);
    if (two === '\\[' || two === '\\]' || two === '\\(' || two === '\\)' || two === '$$') { i += 2; continue; }
    if (s[i] === '\\' && i + 1 < s.length) {
      const m = s.slice(i).match(/^\\([a-zA-Z]+|.)/);
      if (!m) { i++; continue; }
      const cmd = m[1]; i += m[0].length;
      if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
        let r = argMath(s, i); const a = r[0]; i = r[1];
        r = argMath(s, i); const b = r[0]; i = r[1];
        out += '(' + cleanMathReply(a).trim() + ')/(' + cleanMathReply(b).trim() + ')'; continue;
      }
      if (cmd === 'sqrt') {
        while (i < s.length && s[i] === ' ') i++;
        if (s[i] === '[') { const e = s.indexOf(']', i); i = e < 0 ? s.length : e + 1; }
        const r = argMath(s, i); i = r[1];
        out += '√(' + cleanMathReply(r[0]).trim() + ')'; continue;
      }
      if (['text','textbf','textit','boxed','mathrm','mathbf','mathit','mbox',
           'operatorname','color','underline','overline'].includes(cmd)) {
        const r = argMath(s, i); i = r[1];
        if (cmd !== 'color') out += cleanMathReply(r[0]);
        continue;
      }
      if (['left','right','big','Big','bigg','Bigg','displaystyle','limits','nolimits'].includes(cmd)) continue;
      if (Object.prototype.hasOwnProperty.call(sym, cmd)) { out += sym[cmd]; continue; }
      if (keep[cmd]) { out += cmd; continue; }
      if (cmd.length === 1) {
        if (cmd === '\\') out += '\n';
        else if (',;:! '.includes(cmd)) out += ' ';
        else out += cmd;
        continue;
      }
      continue; // unknown LaTeX command: drop it, keep its argument text
    }
    if (s[i] === '^' || s[i] === '_') {
      const sup = s[i] === '^'; i++;
      const r = argMath(s, i); i = r[1];
      if (r[0] === '\\circ') { out += '°'; continue; }
      const a = cleanMathReply(r[0]);
      const b = supSubMath(a, sup);
      out += b !== null ? b : (sup ? '^' : '_') + '(' + a + ')';
      continue;
    }
    if (s[i] === '{' || s[i] === '}' || s[i] === '$') { i++; continue; }
    out += s[i]; i++;
  }
  return out.replace(/[ \t]{2,}/g, ' ')
    .replace(/ +\n/g, '\n').replace(/\n +/g, '\n')
    .replace(/([0-9A-Za-z\)\u00B2\u00B3])=([0-9A-Za-z\(\-])/g, '$1 = $2')
    .replace(/\n{3,}/g, '\n\n');
}

// ---- v3.4 math layout: one step per line, left-aligned in app ------------
function normalizeMath933(text) {
  let t = String(text || '')
    .replace(/!?\[[^\]]*\]\(data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+\)/gi, '')
    .replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/gi, '')
    .replace(/\b[A-Za-z0-9+/]{120,}={0,2}\b/g, '');
  const out = [];
  for (let line of t.split('\n')) {
    line = line.trim();
    if (!line) { out.push(''); continue; }
    // "Pashto explanation: x = ..." -> two lines
    const ci = Math.max(line.lastIndexOf(':'), line.lastIndexOf('：'));
    if (ci > 0 && /[\u0600-\u06FF]/.test(line.slice(0, ci))) {
      const suf = line.slice(ci + 1).trim();
      if (/^[A-Za-z0-9\s√²³≈≥≤±×÷()+\-*/=<>.,π%]+$/.test(suf) && /[=√]/.test(suf) &&
          !/^(ځواب|جواب|پایله|نتیجه)$/.test(line.slice(0, ci).trim().replace(/^✅\s*/, ''))) {
        out.push(line.slice(0, ci).trim());
        out.push(suf.replace(/\s*([=≈≥≤≠<>])\s*/g, ' $1 ').trim());
        continue;
      }
    }
    if (/^[A-Za-z0-9\s√²³≈≥≤±×÷()+\-*/=<>.,π%]+$/.test(line) && /[=√]/.test(line))
      line = line.replace(/\s*([=≈≥≤≠<>])\s*/g, ' $1 ').replace(/\s+/g, ' ').trim();
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// ---- v3.4: preserve display LaTeX for app math renderer -----------------
function normalizeMath934(text) {
  let t = String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/!?\[[^\]]*\]\(data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+\)/gi, '')
    .replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/gi, '')
    .replace(/\b[A-Za-z0-9+/]{120,}={0,2}\b/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1');
  // multi-line display blocks -> one line each
  // v3.6: no dollar signs ever (user screenshot $Weight...$)
  t = t.replace(/\$\$([\s\S]*?)\$\$/g, (m, g) => '\n' + g.replace(/\s*\n\s*/g, ' ').trim() + '\n')
       .replace(/\\\[([\s\S]*?)\\\]/g, (m, g) => '\n' + g.replace(/\s*\n\s*/g, ' ').trim() + '\n')
       .replace(/\$([^$\n]{1,200})\$/g, '$1').replace(/\$/g, '')
       .replace(/\\text\{([^}]*)\}/g, '$1').replace(/\\times/g, '×')
       .replace(/^#{1,6}\s*/gm, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}
// ---- end clean math ------------------------------------------------------


// v3.1: every-language detection + image sizes
function detectLanguage931(text) {
  const t = String(text || '');
  const count = re => (t.match(re) || []).length;
  const scores = {
    ps: count(/[ټډړږښځڅېۍ]/g) * 4 + count(/(^|\s)(زه|ته|دی|ده|دي|او|په|له|څه|کوم|چې|کې|نه|هو|ښه|مننه|سلام|جوړ|کړه|راکړه|ووایه|پښتو)(?=\s|$|[؟?.!,])/g) * 2,
    fa: count(/(^|\s)(من|تو|است|هست|می|نمی|چه|چرا|چگونه|برای|این|آن|سلام|تشکر|دری|فارسی|بساز|بگو)(?=\s|$|[؟?.!,])/g) * 2 + count(/می‌|نمی‌/g) * 3,
    ur: count(/[ٹڈڑےھ]/g) * 4 + count(/(^|\s)(میں|آپ|ہے|ہیں|کیا|کیوں|کیسے|اور|اردو|شکریہ|بناؤ|بتاؤ)(?=\s|$|[؟?.!,])/g) * 2,
    ar: count(/(^|\s)(أنا|أنت|هو|هي|في|من|إلى|ما|لماذا|كيف|العربية|شكرا|اصنع|قل)(?=\s|$|[؟?.!,])/g) * 2 + count(/[ةؤئ]/g),
    en: count(/[A-Za-z]/g) / 8 + count(/\b(the|is|are|what|why|how|please|make|tell|english|hello|thanks)\b/gi) * 2,
    hi: count(/[\u0900-\u097F]/g), zh: count(/[\u4E00-\u9FFF]/g),
    ru: count(/[\u0400-\u04FF]/g), tr: count(/[çşğİı]/g) * 2 + count(/\b(merhaba|nasıl|teşekkür|yap)\b/gi) * 2
  };
  let best = 'ps', val = 0;
  for (const [k, v] of Object.entries(scores)) if (v > val) { best = k; val = v; }
  if (!val && /[\u0600-\u06FF]/.test(t)) best = 'ps';
  const names = { ps:'Pashto (پښتو)', fa:'Dari/Persian (دری/فارسی)', ur:'Urdu (اردو)', ar:'Arabic (العربية)', en:'English', hi:'Hindi', zh:'Chinese', ru:'Russian', tr:'Turkish' };
  return { code: best, name: names[best] || best };
}
function imageSize931(size) {
  const k = String(size || '').toLowerCase();
  if (/portrait|story|reel|vertical|phone|9:16|اوږد|عمودی/.test(k)) return { name:'portrait', w:832, h:1472, ratio:'9:16 portrait', openai:'1024x1536' };
  if (/landscape|wide|16:9|پراخ|افقی/.test(k)) return { name:'landscape', w:1472, h:832, ratio:'16:9 landscape', openai:'1536x1024' };
  if (/poster|4:5/.test(k)) return { name:'poster', w:1024, h:1280, ratio:'4:5 poster', openai:'1024x1536' };
  return { name:'square', w:1024, h:1024, ratio:'1:1 square', openai:'1024x1024' };
}

// v3.1: AI knows the whole app + who made it; clean Pashto format
// (no markdown tables, no |, no **). Injected into every /ai/chat.
const APP_KNOWLEDGE =
  "APP KNOWLEDGE — you are the online AI Chat inside the Android app " +
  "'English for Afghan People' (v9.32), made/created by Rafiullah Roshaan. " +
  "If asked who made this app, answer: Rafiullah Roshaan made it. " +
  "His exact full photo is embedded in the app in Settings > My information, and the app AI Chat shows that exact photo in the chat bubble when asked for the owner/creator photo (Pashto/Dari/English). Never claim a generated image is him. " +
  "The app teaches English to Afghan learners from zero to professional, mostly " +
  "100% offline; only this AI Chat is online and needs a little internet. " +
  "Bottom menus: Home, Path, Topics, Academy, Tests, Account. " +
  "Content: 51,736 English words with Pashto meaning, pronunciation and examples; " +
  "30,000 sentences; over 2,200 Islamic words; 92 dialogues; 63 grammar topics; " +
  "12 tenses; 60 Path lessons; IELTS 60 lessons and TOEFL 60 lessons; 199 verbs; " +
  "25 stories; exams (100 marks, pass 60). Academy: Math, Chemistry, Physics, " +
  "Biology and English, Grades 1-12, lessons in order, exam after lessons, " +
  "certificate after passing, each grade its own certificate design. " +
  "Smart Tutor is a SEPARATE offline helper inside the app (not you): it answers " +
  "word meanings, translation and maths offline. You are the separate online AI Chat: " +
  "you answer questions in the user language, explain photos the user sends, make new images of every kind and edit photos, " +
  "talk by voice call and voice messages (online through this server). " +
  "PHOTO MEMORY: the app remembers the last photo in the current AI chat (uploaded, explained, generated or edited). Edit requests like 'ښکلی یی کړه' / 'make it beautiful' / 'زیبا کن' are sent by the app to the real photo-edit path with that remembered photo. If the request context says a photo was already provided in this chat, NEVER say no photo was uploaded and never ask the user to upload it again; the photo is already there. " +
  "NEVER output raw base64, data:image URLs or markdown image code in a reply; describe images in words only. " +
  "Other features: certificates with signature and gold seal, " +
  "pronunciation score, daily challenge, competition with friends, study plan, " +
  "travel/job English, CV builder, listening tests, app lock, 80+ Settings options, " +
  "languages Pashto/Dari/English, works on old and weak phones. " +
  "When the user asks about the app, explain from this knowledge and tell them " +
  "exactly where to tap (which bottom menu, then which option). Never invent a " +
  "feature that is not listed here; if unsure, say so honestly in the user language. " +
  "LANGUAGE: detect the language and script of the user last message and reply in that same language and script: Pashto, Dari, English, Urdu, Arabic, Hindi, Turkish, Russian, Chinese or any other. If mixed, follow the main language. If user asks another language, use that. Keep names and English-learning examples in English when teaching. Simple clear words. ACCURACY: think carefully before answering; for math/science: explanation in user language separate, each equation as display LaTeX $$...$$ on its own line, calculate carefully and check, final answer boxed $$\\boxed{...}$$ on its own last line; separate facts from guesses, never invent facts, dates, prices, news or app features; if unsure or information may be old, say so honestly in user language and give the safest useful answer. For health, money or safety, be careful and suggest a qualified person when needed. FORMAT: Do NOT use markdown tables, do NOT use " +
  "the | character, do NOT use ** stars. Use short paragraphs, simple numbered " +
  "lines like '1. ...' and short headings. Keep English words in English letters. " +
  "MATH FORMAT (very important, like ChatGPT): explanation in the user language " +
  "on its own line, then each equation/step on its OWN line as display LaTeX " +
  "between $$ and $$ (the app renders it centered and beautiful), never mixed " +
  "inside a sentence. Use \\frac{a}{b} stacked fractions, \\int_0^1 integrals " +
  "with limits, \\sqrt{x}, \\lim_{x\\to 0}, \\pi, \\theta, ^2, _2. Chemistry " +
  "subscripts e.g. $$2H_2 + O_2 \\to 2H_2O$$. End with final answer boxed: " +
  "$$\\boxed{x = 2}$$. Example: explanation / $$x^2-5x+6=0$$ / " +
  "$$(x-2)(x-3)=0$$ / $$\\boxed{x=2 \\text{ or } x=3}$$.";


// ---- v2.9 VOICE: transcription + spoken reply (online, free) -------------
// POST /ai/transcribe {audio:"data:audio/mp4;base64,...", language:"ps"}
//   -> Groq Whisper (free, same GROQ_API_KEY already in Render; Pashto ps
//      supported) with OpenAI Whisper fallback only if that key is set.
// POST /ai/tts {text, lang} -> spoken MP3 (data URL). Pashto/Dari script is
//   read with the close Urdu voice (no free Pashto TTS voice exists; the
//   app says this honestly), English text with an English voice.
const VOICE_BUSY = 'غږ اوس ونه پېژندل شو. انټرنېټ وګوره او بیا هڅه وکړه. (Voice was not recognized. Check internet and try again.)';
function voiceProviders() {
  const list = [];
  if (envKey('GROQ_API_KEY')) list.push('groq-whisper');
  if (envKey('OPENAI_API_KEY')) list.push('openai-whisper');
  return list;
}
function postMultipart(host, pathName, headers, fields, fileField, filename, mime, buf, timeoutMs) {
  return new Promise((resolve, reject) => {
    const boundary = '----roshan' + crypto.randomBytes(12).toString('hex');
    const parts = [];
    for (const [k, v] of Object.entries(fields))
      parts.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + '\r\n'));
    parts.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + fileField +
      '"; filename="' + filename + '"\r\nContent-Type: ' + mime + '\r\n\r\n'));
    parts.push(buf);
    parts.push(Buffer.from('\r\n--' + boundary + '--\r\n'));
    const data = Buffer.concat(parts);
    const req = https.request({ host, path: pathName, method: 'POST',
      headers: { ...headers, 'Content-Type': 'multipart/form-data; boundary=' + boundary,
        'Content-Length': data.length } },
      res => { let d = ''; res.on('data', c => d += c);
        res.on('end', () => resolve({ code: res.statusCode, text: d })); });
    req.setTimeout(timeoutMs || 60000, () => req.destroy(new Error('timeout')));
    req.on('error', reject); req.end(data);
  });
}
async function transcribeAudio(buf, mime, language) {
  const ext = /3gpp|amr/.test(mime) ? '3gp' : /mpeg|mp3/.test(mime) ? 'mp3'
    : /wav/.test(mime) ? 'wav' : /ogg/.test(mime) ? 'ogg' : 'm4a';
  const errors = [];
  const tries = [];
  if (envKey('GROQ_API_KEY')) tries.push({ name: 'groq-whisper', host: 'api.groq.com',
    path: '/openai/v1/audio/transcriptions', key: envKey('GROQ_API_KEY'),
    model: process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo' });
  if (envKey('OPENAI_API_KEY')) tries.push({ name: 'openai-whisper', host: 'api.openai.com',
    path: '/v1/audio/transcriptions', key: envKey('OPENAI_API_KEY'),
    model: process.env.OPENAI_WHISPER_MODEL || 'whisper-1' });
  if (!tries.length) {
    const e = new Error('no voice key set');
    e.providers = ['voice: no GROQ_API_KEY on server (free key, set it in Render Environment)'];
    throw e;
  }
  for (const t of tries) {
    try {
      const fields = { model: t.model, response_format: 'json' };
      if (language) fields.language = language;
      const r = await postMultipart(t.host, t.path,
        { Authorization: 'Bearer ' + t.key }, fields, 'file', 'voice.' + ext, mime, buf, 90000);
      if (r.code !== 200) throw new Error(t.name + ' HTTP ' + r.code);
      const j = JSON.parse(r.text);
      const text = String(j.text || '').trim();
      if (!text) throw new Error(t.name + ' empty transcript');
      return { text, provider: t.name };
    } catch (e) { errors.push(t.name + ': ' + e.message); }
  }
  const err = new Error('all voice providers failed (' + errors.join('; ') + ')');
  err.providers = errors; throw err;
}
function ttsChunks(text) {
  const clean = cleanMathReply(String(text || '')).replace(/[*#|_`>]/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF]/gu, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 900);
  const chunks = []; let rest = clean;
  while (rest.length > 180) {
    let cut = rest.lastIndexOf(' ', 180);
    if (cut < 60) cut = 180;
    chunks.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}
async function speakText(text, lang) {
  const chunks = ttsChunks(text);
  if (!chunks.length) { const e = new Error('empty text'); e.bad = true; throw e; }
  // Pashto/Dari (Arabic script): no free Pashto TTS voice; Urdu voice reads
  // the same script closely. English text: English voice.
  const joined = chunks.join(' ');
  const det = detectLanguage931(joined).code;
  const want = ['ps','fa','ur','en','ar','hi','tr','ru','zh'].includes(lang) ? lang : det;
  const tl = want === 'ps' || want === 'fa' ? 'ur' : want; // no free Pashto/Dari voice; Urdu reads script closely
  const bufs = [];
  for (const chunk of chunks) {
    const r = await getBinary('translate.googleapis.com',
      '/translate_tts?ie=UTF-8&client=gtx&tl=' + tl + '&q=' + encodeURIComponent(chunk), {}, 30000);
    if (r.code !== 200 || !/audio/.test(r.type) || r.buf.length < 500)
      throw new Error('tts HTTP ' + r.code + ' ' + r.type);
    bufs.push(r.buf);
  }
  return { audio: 'data:audio/mpeg;base64,' + Buffer.concat(bufs).toString('base64'),
    provider: 'server-tts-' + tl, voice: tl === 'ur' ? 'urdu-close-to-pashto' : 'english' };
}

const AI_BUSY = 'وړیا AI اوس بوخت دی، یوه دقیقه وروسته بیا هڅه وکړه. (Free AI is busy now, try again in 1 minute.)';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const p = url.pathname;
  if (req.method === 'OPTIONS') return send(res, 200, {});
  if (p.startsWith('/ai/tmp-image/')) {
    const token = p.slice('/ai/tmp-image/'.length).replace(/\.jpg$/, '');
    const item = tmpImages.get(token);
    if (!item || item.exp < Date.now()) { res.writeHead(404); return res.end('gone'); }
    res.writeHead(200, { 'Content-Type': item.type, 'Content-Length': item.buf.length, 'Cache-Control': 'no-store' });
    return res.end(item.buf);
  }
  if (API_KEY && p !== '/health' && req.headers['x-api-key'] !== API_KEY) return send(res, 401, { error: 'bad api key' });
  try {
    if (p === '/health') return send(res, 200, { service: 'Roshan Server', version: '3.6',
      ai: true, aiProviders: aiProviders(),
      vision: !!(envKey('GEMINI_API_KEY') || envKey('GROQ_API_KEY') || envKey('OPENROUTER_API_KEY') || envKey('OPENAI_API_KEY')),
      visionProviders: aiProviders().filter(n => ['gemini','groq','openrouter','openai'].includes(n)),
      aiKey: !!(envKey('GEMINI_API_KEY') || envKey('GROQ_API_KEY') || envKey('OPENROUTER_API_KEY') || envKey('OPENAI_API_KEY')),
      image: true, imageProviders: imageProviders(), imageEdit: true, imageEditProviders: ['pollinations-edit-klein','pollinations-edit-flux'].concat(envKey('GEMINI_API_KEY')?['gemini-edit']:[]).concat(envKey('POLLINATIONS_API_KEY')?['pollinations-key-edit']:[]),
      voice: voiceProviders().length > 0, voiceProviders: voiceProviders(), tts: true, languages: ['ps','fa','en','ur','ar','hi','tr','ru','zh'], imageSizes: ['square','portrait','landscape','poster'],
      payments: !!process.env.STRIPE_SECRET_KEY });
    if (p === '/auth/register' || p === '/auth/login') {
      const b = await body(req); const email = String(b.email || '').toLowerCase().trim();
      if (!email.includes('@') || String(b.password || '').length < 6) return send(res, 400, { error: 'email and password (6+) required' });
      if (p === '/auth/register') {
        if (db.users.find(u => u.email === email)) return send(res, 409, { error: 'account already exists, sign in' });
        const salt = crypto.randomBytes(16).toString('hex');
        const user = { id: crypto.randomUUID(), name: String(b.name || ''), email, salt, pw: hash(b.password, salt), plan: 'free', created: Date.now() };
        db.users.push(user); save();
        return send(res, 200, { token: sign(user), user: { name: user.name, email, plan: user.plan } });
      }
      const user = db.users.find(u => u.email === email);
      if (!user || hash(b.password, user.salt) !== user.pw) return send(res, 401, { error: 'wrong email or password' });
      return send(res, 200, { token: sign(user), user: { name: user.name, email, plan: user.plan } });
    }
    if (p === '/templates') { // marketplace catalogue (replace with DB rows in production)
      const cats = ['poster', 'logo', 'ad', 'social', 'text'], out = [];
      for (let i = 0; i < 120; i++) out.push({ id: i + 1, name: cats[i % 5] + ' template ' + (i + 1), category: cats[i % 5],
        template: i % 12, icon: i % 12, ratio: i % 4, premium: i % 4 === 0 });
      return send(res, 200, { templates: out });
    }
    if (p === '/admin/stats') {
      if (!ADMIN_TOKEN || req.headers['x-admin-token'] !== ADMIN_TOKEN) return send(res, 403, { error: 'admin token required' });
      return send(res, 200, { users: db.users.length, premium: db.users.filter(u => u.plan === 'premium').length,
        projects: Object.values(db.projects).reduce((a, x) => a + x.length, 0), templates: 120 });
    }
    if (p === '/ai/chat') {
      // Online AI chat for English for Afghan People — separate from the
      // offline Smart Tutor. No user account needed; app API_KEY check applies.
      // Free providers are tried in order (see aiProviders above), so this
      // works with no money: free Gemini/Groq/OpenRouter key, or no-key
      // LLM7/Pollinations fallback.
      const b = await body(req);
      const msgs = Array.isArray(b.messages) ? b.messages.slice(-12) : [];
      if (!msgs.length) return send(res, 400, { error: 'messages required' });
      // v2.3 photo: data URL in b.image or image_url part in a message
      let image = typeof b.image === 'string' ? b.image : '';
      if (!image) for (const m of msgs) if (Array.isArray(m.content))
        for (const part of m.content)
          if (part && part.type === 'image_url' && part.image_url) image = String(part.image_url.url || '');
      if (image && !/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image))
        return send(res, 400, { error: 'bad image: send a jpeg/png/webp data URL' });
      if (image.length > 4000000)
        return send(res, 413, { error: 'photo too big' });
      const clean = msgs.map(m => {
        const role = ['system','user','assistant'].includes(m.role) ? m.role : 'user';
        if (Array.isArray(m.content)) return { role, content: m.content.map(part =>
          part && part.type === 'image_url'
            ? { type: 'image_url', image_url: { url: image } }
            : { type: 'text', text: String((part && part.text) || '').slice(0, 8000) }) };
        return { role, content: String(m.content || '').slice(0, 8000) };
      });
      if (image && !clean.some(m => Array.isArray(m.content))) {
        const lastUser = [...clean].reverse().find(m => m.role === 'user');
        const text = lastUser ? String(lastUser.content || 'Explain this photo.') : 'Explain this photo.';
        if (lastUser) lastUser.content = [{ type: 'text', text },
          { type: 'image_url', image_url: { url: image } }];
        else clean.push({ role: 'user', content: [{ type: 'text', text },
          { type: 'image_url', image_url: { url: image } }] });
      }
      const lastUserMsg = [...clean].reverse().find(m => m.role === 'user');
      const lastText = lastUserMsg ? (Array.isArray(lastUserMsg.content)
        ? lastUserMsg.content.map(x => x && x.text || '').join(' ') : String(lastUserMsg.content || '')) : '';
      const detected931 = detectLanguage931(lastText);
      const hasPhoto932 = !!(image || b.hasPhoto || b.lastPhoto);
      const photoRule932 = hasPhoto932
        ? ' PHOTO CONTEXT: a photo was already provided in this chat and the app remembers it. Never claim no photo was uploaded, never ask the user to upload it again. If they ask to edit/beautify/change it, the app edits that remembered photo.'
        : '';
      const langRule931 = ' REPLY LANGUAGE: The user last message is mainly ' + detected931.name +
        '. Reply in that same language and script, unless the user explicitly asks for another language.';
      const sysMsg = clean.find(m => m.role === 'system');
      if (sysMsg) {
        if (!String(sysMsg.content).includes('APP KNOWLEDGE'))
          sysMsg.content = APP_KNOWLEDGE + langRule931 + photoRule932 + ' ' + String(sysMsg.content || '');
      } else {
        clean.unshift({ role: 'system', content: APP_KNOWLEDGE + langRule931 + photoRule932 +
          ' Explain simply with examples. If unsure, say so honestly.' });
      }
      if (sysMsg && !String(sysMsg.content).includes('REPLY LANGUAGE:')) sysMsg.content += langRule931;
      if (sysMsg && photoRule932 && !String(sysMsg.content).includes('PHOTO CONTEXT:')) sysMsg.content += photoRule932;
      try {
        const out = await aiChat(clean, 0.35, !!image);
        const cleanReply = normalizeMath934(String(out.reply || '')
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .replace(/!?\[[^\]]*\]\(data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+\)/g, '🎨')
          .replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g, '🎨')
          .replace(/!\[([^\]]*)\]\(https?:\/\/[^)\s]+\)/g, '$1'))
          .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          .trim();
        return send(res, 200, { reply: cleanReply, provider: out.provider, vision: !!image, language: detected931.code });
      } catch (e) { console.error('ai/chat failed:', e.message); return send(res, 502, { error: AI_BUSY, details: e.providers || [] }); }
    }
    if (p === '/ai/transcribe') {
      // v2.8 voice message / call: recorded audio -> text (Groq Whisper
      // free, Pashto ps). No account needed; app API_KEY check applies.
      const b = await body(req);
      const audio = typeof b.audio === 'string' ? b.audio : '';
      const m = audio.match(/^data:(audio\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
      const b64data = m ? m[2] : (/^[A-Za-z0-9+/=]+$/.test(audio) ? audio : '');
      const mime = (m ? m[1] : String(b.mime || 'audio/mp4')).toLowerCase();
      if (!b64data) return send(res, 400, { error: 'audio required: send a base64 audio data URL' });
      if (b64data.length > 8000000) return send(res, 413, { error: 'voice too big' });
      const buf = Buffer.from(b64data, 'base64');
      if (buf.length < 800) return send(res, 400, { error: VOICE_BUSY, details: ['voice too short'] });
      const language = ['ps','fa','ur','en','ar','hi','tr','ru','zh'].includes(b.language) ? b.language : ''; // auto-detect
      try {
        const out = await transcribeAudio(buf, mime, language);
        return send(res, 200, { text: out.text, provider: out.provider, language });
      } catch (e) {
        console.error('ai/transcribe failed:', e.message);
        return send(res, 502, { error: VOICE_BUSY, details: e.providers || [] });
      }
    }
    if (p === '/ai/tts') {
      // v2.8 spoken AI reply for the call screen (server voice, free).
      const b = await body(req);
      const text = String(b.text || '').trim();
      if (!text) return send(res, 400, { error: 'text required' });
      try {
        const out = await speakText(text, b.lang || 'auto');
        return send(res, 200, out);
      } catch (e) {
        console.error('ai/tts failed:', e.message);
        return send(res, 502, { error: 'voice busy', details: [e.message] });
      }
    }
    if (p === '/ai/image') {
      // v2.4 free image generation for English for Afghan People AI chat.
      // No user account needed; app API_KEY check applies. No money:
      // Pollinations free image service (1 image / ~45s per network).
      const b = await body(req);
      const prompt = String(b.prompt || '').trim().slice(0, 1000);
      const editImage = typeof b.image === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(b.image) ? b.image : '';
      if (editImage && editImage.length > 6000000) return send(res, 413, { error: 'photo too big' });
      if (!prompt && !editImage) return send(res, 400, { error: 'prompt required' });
      if (b.edit && !editImage) return send(res, 400, { error: '📷 لومړی یو عکس راولېږه، بیا یې ایډیټ کوم. (Send a photo first, then I will edit it.)', needPhoto: true });
      try {
        const out = await queueImage935(() => makeImage(prompt || 'Make this photo more beautiful, professional quality', editImage, req, b.size || b.ratio || prompt));
        return send(res, 200, { image: out.image, provider: out.provider, prompt: out.prompt, edited: !!out.edited, size: out.size, width: out.width, height: out.height });
      } catch (e) {
        console.error('ai/image failed:', e.message);
        return send(res, e.busy ? 429 : 502,
          { error: IMAGE_BUSY, details: e.providers || [], retryAfter: e.retryAfter || 0 });
      }
    }
    const user = auth(req);
    if (p === '/projects' && req.method === 'GET') {
      if (!user) return send(res, 401, { error: 'sign in first' });
      return send(res, 200, { projects: db.projects[user.id] || [] });
    }
    if (p === '/projects' && req.method === 'POST') {
      if (!user) return send(res, 401, { error: 'sign in first' });
      const b = await body(req); db.projects[user.id] = Array.isArray(b.projects) ? b.projects.slice(0, 500) : []; save();
      return send(res, 200, { count: db.projects[user.id].length });
    }
    if (p === '/ai/design') {
      if (!user) return send(res, 401, { error: 'sign in first' });
      const b = await body(req);
      const sys = 'You design business graphics. Reply ONLY with JSON: {"title":"...","sub":"...","extra":"...","template":0-11,"icon":0-11,"ratio":0-3,"bg":"#RRGGBB","accent":"#RRGGBB","textColor":"#RRGGBB"}. Language: ' + (b.lang || 'ps') + '. Type: ' + (b.type || 'poster');
      try {
        const out = await aiChat([{ role: 'system', content: sys }, { role: 'user', content: String(b.prompt || '') }], 0.8);
        const match = out.reply.match(/\{[\s\S]*\}/);
        return send(res, 200, { design: JSON.parse(match ? match[0] : out.reply), provider: out.provider });
      } catch (e) { return send(res, 502, { error: AI_BUSY }); }
    }
    if (p === '/billing/checkout') {
      if (!user) return send(res, 401, { error: 'sign in first' });
      if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_PRICE_ID)
        return send(res, 501, { error: 'Payments not configured: set STRIPE_SECRET_KEY and STRIPE_PRICE_ID (or use Google Play Billing). No money was taken.' });
      const form = new URLSearchParams({ mode: 'subscription', 'line_items[0][price]': process.env.STRIPE_PRICE_ID,
        'line_items[0][quantity]': '1', customer_email: user.email,
        success_url: process.env.PAY_SUCCESS_URL || 'https://example.com/success',
        cancel_url: process.env.PAY_CANCEL_URL || 'https://example.com/cancel' }).toString();
      const r = await postJson('api.stripe.com', '/v1/checkout/sessions',
        { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY }, form);
      if (r.code !== 200) return send(res, 502, { error: 'payment provider error ' + r.code });
      return send(res, 200, { url: JSON.parse(r.text).url });
    }
    return send(res, 404, { error: 'not found: ' + p });
  } catch (e) { return send(res, 500, { error: String(e.message || e) }); }
});
server.listen(PORT, () => console.log('Afghan Business Maker Pro API on :' + PORT));
