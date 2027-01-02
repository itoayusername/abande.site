#!/usr/bin/env node
// Zero-dependency signaling relay + static file server for the hotspot host phone.
//   node relay.js [--port 8787] [--cert server.crt --key server.key]
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const PORT = Number(arg('port', 8787));
const CERT = arg('cert'), KEY = arg('key');
const TLS = Boolean(CERT && KEY);
const WEB = path.resolve(__dirname, '..', 'web');
const MAX_TX_MS = 46000;
const MAX_MSG = 128 * 1024;
const CHANNELS = ['ALL', ...Array.from({ length: 8 }, (_, i) => 'CH-0' + (i + 1))];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/manifest+json', '.png': 'image/png', '.crt': 'application/x-x509-ca-cert' };

function hostIps() {
  const isLan = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  let found = [];
  try {
    for (const list of Object.values(os.networkInterfaces()))
      for (const a of list || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal && isLan(a.address)) found.push(a.address);
  } catch { /* Android 10+ may forbid this; try ifconfig below */ }
  if (!found.length) {
    try {
      const out = execFileSync('ifconfig', { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
      found = [...out.matchAll(/inet (?:addr:)?(\d+\.\d+\.\d+\.\d+)/g)].map(m => m[1]).filter(isLan);
    } catch { /* the app lets the user type the IP */ }
  }
  return [...new Set(found)];
}

function serve(req, res) {
  let rel;
  try { rel = decodeURIComponent(req.url.split('?')[0]); } catch { res.writeHead(400).end(); return; }
  if (rel === '/') rel = '/index.html';
  // The public CA certificate (never the keys) so phones can install it in TLS mode.
  const file = rel === '/ca.crt' ? path.join(__dirname, 'certs', 'ca.crt') : path.join(WEB, path.normalize(rel));
  if (rel !== '/ca.crt' && !file.startsWith(WEB + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  });
}

const server = TLS ? https.createServer({ cert: fs.readFileSync(CERT), key: fs.readFileSync(KEY) }, serve) : http.createServer(serve);

/* ---------- minimal RFC 6455 ---------- */
function frame(opcode, payload) {
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}

class Conn {
  constructor(socket) {
    this.socket = socket; this.buf = Buffer.alloc(0); this.parts = []; this.size = 0;
    this.seen = Date.now(); this.peer = null; this.room = null; this.dead = false;
    socket.setNoDelay(true);
    socket.on('data', d => this.read(d));
    socket.on('close', () => this.drop());
    socket.on('error', () => this.drop());
  }
  send(obj) { if (!this.dead) this.socket.write(frame(1, Buffer.from(JSON.stringify(obj)))); }
  drop() { if (this.dead) return; this.dead = true; this.socket.destroy(); leave(this); conns.delete(this); }
  read(data) {
    this.buf = Buffer.concat([this.buf, data]);
    while (!this.dead && this.buf.length >= 2) {
      const fin = this.buf[0] & 0x80, op = this.buf[0] & 0x0f, masked = this.buf[1] & 0x80;
      let len = this.buf[1] & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      if (!masked || len > MAX_MSG) return this.drop();
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const body = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);
      if (op === 8) return this.drop();
      if (op === 9) { this.socket.write(frame(10, body)); continue; }
      if (op === 10) continue;
      this.parts.push(body); this.size += body.length;
      if (this.size > MAX_MSG) return this.drop();
      if (!fin) continue;
      const text = Buffer.concat(this.parts).toString('utf8');
      this.parts = []; this.size = 0;
      let msg;
      try { msg = JSON.parse(text); } catch { continue; }
      if (msg && typeof msg.t === 'string') handle(this, msg);
    }
  }
}

/* ---------- rooms and floor control ---------- */
const conns = new Set();
const rooms = new Map(); // pin -> { peers: Map<id, Conn>, floors: Map<txId, floor> }
const str = (v, max) => String(v ?? '').slice(0, max);
const others = (c, obj) => { for (const o of rooms.get(c.room)?.peers.values() || []) if (o !== c) o.send(obj); };

function release(roomPin, txId) {
  const room = rooms.get(roomPin), f = room?.floors.get(txId);
  if (!f) return;
  clearTimeout(f.timer); room.floors.delete(txId);
  const msg = { t: 'floor', state: 'release', txId, id: f.id, name: f.name, channel: f.channel };
  for (const c of room.peers.values()) c.send(msg);
}
const releaseAllOf = c => { for (const f of [...rooms.get(c.room)?.floors.values() || []]) if (f.id === c.peer.id) release(c.room, f.txId); };

function leave(c) {
  const room = rooms.get(c.room);
  if (!room || room.peers.get(c.peer.id) !== c) return;
  releaseAllOf(c);
  room.peers.delete(c.peer.id);
  for (const o of room.peers.values()) o.send({ t: 'peer_leave', id: c.peer.id });
  if (!room.peers.size) rooms.delete(c.room);
}

function handle(c, m) {
  c.seen = Date.now();
  if (m.t === 'join') {
    if (c.peer) return;
    const id = str(m.id, 40), pin = str(m.room, 12);
    if (!id || !pin) return c.send({ t: 'error', code: 'bad_join', msg: 'Room PIN and id are required' });
    let room = rooms.get(pin);
    room?.peers.get(id)?.drop(); // same phone coming back before the old socket timed out
    room = rooms.get(pin);
    if (!room) rooms.set(pin, room = { peers: new Map(), floors: new Map() });
    if (room.peers.size >= 16) return c.send({ t: 'error', code: 'full', msg: 'Room is full (16)' });
    c.room = pin;
    c.peer = { id, name: str(m.name, 24) || 'Unit', channel: CHANNELS.includes(m.channel) ? m.channel : 'CH-01', busy: false };
    c.send({ t: 'welcome', peers: [...room.peers.values()].map(o => o.peer),
      floors: [...room.floors.values()].map(({ txId, id, name, channel }) => ({ txId, id, name, channel })),
      hostIps: hostIps(), port: PORT, tls: TLS, maxTxMs: MAX_TX_MS });
    room.peers.set(id, c);
    others(c, { t: 'peer_join', peer: c.peer });
    return;
  }
  if (!c.peer) return;
  const room = rooms.get(c.room);
  if (!room) return;
  switch (m.t) {
    case 'hb': c.send({ t: 'hb_ack', ts: m.ts }); break;
    case 'presence':
      if (CHANNELS.includes(m.channel)) c.peer.channel = m.channel;
      c.peer.busy = Boolean(m.busy);
      others(c, { t: 'peer_update', peer: c.peer });
      break;
    case 'signal': case 'app':
      room.peers.get(m.to)?.send({ t: m.t, from: c.peer.id, data: m.data });
      break;
    case 'floor_req': {
      const txId = str(m.txId, 40), channel = m.channel;
      if (!txId || !CHANNELS.includes(channel)) return;
      releaseAllOf(c);
      const holder = [...room.floors.values()].find(f => channel === 'ALL' || f.channel === 'ALL' || f.channel === channel);
      if (holder) return c.send({ t: 'floor_deny', txId, holder: { id: holder.id, name: holder.name, channel: holder.channel } });
      const f = { txId, id: c.peer.id, name: c.peer.name, channel };
      f.timer = setTimeout(() => release(c.room, txId), MAX_TX_MS);
      room.floors.set(txId, f);
      c.send({ t: 'floor_grant', txId, channel });
      others(c, { t: 'floor', state: 'lock', txId, id: f.id, name: f.name, channel });
      break;
    }
    case 'floor_release': if (room.floors.get(m.txId)?.id === c.peer.id) release(c.room, m.txId); break;
    case 'leave': c.drop(); break;
  }
}

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) return socket.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  conns.add(new Conn(socket));
});

setInterval(() => { const now = Date.now(); for (const c of conns) if (now - c.seen > 10000) c.drop(); }, 2000);

server.listen(PORT, '0.0.0.0', () => {
  const s = TLS ? 's' : '';
  console.log(`TapTalk relay ready.\n  This phone:  http${s}://localhost:${PORT}`);
  for (const ip of hostIps()) console.log(`  Others:      ws${s}://${ip}:${PORT}`);
});
