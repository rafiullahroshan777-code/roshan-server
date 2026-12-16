// Afghan Business Maker Pro — reference backend (zero dependencies, Node 18+)
// Run:  cp .env.example .env  (fill values)  &&  node server.js
// Production: put behind HTTPS (domain + TLS), replace the JSON file DB with
// PostgreSQL/Supabase, and object storage (S3/R2) for user images.
'use strict';
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), crypto = require('crypto');
// tiny .env loader
try { for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; } } catch (e) {}
const PORT = process.env.PORT || 8787;
const SECRET = process.env.JWT_SECRET || 'CHANGE-ME-long-random-secret';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const API_KEY = process.env.API_KEY || ''; // optional app key check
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
function body(req) { return new Promise(r => { let d = ''; req.on('data', c => { d += c; if (d.length > 5e6) req.destroy(); });
  req.on('end', () => { try { r(JSON.parse(d || '{}')); } catch (e) { r({}); } }); }); }
function postJson(host, pathName, headers, payload) { return new Promise((resolve, reject) => {
  const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const req = https.request({ host, path: pathName, method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(data) } },
    res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ code: res.statusCode, text: d })); });
  req.on('error', reject); req.end(data); }); }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const p = url.pathname;
  if (req.method === 'OPTIONS') return send(res, 200, {});
  if (API_KEY && p !== '/health' && req.headers['x-api-key'] !== API_KEY) return send(res, 401, { error: 'bad api key' });
  try {
    if (p === '/health') return send(res, 200, { service: 'Afghan Business Maker Pro API', version: '2.0',
      ai: !!process.env.OPENAI_API_KEY, payments: !!process.env.STRIPE_SECRET_KEY });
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
      if (!process.env.OPENAI_API_KEY) return send(res, 501, { error: 'AI not configured on server: set OPENAI_API_KEY in backend/.env' });
      const b = await body(req);
      const sys = 'You design business graphics. Reply ONLY with JSON: {"title":"...","sub":"...","extra":"...","template":0-11,"icon":0-11,"ratio":0-3,"bg":"#RRGGBB","accent":"#RRGGBB","textColor":"#RRGGBB"}. Language: ' + (b.lang || 'ps') + '. Type: ' + (b.type || 'poster');
      const r = await postJson('api.openai.com', '/v1/chat/completions',
        { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
        { model: process.env.OPENAI_MODEL || 'gpt-4o-mini', messages: [{ role: 'system', content: sys }, { role: 'user', content: String(b.prompt || '') }], temperature: 0.8 });
      if (r.code !== 200) return send(res, 502, { error: 'AI provider error ' + r.code });
      const content = JSON.parse(r.text).choices[0].message.content;
      return send(res, 200, { design: JSON.parse(content.replace(/```json|```/g, '')) });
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
