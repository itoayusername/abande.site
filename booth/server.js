// Photobooth server: static files + live relay + admin/booth API + PayMongo QR Ph. Node 18+, no dependencies.
// Run: node server.js   (env: PORT, DB_FILE, TZ_OFFSET=8)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000, PUB = path.join(__dirname, 'public');
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data.json');
const TZ = +(process.env.TZ_OFFSET ?? 8);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

// ---------- persistence ----------
let db = { booths: {} };
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch {}
let dirty = false; const save = () => { dirty = true; };
setInterval(() => { if (dirty) { dirty = false; fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DB_FILE + '.tmp', DB_FILE); } }, 2000);
process.on('SIGINT', () => { if (dirty) fs.writeFileSync(DB_FILE, JSON.stringify(db)); process.exit(); });

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const okRoom = r => /^[a-z0-9]{4,32}$/.test(r || '');
const DEFAULTS = () => ({
  price: 0, rentMode: false, rentAmount: 0, editMode: false, qrPos: null,
  banner: { text: '', show: false }, manualMaint: false,
  paper: 0, paperTracked: false, paperUsed: 0, paperCost: 0, inkCost: 0,
  exp: { start: '', elec: 0, net: 0, loadExp: '', other: 0 }, pk: '', sk: ''
});
const maint = b => b.settings.manualMaint || (b.settings.paperTracked && b.settings.paper <= 0);
const pub = b => { const s = b.settings; return { price: s.price, rentMode: s.rentMode, editMode: s.editMode, qrPos: s.qrPos, banner: s.banner, maintenance: maint(b), paper: s.paper, hasKeys: !!(s.pk && s.sk) }; };
const online = b => b.hb && b.hb.t && Date.now() - b.hb.t < 45000;

// ---------- live relay (SSE) ----------
const rooms = new Map();
const room = id => { if (!rooms.has(id)) rooms.set(id, { clients: new Set(), state: null }); return rooms.get(id); };
const push = (id, m) => { const R = rooms.get(id); if (!R) return; const s = JSON.stringify(m); for (const c of R.clients) c.write(`data: ${s}\n\n`); };
const pushSettings = b => push(b.id, { from: 'server', type: 'settings', settings: pub(b) });

// ---------- helpers ----------
const readBody = req => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > 3e6) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r(null); } }); });
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
const rand = (n, a = 'abcdefghjkmnpqrstuvwxyz23456789') => Array.from(crypto.randomBytes(n), x => a[x % a.length]).join('');
const ipOf = req => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().replace('::ffff:', '');
const num = v => { v = +v; return isFinite(v) ? v : 0; };

function boothAuth(req, body) {
  const id = body.id, sec = req.headers['x-booth'];
  if (!okRoom(id) || !sec || sec.length < 16) return null;
  let b = db.booths[id];
  if (!b) {
    b = db.booths[id] = { id, secret: sha(sec), name: 'Booth ' + (Object.keys(db.booths).length + 1), created: Date.now(), admins: [], settings: DEFAULTS(), hb: {}, tx: [], bind: null };
    save();
  }
  return b.secret === sha(sec) ? b : null;
}
function targets(req, which) {
  const k = req.headers['x-admin']; if (!k || k.length < 16) return null;
  const aid = sha(k), list = Object.values(db.booths).filter(b => b.admins.includes(aid));
  return which === 'all' ? list : list.filter(b => b.id === which);
}

// ---------- analytics ----------
function calc(b) {
  const s = b.settings, tx = b.tx, sess = tx.filter(t => t.session);
  const gross = tx.filter(t => t.status === 'paid' || t.status === 'rent').reduce((a, t) => a + t.cost, 0);
  const supplies = (s.paperUsed || 0) * (num(s.paperCost) + num(s.inkCost));
  const e = s.exp, monthly = num(e.elec) + num(e.net) + num(e.other);
  const days = e.start ? Math.max(0, (Date.now() - new Date(e.start)) / 864e5) : 0;
  const expenses = monthly / 30 * days;
  const last = sess.reduce((m, t) => Math.max(m, t.t), 0);
  const hist = Array(24).fill(0);
  sess.forEach(t => { hist[(new Date(t.t + TZ * 36e5).getUTCHours())]++; });
  return { sessions: sess.length, paper: s.paper, paperUsed: s.paperUsed || 0, gross, expenses, supplies, net: gross - supplies - expenses, last, hist,
    daily: monthly / 30, weekly: monthly / 30 * 7, monthly };
}
const hr = h => { h = (h + 24) % 24; return (h % 12 || 12) + ':00 ' + (h < 12 ? 'AM' : 'PM'); };
function aggregate(list) {
  const out = { sessions: 0, paper: 0, paperUsed: 0, gross: 0, expenses: 0, supplies: 0, net: 0, last: 0, hist: Array(24).fill(0), daily: 0, weekly: 0, monthly: 0 };
  list.forEach(b => { const c = calc(b); for (const k of ['sessions', 'paper', 'paperUsed', 'gross', 'expenses', 'supplies', 'net', 'daily', 'weekly', 'monthly']) out[k] += c[k]; out.last = Math.max(out.last, c.last); c.hist.forEach((v, i) => out.hist[i] += v); });
  out.idleMins = out.last ? Math.floor((Date.now() - out.last) / 60000) : 0;
  const mx = Math.max(...out.hist); out.peak = mx ? hr(out.hist.indexOf(mx)) + ' – ' + hr(out.hist.indexOf(mx) + 1) : 'N/A';
  delete out.hist; return out;
}

// ---------- PayMongo ----------
async function pm(p, method, key, attrs) {
  const r = await fetch('https://api.paymongo.com/v1' + p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64') }, body: attrs ? JSON.stringify({ data: { attributes: attrs } }) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.errors?.[0]?.detail || 'paymongo_error'), { status: r.status });
  return j.data;
}

// ---------- API ----------
const PATCH = {
  price: v => Math.max(0, num(v)), rentMode: Boolean, editMode: Boolean, manualMaint: Boolean,
  paperCost: v => Math.max(0, num(v)), inkCost: v => Math.max(0, num(v)),
  banner: v => ({ text: String(v.text || '').slice(0, 200), show: !!v.show }),
  exp: v => ({ start: String(v.start || '').slice(0, 10), elec: num(v.elec), net: num(v.net), loadExp: String(v.loadExp || '').slice(0, 10), other: num(v.other) })
};

async function api(req, res, u) {
  const p = u.pathname, body = req.method === 'POST' ? await readBody(req) : {};
  if (body === null) return send(res, 400, { error: 'bad_json' });

  // ----- booth endpoints -----
  if (p.startsWith('/api/booth/')) {
    const b = boothAuth(req, body); if (!b) return send(res, 401, { error: 'auth' });
    const a = p.slice(11), s = b.settings;
    if (a === 'hb') { b.hb = { t: Date.now(), ip: ipOf(req), state: String(body.state || '').slice(0, 20), ua: String(req.headers['user-agent'] || '').slice(0, 120) }; save(); return send(res, 200, { settings: pub(b), bound: b.admins.length > 0 }); }
    if (a === 'bind') { b.bind = { code: rand(8), exp: Date.now() + 15 * 60000 }; save(); return send(res, 200, { code: b.bind.code }); }
    if (a === 'qrpos') { s.qrPos = { x: Math.min(100, Math.max(0, num(body.x))), y: Math.min(100, Math.max(0, num(body.y))) }; save(); return send(res, 200, {}); }
    if (a === 'pay') {
      if (!(s.price > 0) || s.rentMode) return send(res, 400, { error: 'free' });
      if (!s.pk || !s.sk) return send(res, 200, { error: 'no_keys' });
      try {
        const amount = Math.max(100, Math.round(s.price * 100));
        const pi = await pm('/payment_intents', 'POST', s.sk, { amount, currency: 'PHP', payment_method_allowed: ['qrph'], description: 'Photobooth session' });
        const pmth = await pm('/payment_methods', 'POST', s.pk, { type: 'qrph', billing: { name: 'Photobooth Guest', email: 'guest@example.com', phone: '09000000000' } });
        const at = await pm('/payment_intents/' + pi.id + '/attach', 'POST', s.pk, { payment_method: pmth.id, client_key: pi.attributes.client_key });
        const qr = at.attributes.next_action?.code?.image_url;
        if (!qr) throw new Error('no_qr');
        const tx = { id: rand(10), t: Date.now(), cost: amount / 100, status: 'pending', session: false, pi: pi.id };
        b.tx.push(tx); if (b.tx.length > 3000) b.tx.shift(); save();
        return send(res, 200, { tx: tx.id, qr });
      } catch (e) { return send(res, 200, { error: 'pay_failed', detail: e.message }); }
    }
    if (a === 'paystatus' || a === 'paycancel') {
      const tx = b.tx.find(t => t.id === body.tx); if (!tx) return send(res, 404, { error: 'tx' });
      if (tx.status === 'pending') {
        if (a === 'paycancel') { tx.status = 'expired'; save(); pm('/payment_intents/' + tx.pi + '/cancel', 'POST', s.sk).catch(() => {}); }
        else try { const pi = await pm('/payment_intents/' + tx.pi, 'GET', s.sk); if (pi.attributes.status === 'succeeded') { tx.status = 'paid'; save(); } } catch {}
      }
      return send(res, 200, { status: tx.status });
    }
    if (a === 'session') {
      let tx = body.tx ? b.tx.find(t => t.id === body.tx) : null;
      if (tx) { if (tx.status !== 'paid' || tx.session) return send(res, 402, { error: 'unpaid' }); tx.session = true; }
      else {
        if (s.price > 0 && !s.rentMode) return send(res, 402, { error: 'unpaid' });
        b.tx.push({ id: rand(10), t: Date.now(), cost: 0, status: 'free', session: true }); if (b.tx.length > 3000) b.tx.shift();
      }
      s.paperUsed = (s.paperUsed || 0) + 1; if (s.paperTracked) s.paper -= 1;
      save(); pushSettings(b); return send(res, 200, { settings: pub(b) });
    }
    return send(res, 404, {});
  }

  // ----- admin endpoints -----
  if (p.startsWith('/api/admin/')) {
    const a = p.slice(11), key = req.headers['x-admin'];
    if (!key || key.length < 16) return send(res, 401, { error: 'auth' });
    const aid = sha(key);
    if (a === 'bind') {
      const [id, code] = String(body.token || '').split('.'); const b = db.booths[id];
      if (!b || !b.bind || b.bind.code !== code || Date.now() > b.bind.exp) return send(res, 400, { error: 'invalid_or_expired' });
      if (!b.admins.includes(aid)) b.admins.push(aid);
      b.bind = null; save(); return send(res, 200, { id });
    }
    const which = body.booth || u.searchParams.get('booth') || 'all', T = targets(req, which) || [];
    if (a === 'overview') {
      const all = targets(req, 'all'), list = which === 'all' ? all : T;
      const booths = all.map(b => ({ id: b.id, name: b.name, online: !!online(b), lastActive: b.hb.t || 0, ip: b.hb.ip || '', state: b.hb.state || '', paper: b.settings.paper, maintenance: maint(b), rentMode: b.settings.rentMode }));
      const out = { booths, stats: aggregate(list), tz: TZ };
      if (which !== 'all' && T[0]) { const s = T[0].settings; out.settings = { ...s, pk: s.pk ? s.pk.slice(0, 8) + '…' : '', sk: '', skSet: !!s.sk, maintenance: maint(T[0]) }; }
      else if (all.length && all.every(b => b.settings.rentMode)) out.allRent = true;
      return send(res, 200, out);
    }
    if (!T.length) return send(res, 404, { error: 'no_booth' });
    if (a === 'settings') {
      for (const b of T) { for (const k in (body.patch || {})) if (PATCH[k]) b.settings[k] = PATCH[k](body.patch[k]); pushSettings(b); }
      save(); return send(res, 200, {});
    }
    if (a === 'paper') { for (const b of T) { b.settings.paper += num(body.delta); b.settings.paperTracked = true; pushSettings(b); } save(); return send(res, 200, {}); }
    if (a === 'rent') {
      const amt = Math.max(0, num(body.amount));
      for (const b of T) { b.settings.rentAmount = amt; if (amt > 0) b.tx.push({ id: rand(10), t: Date.now(), cost: amt, status: 'rent', session: false, kind: 'rent' }); }
      save(); return send(res, 200, {});
    }
    if (a === 'cmd') { for (const b of T) if (body.cmd === 'reload') push(b.id, { from: 'server', type: 'cmd', cmd: 'reload' }); return send(res, 200, {}); }
    if (a === 'rename') { T[0].name = String(body.name || '').slice(0, 40) || T[0].name; save(); return send(res, 200, {}); }
    if (a === 'unbind') { T.forEach(b => { b.admins = b.admins.filter(x => x !== aid); }); save(); return send(res, 200, {}); }
    if (a === 'paymongo') { for (const b of T) { if (body.pk) b.settings.pk = String(body.pk).trim(); if (body.sk) b.settings.sk = String(body.sk).trim(); } save(); return send(res, 200, {}); }
    if (a === 'paymongo/test') {
      const s = T[0].settings; if (!s.sk) return send(res, 200, { ok: false, error: 'No secret key saved' });
      try { await pm('/payments?limit=1', 'GET', s.sk); return send(res, 200, { ok: true }); } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
    }
    if (a === 'tx') {
      const rows = []; T.forEach(b => b.tx.forEach(t => rows.push({ id: t.id, booth: b.id, name: b.name, t: t.t, cost: t.cost, status: t.status })));
      rows.sort((x, y) => y.t - x.t); return send(res, 200, rows.slice(0, 500));
    }
    if (a === 'tx/delete') {
      const b = T[0], i = b.tx.findIndex(t => t.id === body.tx); if (i < 0) return send(res, 404, {});
      const t = b.tx[i]; if (t.session) { b.settings.paperUsed = Math.max(0, (b.settings.paperUsed || 0) - 1); if (b.settings.paperTracked) b.settings.paper += 1; }
      b.tx.splice(i, 1); save(); pushSettings(b); return send(res, 200, {});
    }
  }
  send(res, 404, { error: 'not_found' });
}

// ---------- HTTP ----------
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), r = u.searchParams.get('room');
  try {
    if (u.pathname.startsWith('/api/')) return await api(req, res, u);
    if (u.pathname === '/events' && okRoom(r)) {
      const R = room(r); if (R.clients.size >= 12) { res.writeHead(429); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 2000\n\n');
      const b = db.booths[r];
      if (b && !online(b)) res.write(`data: ${JSON.stringify({ from: 'server', type: 'offline' })}\n\n`);
      else if (R.state) res.write(`data: ${R.state}\n\n`);
      R.clients.add(res);
      const hb = setInterval(() => res.write(': hb\n\n'), 20000);
      req.on('close', () => { clearInterval(hb); R.clients.delete(res); if (!R.clients.size && !R.state) rooms.delete(r); });
      return;
    }
    if (u.pathname === '/msg' && req.method === 'POST' && okRoom(r)) {
      let m = await readBody(req); if (!m || typeof m !== 'object') return send(res, 400);
      const b = db.booths[r], sec = req.headers['x-booth'], R = room(r);
      if (b && sec && b.secret === sha(sec)) {
        if (m.type !== 'state') return send(res, 400);
        m.from = 'booth'; R.state = JSON.stringify(m);
      } else {
        if (!['hello', 'config', 'start', 'reset'].includes(m.type)) return send(res, 400);
        const c = m.cfg || {}, L = ['duo', 'strip3', 'strip4', 'grid4', 'big6'], F = ['Normal', 'B&W', 'Sepia', 'Warm', 'Cool'];
        m = { type: m.type, from: 'remote' };
        if (c && Object.keys(c).length) m.cfg = { layout: L.includes(c.layout) ? c.layout : 'strip4', color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#ffffff', filter: F.includes(c.filter) ? c.filter : 'Normal', caption: String(c.caption || '').slice(0, 28) };
      }
      push(r, m); return send(res, 204);
    }
    let p = u.pathname === '/' ? '/index.html' : u.pathname === '/admin' ? '/admin.html' : u.pathname;
    const f = path.normalize(path.join(PUB, p));
    if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
    fs.readFile(f, (e, d) => {
      if (e) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(d);
    });
  } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); }
}).listen(PORT, () => console.log('Photobooth on http://localhost:' + PORT));
