// JIA file storage on an Android phone (Termux). Stands in for the jia-upload Worker + GitHub. No npm packages.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PROJECT = 'business-sync-d732b', PUBLIC = 'https://files.abande.site', PORT = 8787;
const DIR = path.join(__dirname, 'jia-files'), MAX = 25 * 1024 * 1024, KEEP_FREE = 2 * 1024 ** 3;
// GoodGet accounts: separate Firebase project, no POS role, limited space
const GOODGET = 'goodget-880d9', GG_USER = 200 * 1024 ** 2, GG_ALL = 2 * 1024 ** 3;
fs.mkdirSync(DIR, { recursive: true });
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  psd: 'application/octet-stream', psb: 'application/octet-stream', txt: 'text/plain; charset=utf-8', zip: 'application/zip' };
const fail = (code, msg) => Object.assign(new Error(msg), { code });

let certs = {}, certsAt = 0;
async function verify(header) {
  const [h, p, s] = String(header || '').replace(/^Bearer /, '').split('.');
  if (!s) throw fail(401, 'Please sign in again.');
  const dec = (x) => JSON.parse(Buffer.from(x, 'base64url'));
  const head = dec(h), c = dec(p), now = Date.now() / 1000;
  if (!certs[head.kid] || Date.now() - certsAt > 3600000) {
    certs = await (await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com')).json(); certsAt = Date.now();
  }
  const ok = head.alg === 'RS256' && certs[head.kid] && crypto.createVerify('RSA-SHA256').update(h + '.' + p).verify(certs[head.kid], s, 'base64url');
  if (!ok || ![PROJECT, GOODGET].includes(c.aud) || c.iss !== 'https://securetoken.google.com/' + c.aud || c.exp < now || !c.email) throw fail(401, 'Please sign in again.');
  return c;
}
const roles = new Map();
async function who(header) {
  const c = await verify(header), email = c.email;
  if (c.aud === GOODGET) {
    if (!c.email_verified) throw fail(403, 'Verify your email first.');
    return { tenant: 'gg:' + c.sub, email, gg: true };
  }
  const hit = roles.get(email);
  if (hit && Date.now() - hit.at < 300000) return hit;
  const get = async (col) => {
    const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/${col}/${encodeURIComponent(email)}`, { headers: { Authorization: header } });
    return r.ok ? (await r.json()).fields || {} : null;
  };
  let u = null;
  if (await get('superadmins')) u = { tenant: 'super', super: true };
  else {
    const a = await get('admins');
    if (a && a.approved && a.approved.booleanValue) u = { tenant: email };
    else {
      const s = await get('staff');
      if (s && s.adminEmail && (!s.status || s.status.stringValue !== 'Inactive')) u = { tenant: s.adminEmail.stringValue };
    }
  }
  if (!u) throw fail(403, 'This account cannot upload files.');
  Object.assign(u, { email, at: Date.now() }); roles.set(email, u); return u;
}
function body(req, limit) {
  return new Promise((res, rej) => {
    const parts = []; let n = 0;
    req.on('data', (d) => { n += d.length; if (n > limit) { rej(fail(413, 'The file is too large. The limit is 25 MB.')); req.destroy(); } else parts.push(d); });
    req.on('end', () => res(Buffer.concat(parts))); req.on('error', rej);
  });
}
function quota(u, add) {
  let mine = add, all = add;
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(DIR, f)));
      if (!String(m.tenant).startsWith('gg:')) continue;
      const n = fs.statSync(path.join(DIR, f.slice(0, -5))).size;
      all += n; if (m.tenant === u.tenant) mine += n;
    } catch (e) { /* skip a damaged record */ }
  }
  if (mine > GG_USER) throw fail(507, 'Your 200 MB of file space is full.');
  if (all > GG_ALL) throw fail(507, 'File storage is full.');
}
function save(u, data, name) {
  name = String(name || 'file').replace(/[^\w.\- ]+/g, '_').slice(-80);
  const ext = name.split('.').pop().toLowerCase();
  if (!TYPES[ext]) throw fail(400, 'That file type is not supported.');
  if (!data.length || data.length > MAX) throw fail(413, 'The file is empty or over 25 MB.');
  if (fs.statfsSync) { const v = fs.statfsSync(DIR); if (v.bavail * v.bsize < KEEP_FREE) throw fail(507, 'File storage is full.'); }
  if (u.gg) quota(u, data.length);
  const id = crypto.randomBytes(18).toString('hex');
  fs.writeFileSync(path.join(DIR, id), data);
  fs.writeFileSync(path.join(DIR, id + '.json'), JSON.stringify({ name, ext, tenant: u.tenant, by: u.email, at: Date.now() }));
  return { url: `${PUBLIC}/f/${id}/${encodeURIComponent(name)}`, path: 'phone/' + id };
}
function remove(u, p) {
  const id = (/^phone\/([a-f0-9]{36})$/.exec(p) || [])[1];
  if (!id || !fs.existsSync(path.join(DIR, id + '.json'))) return { ok: true };
  const m = JSON.parse(fs.readFileSync(path.join(DIR, id + '.json')));
  if (!u.super && m.tenant !== u.tenant) throw fail(403, 'Not your file.');
  for (const f of [id, id + '.json']) fs.rmSync(path.join(DIR, f), { force: true });
  return { ok: true };
}
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    const url = new URL(req.url, PUBLIC);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'GET') {
      const id = (/^\/f\/([a-f0-9]{36})\//.exec(url.pathname) || [])[1];
      if (!id) return send(url.pathname === '/' ? 200 : 404, { service: 'jia-upload' });
      const file = path.join(DIR, id);
      if (!fs.existsSync(file + '.json')) return send(404, { error: 'This file was removed.' });
      const m = JSON.parse(fs.readFileSync(file + '.json'));
      res.writeHead(200, { 'Content-Type': TYPES[m.ext], 'Content-Length': fs.statSync(file).size, 'Cache-Control': 'private, max-age=86400',
        'Content-Disposition': (/^(jpe?g|png|gif|webp|pdf)$/.test(m.ext) ? 'inline' : 'attachment') + `; filename="${m.name}"` });
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method !== 'POST') return send(405, { error: 'Not allowed' });
    const u = await who(req.headers.authorization);
    if (url.searchParams.get('action') === 'upload') return send(200, save(u, await body(req, MAX), url.searchParams.get('name')));
    const j = JSON.parse(await body(req, MAX * 1.4));
    if (j.action === 'upload') return send(200, save(u, Buffer.from(String(j.b64 || ''), 'base64'), j.name));
    if (j.action === 'delete') return send(200, remove(u, j.path));
    send(400, { error: 'Unknown action' });
  } catch (e) {
    console.log(new Date().toISOString(), e.message);
    if (!res.headersSent) send(e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.code >= 400 ? e.message : 'Could not save the file.' });
  }
});
server.listen(PORT, '127.0.0.1', () => console.log('JIA file storage is running on port ' + PORT));
