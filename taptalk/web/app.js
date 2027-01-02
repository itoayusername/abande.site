'use strict';
(() => {
const $ = id => document.getElementById(id);
const CHANNELS = ['ALL', ...Array.from({ length: 8 }, (_, i) => 'CH-0' + (i + 1))];
const RTC_CONFIG = { iceServers: [] };            // LAN host candidates only: no STUN, no TURN
const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 20, max: 24 } };
const MAX_VIDEO_BPS = 650000;
const MAX_TX_MS = 45000;
const HB_MS = 3000, DEAD_MS = 9000, RING_MS = 30000;
const DEFAULT_PORT = 8787;
const native = window.TapTalkNative || null;   // present inside the Android app

const store = {
  get(k, s = localStorage) { try { return s.getItem(k); } catch { return null; } },
  set(k, v, s = localStorage) { try { s.setItem(k, v); } catch { /* storage blocked */ } }
};
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
let myId = null;
try { myId = sessionStorage.getItem('wt.id'); } catch { /* ignore */ }
if (!myId) { myId = rid(); try { sessionStorage.setItem('wt.id', myId); } catch { /* ignore */ } }

const S = {
  mode: 'host', name: '', room: '', url: '', channel: 'CH-01',
  active: false, joined: false, ws: null, retry: 0, retryTimer: 0, connectTimer: 0, lastAck: 0, relayRtt: null,
  peers: new Map(),   // id -> { id, name, channel, busy, online, link, rtt }
  floors: new Map(),  // txId -> { txId, id, name, channel, expiry }
  ended: new Set(),   // txIds already released (ignore late DataChannel hints)
  mic: null, wake: null, relayInfo: null
};

/* ================= tones (Web Audio) ================= */
let actx = null, ringTimer = 0;
function audioCtx() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
function beep(freq, at, dur, type = 'square', vol = 0.08) {
  const c = audioCtx(), o = c.createOscillator(), g = c.createGain(), t = c.currentTime + at;
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur);
}
function squelch() {
  const c = audioCtx(), len = Math.floor(c.sampleRate * 0.12);
  const buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource(), g = c.createGain();
  src.buffer = buf; g.gain.value = 0.12; src.connect(g).connect(c.destination); src.start();
}
const tones = {
  start() { beep(900, 0, 0.06); beep(1350, 0.07, 0.07); },
  end() { squelch(); },
  incoming() { beep(1100, 0, 0.05); },
  deny() { beep(220, 0, 0.25, 'sawtooth'); }
};
function ring(on) {
  clearInterval(ringTimer); ringTimer = 0;
  navigator.vibrate?.(0);
  if (!on) return;
  const once = () => { [0, 0.25].forEach(at => { beep(780, at, 0.18, 'sine', 0.2); beep(980, at, 0.18, 'sine', 0.15); }); navigator.vibrate?.([300, 150, 300]); };
  once(); ringTimer = setInterval(once, 2000);
}

/* ================= signaling ================= */
const wsOpen = () => S.ws && S.ws.readyState === WebSocket.OPEN;
const send = obj => { if (wsOpen()) S.ws.send(JSON.stringify(obj)); };

function setStatus(text, cls) { $('status').textContent = text; $('status').className = 'pill ' + cls; }

function connect() {
  clearTimeout(S.retryTimer);
  if (!S.active) return;
  setStatus('CONNECTING', 'wait');
  let ws;
  try { ws = new WebSocket(S.url); } catch (e) { warn('Cannot open ' + S.url + ': ' + e.message); return leaveRoom(); }
  S.ws = ws;
  S.connectTimer = setTimeout(() => lost(ws), 10000);
  ws.onopen = () => send({ t: 'join', v: 1, room: S.room, id: myId, name: S.name, channel: S.channel });
  ws.onmessage = e => { if (ws !== S.ws) return; let m; try { m = JSON.parse(e.data); } catch { return; } onSignal(m); };
  ws.onclose = ws.onerror = () => lost(ws);
}

// A socket on a phone that walked out of range can take minutes to close, so abandon it ourselves.
function lost(ws) {
  if (ws !== S.ws) return;
  clearTimeout(S.connectTimer);
  ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
  try { ws.close(); } catch { /* already closed */ }
  S.ws = null; S.joined = false; S.relayRtt = null;
  stopTx(false);
  S.floors.forEach(f => clearTimeout(f.expiry)); S.floors.clear();
  if (!S.active) return;
  setStatus('RECONNECTING', 'wait');
  if (S.retry >= 2) warn(S.mode === 'host'
    ? 'No relay is running on this phone. Host with the TapTalk Android app, or start relay.js first.'
    : 'Cannot reach ' + S.url + '. Check: this phone is on the host hotspot, mobile data is off, and the host has TapTalk open with CONNECT tapped.');
  const delay = Math.min(5000, 500 * 2 ** S.retry++) + Math.random() * 300;
  S.retryTimer = setTimeout(connect, delay);
  render();
}

setInterval(() => {
  if (!S.joined) return;
  if (Date.now() - S.lastAck > DEAD_MS) return lost(S.ws);
  send({ t: 'hb', ts: performance.now() });
  for (const p of S.peers.values()) {
    const l = p.link;
    if (l?.dc?.readyState === 'open') {
      l.dc.send(JSON.stringify({ t: 'ping', ts: performance.now() }));
      if (Date.now() - l.lastPong > DEAD_MS) p.rtt = null;
    }
  }
  render();
}, HB_MS);

function kick() { if (S.active && !S.joined && !S.ws) { S.retry = 0; connect(); } }
window.addEventListener('online', kick);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { releaseAll(); return; }
  kick(); keepAwake(); if (S.joined) send({ t: 'hb', ts: performance.now() });
});

function onSignal(m) {
  switch (m.t) {
    case 'welcome': {
      clearTimeout(S.connectTimer);
      warn('');
      if (!S.relayInfo && S.mode === 'host') $('sharePanel').hidden = false; // show the invite QR right away
      S.joined = true; S.retry = 0; S.lastAck = Date.now(); S.relayInfo = m;
      setStatus('ONLINE', 'on');
      const present = new Set(m.peers.map(p => p.id));
      for (const p of S.peers.values()) if (!present.has(p.id)) offline(p.id);
      // The newcomer (us) offers to everyone already in the room, so offers never collide.
      for (const info of m.peers) offer(upsert(info));
      m.floors.forEach(addFloor);
      send({ t: 'presence', channel: S.channel, busy: Boolean(call) });
      setupShare(m);
      break;
    }
    case 'hb_ack': S.lastAck = Date.now(); S.relayRtt = Math.round(performance.now() - m.ts); break;
    case 'peer_join': case 'peer_update': upsert(m.peer); break;
    case 'peer_leave': offline(m.id); break;
    case 'signal': onRtcSignal(m.from, m.data); break;
    case 'app': onCallMessage(m.from, m.data); break;
    case 'floor_grant': onGrant(m.txId); break;
    case 'floor_deny': if (tx.id === m.txId) { stopTx(false); tones.deny(); addFloorHint(m.holder); } break;
    case 'floor':
      if (m.state === 'lock') addFloor(m); else dropFloor(m.txId);
      break;
    case 'error': warn(m.msg); leaveRoom(); break;
  }
  render();
}

/* ================= mesh links (PTT audio + control channel) ================= */
function upsert(info) {
  let p = S.peers.get(info.id);
  if (!p) S.peers.set(info.id, p = { id: info.id, link: null, rtt: null });
  Object.assign(p, { name: info.name, channel: info.channel, busy: info.busy, online: true });
  if (tx.state === 'talking') aimAudio(p);
  return p;
}
function offline(id) {
  const p = S.peers.get(id);
  if (!p) return;
  p.online = false; p.rtt = null; p.busy = false;
  closeLink(p);
  for (const f of S.floors.values()) if (f.id === id) dropFloor(f.txId);
  if (call?.peerId === id) endCall('Peer went out of range', false);
}
function closeLink(p) {
  const l = p.link;
  if (!l) return;
  p.link = null;
  clearTimeout(l.failTimer);
  l.pc.onicecandidate = l.pc.onconnectionstatechange = l.pc.ontrack = l.pc.ondatachannel = null;
  l.dc?.close(); l.pc.close();
  l.audio.srcObject = null;
}

function makeLink(p, connId, initiator) {
  closeLink(p);
  const pc = new RTCPeerConnection(RTC_CONFIG);
  const audio = new Audio();
  audio.autoplay = true; audio.muted = Boolean(call);
  const l = p.link = { pc, connId, initiator, audio, dc: null, sender: null, queue: [], chain: Promise.resolve(), lastPong: Date.now(), failTimer: 0 };
  pc.onicecandidate = e => { if (e.candidate) send({ t: 'signal', to: p.id, data: { pc: 'mesh', connId, kind: 'ice', candidate: e.candidate } }); };
  pc.ontrack = e => { audio.srcObject = e.streams[0] || new MediaStream([e.track]); audio.play().catch(() => {}); };
  pc.onconnectionstatechange = () => {
    clearTimeout(l.failTimer);
    if (['failed', 'disconnected'].includes(pc.connectionState)) {
      p.rtt = null;
      l.failTimer = setTimeout(() => {
        if (p.link !== l || !S.joined || !p.online) return;
        if (l.initiator) offer(p);
        else send({ t: 'signal', to: p.id, data: { pc: 'mesh', kind: 'reoffer' } });
      }, pc.connectionState === 'failed' ? 1000 : 5000);
    }
    render();
  };
  return l;
}

function wireChannel(p, l, dc) {
  l.dc = dc;
  dc.onopen = () => {
    l.lastPong = Date.now();
    dc.send(JSON.stringify({ t: 'ping', ts: performance.now() }));
    if (tx.state === 'talking') aimAudio(p);
    render();
  };
  dc.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === 'ping') dc.send(JSON.stringify({ t: 'pong', ts: m.ts }));
    else if (m.t === 'pong') { l.lastPong = Date.now(); p.rtt = Math.round(performance.now() - m.ts); render(); }
    else if (m.t === 'floor_lock') { addFloor({ txId: m.txId, id: p.id, name: p.name, channel: m.channel }); render(); }
    else if (m.t === 'floor_release') { dropFloor(m.txId); render(); }
  };
}

async function offer(p) {
  const l = makeLink(p, rid(), true);
  wireChannel(p, l, l.pc.createDataChannel('ctl'));
  l.sender = l.pc.addTransceiver('audio', { direction: 'sendrecv', streams: [new MediaStream()] }).sender;
  try {
    await l.pc.setLocalDescription();
    send({ t: 'signal', to: p.id, data: { pc: 'mesh', connId: l.connId, kind: 'offer', sdp: l.pc.localDescription.sdp } });
  } catch (e) { if (p.link === l) console.warn('offer failed', e); }
}

function onRtcSignal(from, d) {
  if (!d) return;
  if (d.pc === 'call') return onCallSignal(from, d);
  const p = S.peers.get(from);
  if (!p) return;
  if (d.kind === 'reoffer') { if (p.link?.initiator) offer(p); return; }
  let l = p.link;
  if (d.kind === 'offer') {
    l = makeLink(p, d.connId, false);
    l.pc.ondatachannel = e => wireChannel(p, l, e.channel);
  }
  if (!l || l.connId !== d.connId) return; // stale connection
  l.chain = l.chain.then(() => applySignal(l, d, async () => {
    const t = l.pc.getTransceivers()[0];
    t.direction = 'sendrecv';
    l.sender = t.sender;
    l.sender.setStreams?.(new MediaStream());
    await l.pc.setLocalDescription();
    send({ t: 'signal', to: from, data: { pc: 'mesh', connId: l.connId, kind: 'answer', sdp: l.pc.localDescription.sdp } });
    if (tx.state === 'talking') aimAudio(p);
  })).catch(e => console.warn('signal', e));
}

// Shared by mesh and call connections; queues ICE that arrives before the remote description.
async function applySignal(l, d, answer) {
  if (d.kind === 'ice') {
    if (l.pc.remoteDescription) await l.pc.addIceCandidate(d.candidate);
    else l.queue.push(d.candidate);
    return;
  }
  await l.pc.setRemoteDescription({ type: d.kind, sdp: d.sdp });
  for (const c of l.queue.splice(0)) await l.pc.addIceCandidate(c);
  if (d.kind === 'offer') await answer();
}

/* ================= floor state ================= */
function addFloor(f) {
  if (S.ended.has(f.txId) || f.id === myId) return;
  const known = S.floors.get(f.txId);
  if (known) return;
  const mine = heard(f.channel);
  S.floors.set(f.txId, { ...f, expiry: setTimeout(() => { dropFloor(f.txId); render(); }, MAX_TX_MS + 2000) });
  if (mine && !call) tones.incoming();
}
function addFloorHint(h) {
  if (!h) return;
  $('floor').textContent = h.name + ' is speaking…';
}
function dropFloor(txId) {
  const f = S.floors.get(txId);
  S.ended.add(txId);
  if (S.ended.size > 200) S.ended.delete(S.ended.values().next().value);
  if (!f) return;
  clearTimeout(f.expiry); S.floors.delete(txId);
  if (heard(f.channel) && !call) tones.end();
}
const heard = ch => ch === 'ALL' || ch === S.channel;
const blocker = () => [...S.floors.values()].find(f => S.channel === 'ALL' || f.channel === 'ALL' || f.channel === S.channel);

/* ================= push-to-talk ================= */
const tx = { state: 'idle', id: null, channel: null, timer: 0, ticker: 0, started: 0 };
const held = new Set();   // which inputs are currently pressed

function pressPTT(source) {
  if (held.has(source)) return;
  const first = held.size === 0;
  held.add(source);
  if (!first || tx.state !== 'idle' || !S.joined || !S.mic || call) return;
  if (blocker()) { tones.deny(); return; }
  audioCtx();
  Object.assign(tx, { state: 'requesting', id: rid(), channel: S.channel });
  send({ t: 'floor_req', channel: tx.channel, txId: tx.id });
  render();
}
function releasePTT(source) {
  if (!held.delete(source) || held.size) return;
  stopTx(true);
}
function releaseAll() { held.clear(); stopTx(true); }

function onGrant(txId) {
  if (tx.id !== txId || tx.state !== 'requesting') { send({ t: 'floor_release', txId }); return; }
  tx.state = 'talking'; tx.started = Date.now();
  const track = S.mic.getAudioTracks()[0];
  for (const p of S.peers.values()) aimAudio(p);
  track.enabled = true;
  broadcast({ t: 'floor_lock', txId, channel: tx.channel, name: S.name });
  tones.start();
  navigator.vibrate?.(30);
  tx.timer = setTimeout(() => { stopTx(true); tones.deny(); }, MAX_TX_MS); // must release and press again
  tx.ticker = setInterval(render, 1000);
}

// Attach the mic only to peers that should hear this transmission.
function aimAudio(p) {
  const sender = p.link?.sender;
  if (!sender || !S.mic) return;
  const wanted = tx.state === 'talking' && p.online && !p.busy && (tx.channel === 'ALL' || p.channel === tx.channel);
  sender.replaceTrack(wanted ? S.mic.getAudioTracks()[0] : null).catch(() => {});
}

function stopTx(notify) {
  if (tx.state === 'idle') return;
  const { id, channel, state } = tx;
  tx.state = 'idle'; tx.id = null;
  clearTimeout(tx.timer); clearInterval(tx.ticker);
  const track = S.mic?.getAudioTracks()[0];
  if (track) track.enabled = false;
  for (const p of S.peers.values()) aimAudio(p);
  if (notify) send({ t: 'floor_release', txId: id });
  if (state === 'talking') { broadcast({ t: 'floor_release', txId: id, channel, name: S.name }); tones.end(); }
  render();
}
function broadcast(msg) {
  for (const p of S.peers.values()) if (p.link?.dc?.readyState === 'open') p.link.dc.send(JSON.stringify(msg));
}

window.onHardwarePTT = pressed => (pressed ? pressPTT('hardware') : releasePTT('hardware'));

const pttBtn = $('ptt');
pttBtn.addEventListener('pointerdown', e => { e.preventDefault(); try { pttBtn.setPointerCapture(e.pointerId); } catch { /* ignore */ } pressPTT('touch'); });
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) pttBtn.addEventListener(ev, () => releasePTT('touch'));
pttBtn.addEventListener('contextmenu', e => e.preventDefault());
const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
window.addEventListener('keydown', e => {
  if (e.code !== 'Space' || typing() || !S.active || !$('modal').hidden || call) return;
  e.preventDefault();
  if (!e.repeat) pressPTT('space');
});
window.addEventListener('keyup', e => { if (e.code === 'Space' && held.has('space')) { e.preventDefault(); releasePTT('space'); } });
window.addEventListener('blur', () => { releasePTT('space'); releasePTT('touch'); });

/* ================= video calls ================= */
let call = null;
// { id, peerId, state: 'outgoing'|'incoming'|'connecting'|'live', stream, pc, queue, chain, facing, muted, camOff, timer }
const app = (to, data) => send({ t: 'app', to, data });

function newCall(peerId, id, state) {
  releaseAll();
  call = { id, peerId, state, stream: null, pc: null, queue: [], chain: Promise.resolve(), pending: [], facing: 'user', muted: false, camOff: false, busyCam: false };
  call.timer = setTimeout(() => endCall('No answer'), RING_MS);
  send({ t: 'presence', channel: S.channel, busy: true });
  for (const p of S.peers.values()) if (p.link) p.link.audio.muted = true;
  return call;
}

function startCall(peerId) {
  const p = S.peers.get(peerId);
  if (call || !S.joined || !p?.online || p.busy) return;
  audioCtx();
  newCall(peerId, rid(), 'outgoing');
  app(peerId, { t: 'video_invite', callId: call.id });
  showCall('Calling ' + p.name + '…');
  ring(true);
}

async function getCallMedia(c) {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: { ...VIDEO, facingMode: c.facing } }); }
  catch (e) { warn('Camera unavailable: ' + e.name); return false; }
  if (call !== c) { stream.getTracks().forEach(t => t.stop()); return false; } // hung up while waiting
  c.stream = stream;
  showLocal(c);
  return true;
}

function makeCallPc(c) {
  const pc = c.pc = new RTCPeerConnection(RTC_CONFIG);
  pc.onicecandidate = e => { if (e.candidate) send({ t: 'signal', to: c.peerId, data: { pc: 'call', connId: c.id, kind: 'ice', candidate: e.candidate } }); };
  const remote = new MediaStream();
  pc.ontrack = e => { remote.addTrack(e.track); $('remoteVideo').srcObject = remote; $('remoteVideo').play().catch(() => {}); };
  pc.onconnectionstatechange = () => {
    if (call !== c) return;
    const s = pc.connectionState;
    clearTimeout(c.timer);
    if (s === 'connected') { c.state = 'live'; $('callStatus').textContent = S.peers.get(c.peerId)?.name || ''; capBitrate(c); }
    else if (s === 'failed') endCall('Connection lost');
    else if (s === 'disconnected') c.timer = setTimeout(() => endCall('Connection lost'), 10000);
  };
  c.stream.getTracks().forEach(t => pc.addTrack(t, c.stream));
}

async function capBitrate(c) {
  const sender = c.pc.getTransceivers().find(t => t.receiver.track.kind === 'video')?.sender;
  if (!sender) return;
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  params.encodings[0].maxBitrate = MAX_VIDEO_BPS;
  params.encodings[0].maxFramerate = 24;
  params.degradationPreference = 'balanced';
  try { await sender.setParameters(params); } catch (e) { console.warn('setParameters', e); }
}

async function onCallMessage(from, d) {
  if (!d?.callId) return;
  const p = S.peers.get(from);
  if (d.t === 'video_invite') {
    if (!p) return;
    if (call) {
      // Both pressed "Video" at once: the lower id's invite wins.
      if (call.state === 'outgoing' && call.peerId === from && from < myId) {
        clearTimeout(call.timer); ring(false);
        call.id = d.callId; call.state = 'incoming';
        return accept();
      }
      if (!(call.state === 'outgoing' && call.peerId === from)) app(from, { t: 'video_decline', callId: d.callId, reason: 'busy' });
      return;
    }
    newCall(from, d.callId, 'incoming');
    $('modalTitle').textContent = p.name + ' is calling (video)';
    $('modal').hidden = false;
    ring(true);
    return;
  }
  const c = call;
  if (!c || c.id !== d.callId || c.peerId !== from) return;
  if (d.t === 'video_accept' && c.state === 'outgoing') {
    clearTimeout(c.timer); ring(false);
    c.state = 'connecting';
    c.timer = setTimeout(() => endCall('Could not connect'), RING_MS);
    $('callStatus').textContent = 'Connecting…';
    if (!await getCallMedia(c)) { if (call === c) endCall('Camera unavailable'); return; }
    makeCallPc(c);
    await c.pc.setLocalDescription();
    if (call === c) send({ t: 'signal', to: from, data: { pc: 'call', connId: c.id, kind: 'offer', sdp: c.pc.localDescription.sdp } });
  } else if (d.t === 'video_decline') endCall(d.reason === 'busy' ? 'Unit is busy' : 'Call declined', false);
  else if (d.t === 'video_hangup') endCall('Call ended', false);
}

async function accept() {
  const c = call;
  if (!c || c.state !== 'incoming') return;
  clearTimeout(c.timer); ring(false); audioCtx();
  $('modal').hidden = true;
  c.state = 'connecting';
  c.timer = setTimeout(() => endCall('Could not connect'), RING_MS);
  showCall('Connecting…');
  if (!await getCallMedia(c)) { if (call === c) { app(c.peerId, { t: 'video_decline', callId: c.id }); endCall('Camera unavailable', false); } return; }
  makeCallPc(c);
  app(c.peerId, { t: 'video_accept', callId: c.id });
}

function onCallSignal(from, d) {
  const c = call;
  if (!c || c.peerId !== from || c.id !== d.connId || !c.pc) return;
  c.chain = c.chain.then(() => applySignal(c, d, async () => {
    await c.pc.setLocalDescription();
    send({ t: 'signal', to: from, data: { pc: 'call', connId: c.id, kind: 'answer', sdp: c.pc.localDescription.sdp } });
  })).catch(e => console.warn('call signal', e));
}

function endCall(reason, notify = true) {
  const c = call;
  if (!c) return;
  call = null;
  clearTimeout(c.timer); ring(false);
  if (notify) app(c.peerId, c.state === 'incoming' ? { t: 'video_decline', callId: c.id } : { t: 'video_hangup', callId: c.id });
  c.stream?.getTracks().forEach(t => t.stop());   // camera and mic off immediately
  c.pc?.close();
  $('remoteVideo').srcObject = null; $('localVideo').srcObject = null;
  $('callView').hidden = true; $('modal').hidden = true;
  for (const p of S.peers.values()) if (p.link) p.link.audio.muted = false;
  send({ t: 'presence', channel: S.channel, busy: false });
  if (reason) flash(reason);
  render();
}

function showCall(text) {
  $('callStatus').textContent = text;
  $('callView').hidden = false;
  syncCallButtons();
}
function showLocal(c) {
  $('localVideo').srcObject = c.stream;
  $('localVideo').classList.toggle('mirror', c.facing === 'user');
}
function syncCallButtons() {
  $('muteBtn').textContent = call?.muted ? 'Unmute' : 'Mute';
  $('muteBtn').classList.toggle('active', Boolean(call?.muted));
  $('camBtn').textContent = call?.camOff ? 'Cam on' : 'Cam off';
  $('camBtn').classList.toggle('active', Boolean(call?.camOff));
  $('flipBtn').disabled = Boolean(call?.camOff);
}
function toggleMute() {
  const track = call?.stream?.getAudioTracks()[0];
  if (!track) return;
  call.muted = !call.muted; track.enabled = !call.muted;
  syncCallButtons();
}

// Stops the capture device (not just track.enabled) so an "off" camera draws no power.
async function swapCamera(off, facing) {
  const c = call;
  if (!c?.stream || !c.pc || c.busyCam) return;
  c.busyCam = true;
  const sender = c.pc.getTransceivers().find(t => t.receiver.track.kind === 'video')?.sender;
  const old = c.stream.getVideoTracks()[0];
  if (old) { old.stop(); c.stream.removeTrack(old); }   // many phones cannot open two cameras
  let track = null;
  if (!off) {
    for (const mode of [facing, c.facing]) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { ...VIDEO, facingMode: mode } });
        track = s.getVideoTracks()[0]; c.facing = mode; break;
      } catch (e) { warn('Camera unavailable: ' + e.name); }
    }
  }
  if (call !== c) { track?.stop(); return; }
  if (track) c.stream.addTrack(track);
  await sender?.replaceTrack(track).catch(() => {});
  c.camOff = !track;
  c.busyCam = false;
  showLocal(c); syncCallButtons();
}

$('acceptBtn').onclick = accept;
$('declineBtn').onclick = () => endCall('', true);
$('hangBtn').onclick = () => endCall('Call ended');
$('muteBtn').onclick = toggleMute;
$('camBtn').onclick = () => call && swapCamera(!call.camOff, call.facing);
$('flipBtn').onclick = () => call && swapCamera(false, call.facing === 'user' ? 'environment' : 'user');

/* ================= rendering ================= */
let flashTimer = 0, flashText = '';
function flash(text) { flashText = text; clearTimeout(flashTimer); flashTimer = setTimeout(() => { flashText = ''; render(); }, 3000); render(); }
function warn(text) { $('warning').textContent = text; $('warning').hidden = !text; }

for (const ch of CHANNELS) {
  const b = document.createElement('button');
  b.textContent = ch; b.dataset.ch = ch; b.setAttribute('role', 'radio');
  b.onclick = () => {
    if (ch === S.channel) return;
    releaseAll();
    S.channel = ch; store.set('wt.channel', ch);
    send({ t: 'presence', channel: ch, busy: Boolean(call) });
    render();
  };
  $('channels').append(b);
}

const rows = new Map(); // peer id -> { li, info, detail, button }  (updated in place so taps are not lost)
function peerRow(p) {
  let r = rows.get(p.id);
  if (r) return r;
  const li = document.createElement('li'), dot = document.createElement('span'), info = document.createElement('div');
  const name = document.createElement('span'), detail = document.createElement('small'), button = document.createElement('button');
  dot.className = 'dot'; info.className = 'info'; button.className = 'small'; button.textContent = 'Video Call';
  button.onclick = () => startCall(p.id);
  info.append(name, detail); li.append(dot, info, button); $('peers').append(li);
  rows.set(p.id, r = { li, name, detail, button });
  return r;
}

function render() {
  document.querySelectorAll('#channels button').forEach(b => b.setAttribute('aria-checked', b.dataset.ch === S.channel));

  for (const p of S.peers.values()) {
    const r = peerRow(p);
    const linked = p.online && p.link?.dc?.readyState === 'open' && p.link.pc.connectionState === 'connected';
    r.li.className = !p.online ? 'offline' : linked ? 'online' : 'linking';
    r.name.textContent = p.name;
    const state = !p.online ? 'offline' : !linked ? 'linking…' : p.rtt == null ? 'online' : p.rtt + ' ms';
    r.detail.textContent = p.channel + ' · ' + state + (p.busy ? ' · in call' : '');
    r.button.disabled = !S.joined || !p.online || p.busy || Boolean(call);
  }

  const other = blocker();
  const floor = $('floor');
  let text = 'Channel clear', cls = '';
  if (tx.state === 'talking') { text = 'ON AIR · ' + tx.channel + ' · ' + Math.max(0, Math.ceil((MAX_TX_MS - (Date.now() - tx.started)) / 1000)) + 's'; cls = 'tx'; }
  else if (other) { text = other.name + ' is speaking…' + (other.channel !== S.channel ? ' (' + other.channel + ')' : ''); cls = 'busy'; }
  else if (flashText) text = flashText;
  else if (!S.joined) text = 'Waiting for host…';
  floor.textContent = text; floor.className = cls;

  pttBtn.disabled = !S.joined || !S.mic || Boolean(call);
  pttBtn.className = tx.state === 'talking' ? 'tx' : tx.state === 'requesting' ? 'wait' : other ? 'busy' : '';
  $('pttLabel').textContent = tx.state === 'talking' ? 'TALKING' : other ? 'BUSY' : 'HOLD TO TALK';
  $('pttSub').textContent = S.relayRtt != null ? 'relay ' + S.relayRtt + ' ms' : 'or hold Space';
}

/* ================= join link, QR, scanning ================= */
const isLocalName = h => /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(h);

// Accepts a bare IP, ip:port, a ws:// URL (with ?room=) or a full app link (?signal=&room=).
function parseTarget(raw) {
  let s = raw.trim();
  if (!s) return null;
  if (!/^[a-z]+:\/\//i.test(s)) s = (location.protocol === 'https:' && location.port === String(DEFAULT_PORT) ? 'wss://' : 'ws://') + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  const room = u.searchParams.get('room') || '';
  if (u.protocol === 'http:' || u.protocol === 'https:') {
    const sig = u.searchParams.get('signal');
    return sig && /^wss?:\/\//i.test(sig) ? { url: new URL(sig).href, room } : null;
  }
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return null;
  if (!u.port && !/:\d+(\/|\?|$)/.test(s.slice(5))) u.port = DEFAULT_PORT;
  u.search = '';
  return { url: u.href, room };
}

function nativeIps() {
  try { return native ? JSON.parse(native.hostIps()) : []; } catch { return []; }
}
function setupShare(w) {
  if (S.mode !== 'host') return;
  $('shareBtn').hidden = false;
  const own = location.hostname;
  const ips = [...new Set([...nativeIps(), ...(w.hostIps || []), ...(isLocalName(own) && !/^(localhost|127\.|\[)/.test(own) ? [own] : [])])];
  $('ipSelect').replaceChildren(...ips.map(ip => new Option(ip, ip)));
  if (!ips.length) { $('ipSelect').append(new Option('not detected: joiners using the app find it themselves', '')); }
  updateShare();
}
function updateShare() {
  const w = S.relayInfo;
  const ip = $('ipManual').value.trim() || $('ipSelect').value;
  let link = '';
  if (ip && w) {
    const signal = (w.tls ? 'wss://' : 'ws://') + ip + ':' + w.port;
    const publicApp = location.protocol === 'https:' && !isLocalName(location.hostname) && location.hostname !== 'appassets.androidplatform.net';
    const base = publicApp ? location.origin + location.pathname : w.tls ? 'https://' + ip + ':' + w.port + '/' : null;
    link = base ? base + '?signal=' + encodeURIComponent(signal) + '&room=' + encodeURIComponent(S.room)
                : signal + '/?room=' + encodeURIComponent(S.room);
  }
  $('linkOut').value = link;
  $('qrCanvas').hidden = !link;
  if (link) try { window.drawQR($('qrCanvas'), link); } catch { $('qrCanvas').hidden = true; }
}
$('ipSelect').onchange = updateShare;
$('ipManual').oninput = updateShare;
$('shareBtn').onclick = () => {
  $('sharePanel').hidden = !$('sharePanel').hidden;
  if (!$('sharePanel').hidden && S.relayInfo) setupShare(S.relayInfo); // the hotspot IP may have changed
};
$('copyBtn').onclick = async () => {
  try { await navigator.clipboard.writeText($('linkOut').value); flash('Link copied'); }
  catch { $('linkOut').select(); }
};

let scanStream = null;
function stopScan() { scanStream?.getTracks().forEach(t => t.stop()); scanStream = null; $('scanVideo').hidden = true; }
$('scanBtn').hidden = false;
const scanCanvas = document.createElement('canvas');
function readQR(video) {
  if (!video.videoWidth) return '';
  scanCanvas.width = video.videoWidth; scanCanvas.height = video.videoHeight;
  const g = scanCanvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0);
  const img = g.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
  return window.jsQR(img.data, img.width, img.height)?.data || '';
}
$('scanBtn').onclick = async () => {
  if (scanStream) return stopScan();
  const video = $('scanVideo');
  try {
    const stream = scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 640 } } });
    video.srcObject = stream; video.hidden = false; await video.play();
    while (scanStream === stream) {
      const text = readQR(video), target = text && parseTarget(text);
      if (target) {
        $('hostInput').value = text;
        hostTyped = true;
        if (target.room) $('pinInput').value = target.room;
        stopScan();
        flash('Code scanned');
        if (target.room && $('nameInput').value.trim()) joinRoom();
      } else await new Promise(r => setTimeout(r, 200));
    }
  } catch (e) { stopScan(); warn('Scanner unavailable: ' + e.name + '. Type the host IP instead.'); }
};

/* ================= join / leave ================= */
async function keepAwake() {
  if (!S.active || document.hidden) return;
  try { S.wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}

// In the app, a joiner never has to type the IP: the hotspot host is the Wi-Fi gateway.
let hostTyped = false;
function autoHost() {
  if (!native || S.active || S.mode !== 'join' || hostTyped) return;
  let ip = '';
  try { ip = native.gatewayIp(); } catch { /* older build */ }
  if (ip) $('hostInput').value = ip;
  $('joinHint').textContent = ip
    ? 'Host found on this Wi-Fi: ' + ip + '. Enter the room PIN shown on the host screen.'
    : 'Connect this phone to the host hotspot first, then return here.';
}
$('hostInput').addEventListener('input', () => { hostTyped = Boolean($('hostInput').value); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) autoHost(); });
setInterval(autoHost, 3000);

function setMode(mode) {
  S.mode = mode;
  $('hostTab').classList.toggle('active', mode === 'host');
  $('joinTab').classList.toggle('active', mode === 'join');
  $('hostFields').hidden = mode !== 'host';
  $('joinFields').hidden = mode !== 'join';
  $('signalInput').closest('details').hidden = mode !== 'host';
  if (mode !== 'join') stopScan();
  autoHost();
}

async function joinRoom() {
  warn('');
  autoHost();
  const target = parseTarget(S.mode === 'host' ? $('signalInput').value : $('hostInput').value);
  if (!target) return warn('Enter a valid host IP, ws:// address or join link.');
  const pin = (S.mode === 'join' && target.room) || $('pinInput').value.trim();
  if (!pin) return warn('Enter the room PIN shown on the host phone.');
  if (!window.isSecureContext || !navigator.mediaDevices) return warn('This address cannot use the microphone. Open the installed HTTPS app, http://localhost on the host phone, or set up certificates (see README).');
  if (native) {
    if (S.mode === 'host') {
      const problem = native.startRelay();
      if (problem) return warn(problem);
      target.url = 'ws://localhost:' + DEFAULT_PORT + '/';
    }
    native.bindWifi(S.mode === 'join');
  }
  $('connectBtn').disabled = true;
  audioCtx();
  try {
    // Asking before any RTCPeerConnection also makes Chrome expose real LAN IPs instead of mDNS names.
    S.mic = await navigator.mediaDevices.getUserMedia({ audio: AUDIO });
  } catch (e) { $('connectBtn').disabled = false; return warn('Microphone is required: ' + e.name); }
  S.mic.getAudioTracks()[0].enabled = false;
  stopScan();
  Object.assign(S, { url: target.url, room: pin, name: $('nameInput').value.trim() || 'Unit-' + myId.slice(0, 3), active: true, retry: 0 });
  store.set('wt.name', S.name); store.set('wt.mode', S.mode);
  if (S.mode === 'join') store.set('wt.host', $('hostInput').value.trim());
  store.set('wt.pin', pin);
  $('roomLabel').textContent = pin;
  $('connectView').hidden = true; $('radioView').hidden = false; $('connectBtn').disabled = false;
  document.activeElement?.blur();
  keepAwake(); connect(); render();
}

function leaveRoom() {
  if (call) endCall('');
  releaseAll();
  S.active = false; S.joined = false;
  clearTimeout(S.retryTimer); clearTimeout(S.connectTimer);
  send({ t: 'leave' });
  S.relayInfo = null;
  if (S.ws) { S.ws.onclose = S.ws.onerror = S.ws.onmessage = null; S.ws.close(); S.ws = null; }
  for (const p of S.peers.values()) closeLink(p);
  S.peers.clear(); rows.clear(); $('peers').replaceChildren();
  S.floors.forEach(f => clearTimeout(f.expiry)); S.floors.clear();
  S.mic?.getTracks().forEach(t => t.stop()); S.mic = null;
  if (native) { native.stopRelay(); native.bindWifi(false); }
  warn('');
  S.wake?.release().catch(() => {}); S.wake = null;
  $('connectView').hidden = false; $('radioView').hidden = true; $('shareBtn').hidden = true; $('sharePanel').hidden = true;
  setStatus('OFFLINE', 'off');
}

$('hostTab').onclick = () => setMode('host');
$('joinTab').onclick = () => {
  if (!store.get('wt.pin') && $('pinInput').value === newPin) $('pinInput').value = '';
  setMode('join');
};
$('connectBtn').onclick = joinRoom;
$('leaveBtn').onclick = leaveRoom;
window.addEventListener('pagehide', () => { releaseAll(); if (call) endCall(''); send({ t: 'leave' }); });

/* ---- initial form values ---- */
const query = new URLSearchParams(location.search);
$('nameInput').value = store.get('wt.name') || '';
const savedChannel = store.get('wt.channel');
if (CHANNELS.includes(savedChannel)) S.channel = savedChannel;
const servedByRelay = !native && isLocalName(location.hostname) && location.port !== '';
$('signalInput').value = servedByRelay
  ? (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host
  : 'ws://localhost:' + DEFAULT_PORT;
const newPin = String(1000 + crypto.getRandomValues(new Uint16Array(1))[0] % 9000);
if (query.get('signal')) {
  setMode('join');
  $('hostInput').value = query.get('signal');
  $('pinInput').value = query.get('room') || '';
} else {
  $('hostInput').value = store.get('wt.host') || '';
  setMode(store.get('wt.mode') === 'join' ? 'join' : 'host');
  $('pinInput').value = store.get('wt.pin') || (S.mode === 'host' ? newPin : '');
}
if (native) {
  autoHost();
  $('signalInput').closest('label').hidden = true;
  $('signalInput').closest('details').style.display = 'none';
  $('hostHint').textContent = "Turn on this phone's hotspot, then tap CONNECT. Keep TapTalk open: this phone runs the room.";
}
if (!window.isSecureContext) warn('Insecure address: microphone and camera are blocked here. See README for setup.');
render();

/* ---- offline support + updates ---- */
if (!native && 'serviceWorker' in navigator && window.isSecureContext) { // the app ships its files in the APK
  let restarting = false;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    const offerUpdate = worker => {
      if (!worker || !navigator.serviceWorker.controller) return;
      $('updateBtn').hidden = false;
      $('updateBtn').onclick = () => { restarting = true; worker.postMessage('activate'); };
    };
    offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w.addEventListener('statechange', () => { if (w.state === 'installed') offerUpdate(w); });
    });
    const check = () => reg.update().catch(() => {}); // fails quietly when offline
    check();
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }).catch(e => console.warn('service worker', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (restarting) location.reload(); });
}
})();
