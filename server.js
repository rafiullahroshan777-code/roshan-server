// Roshan Server v2.6 — Afghan Business Maker Pro + English for Afghan People AI chat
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
  const r = await postJson(host, pathName, headers, { model, messages, temperature, max_tokens: 1200 }, timeoutMs || 30000);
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
          : [process.env.GROQ_MODEL || 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
        let lastErr;
        for (const model of [...new Set(models)]) {
          try { return { reply: await openAiStyle('api.groq.com', '/openai/v1/chat/completions',
            envKey('GROQ_API_KEY'), model, messages, temperature, hasImage ? 45000 : 25000), provider: name + ':' + model }; }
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
async function pollinationsImage(prompt) {
  // Free tier = 1 image / 45s per network. If busy, wait the stated
  // retry time on the server and try again (app waits up to ~165s),
  // so the user usually still gets the image instead of an error.
  let waited = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const seed = Math.floor(Math.random() * 1e9);
    const pathName = '/prompt/' + encodeURIComponent(prompt) +
      '?width=1024&height=1024&seed=' + seed + '&model=flux&enhance=true&nologo=true&safe=true&private=true';
    const r = await getBinary('image.pollinations.ai', pathName, {}, 90000);
    if (r.code === 402 || r.code === 429) {
      let retry = 45;
      try { const m = r.buf.toString('utf8').match(/Retry after (\d+)s/); if (m) retry = +m[1]; } catch (e) {}
      if (attempt < 2 && waited + retry <= 100) {
        waited += retry + 2;
        await new Promise(res => setTimeout(res, (retry + 2) * 1000));
        continue;
      }
      const e = new Error('pollinations free limit, retry after ' + retry + 's');
      e.busy = true; e.retryAfter = retry; throw e;
    }
    if (r.code !== 200 || !/^image\//.test(r.type) || r.buf.length < 3000)
      throw new Error('pollinations HTTP ' + r.code + ' ' + r.type);
    return { image: 'data:' + r.type.split(';')[0] + ';base64,' + r.buf.toString('base64'),
      provider: 'pollinations-free' };
  }
  const e = new Error('pollinations free limit'); e.busy = true; e.retryAfter = 45; throw e;
}
async function geminiImage(prompt) {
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
async function openaiImage(prompt) {
  const r = await postJson('api.openai.com', '/v1/images/generations',
    { 'Content-Type': 'application/json', Authorization: 'Bearer ' + envKey('OPENAI_API_KEY') },
    { model: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1', prompt, size: '1024x1024' }, 120000);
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
async function makeImage(prompt, editImage) {
  // Pashto/Dari prompt -> English image prompt via free chat AI (best effort)
  let english = prompt;
  if (editImage) {
    // Photo edit: vision describes the photo + requested change, then
    // free image model creates the edited version (new image, similar).
    try {
      const out = await aiChat([
        { role: 'system', content: 'You create ONE detailed English prompt for an AI image generator to EDIT/recreate the user photo with their requested change. Describe the photo subjects, pose, clothes, background and colours accurately, then apply ONLY the requested change. Reply ONLY with the English image prompt, ultra detailed, sharp focus, professional quality.' },
        { role: 'user', content: [{ type: 'text', text: 'Edit request: ' + prompt }, { type: 'image_url', image_url: { url: editImage } }] }], 0.4, true);
      const tx = String(out.reply || '').trim();
      if (tx && tx.length > 10 && tx.length < 1200) english = tx;
    } catch (e) { /* fall through */ }
  } else if (/[\u0600-\u06FF]/.test(prompt)) {
    try {
      const out = await aiChat([
        { role: 'system', content: 'You turn a user request into ONE detailed English prompt for an AI image generator. Reply ONLY with the English image prompt, no quotes, no explanation. Keep the user meaning exactly; add rich detail, sharp focus, professional composition, beautiful colours, cinematic lighting, ultra detailed, high quality like a professional illustration/photo as fits the request.' },
        { role: 'user', content: prompt }], 0.4, false);
      const t = String(out.reply || '').trim().replace(/^["']|["']$/g, '');
      if (t && t.length > 3 && t.length < 900) english = t;
    } catch (e) { /* fall back to original prompt */ }
  }
  const errors = []; let busyErr = null;
  for (const name of imageProviders()) {
    try {
      const out = name === 'pollinations-free' ? await pollinationsImage(english)
        : name === 'gemini-image' ? await geminiImage(english)
        : await openaiImage(english);
      return { ...out, prompt: english };
    } catch (e) { errors.push(name + ': ' + e.message); if (e.busy) busyErr = e; }
  }
  const err = new Error('all image providers failed (' + errors.join('; ') + ')');
  err.providers = errors; err.busy = !!busyErr;
  err.retryAfter = busyErr ? busyErr.retryAfter : 0;
  throw err;
}
const IMAGE_BUSY = 'وړیا عکس اوس بوخت دی، یوه دقیقه وروسته بیا هڅه وکړه. (Free image making is busy, try again in 1 minute.)';


// v2.6: AI knows the whole app + who made it; clean Pashto format
// (no markdown tables, no |, no **). Injected into every /ai/chat.
const APP_KNOWLEDGE =
  "APP KNOWLEDGE — you are the online AI Chat inside the Android app " +
  "'English for Afghan People' (v9.20), made/created by Rafiullah Roshaan. " +
  "If asked who made this app, answer: Rafiullah Roshaan made it. " +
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
  "you answer questions in Pashto, explain photos the user sends, make new images " +
  "and edit photos. Other features: certificates with signature and gold seal, " +
  "pronunciation score, daily challenge, competition with friends, study plan, " +
  "travel/job English, CV builder, listening tests, app lock, 80+ Settings options, " +
  "languages Pashto/Dari/English, works on old and weak phones. " +
  "When the user asks about the app, explain from this knowledge and tell them " +
  "exactly where to tap (which bottom menu, then which option). Never invent a " +
  "feature that is not listed here; if unsure, say so honestly in Pashto. " +
  "FORMAT: answer in simple clear Pashto. Do NOT use markdown tables, do NOT use " +
  "the | character, do NOT use ** stars. Use short paragraphs, simple numbered " +
  "lines like '1. ...' and short headings. Keep English words in English letters.";

const AI_BUSY = 'وړیا AI اوس بوخت دی، یوه دقیقه وروسته بیا هڅه وکړه. (Free AI is busy now, try again in 1 minute.)';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const p = url.pathname;
  if (req.method === 'OPTIONS') return send(res, 200, {});
  if (API_KEY && p !== '/health' && req.headers['x-api-key'] !== API_KEY) return send(res, 401, { error: 'bad api key' });
  try {
    if (p === '/health') return send(res, 200, { service: 'Roshan Server', version: '2.6',
      ai: true, aiProviders: aiProviders(),
      vision: !!(envKey('GEMINI_API_KEY') || envKey('GROQ_API_KEY') || envKey('OPENROUTER_API_KEY') || envKey('OPENAI_API_KEY')),
      visionProviders: aiProviders().filter(n => ['gemini','groq','openrouter','openai'].includes(n)),
      aiKey: !!(envKey('GEMINI_API_KEY') || envKey('GROQ_API_KEY') || envKey('OPENROUTER_API_KEY') || envKey('OPENAI_API_KEY')),
      image: true, imageProviders: imageProviders(),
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
      const msgs = Array.isArray(b.messages) ? b.messages.slice(-20) : [];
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
      const sysMsg = clean.find(m => m.role === 'system');
      if (sysMsg) {
        if (!String(sysMsg.content).includes('APP KNOWLEDGE'))
          sysMsg.content = APP_KNOWLEDGE + ' ' + String(sysMsg.content || '');
      } else {
        clean.unshift({ role: 'system', content: APP_KNOWLEDGE +
          ' Always answer in simple, clear Pashto. Explain simply with examples. If unsure, say so honestly.' });
      }
      try {
        const out = await aiChat(clean, 0.7, !!image);
        const cleanReply = String(out.reply || '')
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          .trim();
        return send(res, 200, { reply: cleanReply, provider: out.provider, vision: !!image });
      } catch (e) { console.error('ai/chat failed:', e.message); return send(res, 502, { error: AI_BUSY, details: e.providers || [] }); }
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
      try {
        const out = await makeImage(prompt || 'Make this photo more beautiful, professional quality', editImage);
        return send(res, 200, { image: out.image, provider: out.provider, prompt: out.prompt });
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
