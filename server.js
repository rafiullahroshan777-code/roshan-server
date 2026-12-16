// Roshan Server v2.3 — Afghan Business Maker Pro + English for Afghan People AI chat
// (zero dependencies, Node 18+). Run: node server.js
//
// FREE AI (no money, no bank card) — set ONE of these in Render → Environment:
//   GEMINI_API_KEY      free key, Google account only: https://aistudio.google.com/apikey
//   GROQ_API_KEY        free key, no card:             https://console.groq.com/keys
//   OPENROUTER_API_KEY  free models, no card:          https://openrouter.ai/keys
//   OPENAI_API_KEY      paid (optional, only if you ever buy it)
// v2.3 PHOTO / VISION: /ai/chat also accepts an image (data URL in
// "image", or an image_url part in the last user message) and explains
// it. Vision providers: Gemini, Groq (llama-4-scout), OpenRouter,
// OpenAI — whichever free/paid key is set. No-key fallbacks are
// text-only, so a photo with no key gets an honest busy message.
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
  return String(text).trim();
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
    ? aiProviders().filter(n => ['gemini','groq','openrouter','openai'].includes(n))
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
          ? [process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct',
             'meta-llama/llama-4-maverick-17b-128e-instruct']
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
        '', process.env.POLLINATIONS_MODEL || 'gpt-oss', messages, temperature, 15000), provider: name };
    } catch (e) { errors.push(name + ': ' + e.message); }
  }
  const err = new Error('all AI providers failed (' + errors.join('; ') + ')');
  err.providers = errors;
  throw err;
}
const AI_BUSY = 'وړیا AI اوس بوخت دی، یوه دقیقه وروسته بیا هڅه وکړه. (Free AI is busy now, try again in 1 minute.)';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const p = url.pathname;
  if (req.method === 'OPTIONS') return send(res, 200, {});
  if (API_KEY && p !== '/health' && req.headers['x-api-key'] !== API_KEY) return send(res, 401, { error: 'bad api key' });
  try {
    if (p === '/health') return send(res, 200, { service: 'Roshan Server', version: '2.3',
      ai: true, aiProviders: aiProviders(),
      vision: !!(envKey('GEMINI_API_KEY') || envKey('GROQ_API_KEY') || envKey('OPENROUTER_API_KEY') || envKey('OPENAI_API_KEY')),
      visionProviders: aiProviders().filter(n => ['gemini','groq','openrouter','openai'].includes(n)),
      aiKey: !!(envKey('GEMINI_API_KEY') || envKey('GROQ_API_KEY') || envKey('OPENROUTER_API_KEY') || envKey('OPENAI_API_KEY')),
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
      if (!clean.some(m => m.role === 'system'))
        clean.unshift({ role: 'system', content: 'Always answer in simple, clear Pashto. Explain simply with examples. If unsure, say so honestly.' });
      try {
        const out = await aiChat(clean, 0.7, !!image);
        return send(res, 200, { reply: out.reply, provider: out.provider, vision: !!image });
      } catch (e) { console.error('ai/chat failed:', e.message); return send(res, 502, { error: AI_BUSY, details: e.providers || [] }); }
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
