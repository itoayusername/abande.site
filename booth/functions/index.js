// Payments only. Needs the Firebase Blaze plan. Deploy: firebase deploy --only functions
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const admin = require('firebase-admin'); admin.initializeApp();
const db = admin.database(), opts = { region: 'asia-southeast1' };
const val = async p => (await db.ref(p).get()).val();

async function pm(path, method, key, attrs) {
  const r = await fetch('https://api.paymongo.com/v1' + path, { method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64') },
    body: attrs ? JSON.stringify({ data: { attributes: attrs } }) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpsError('internal', j.errors?.[0]?.detail || 'paymongo_error');
  return j.data;
}
async function asOwner(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', 'auth');
  const id = req.data.boothId;
  if (!/^[a-z0-9]{4,32}$/.test(id || '') || (await val(`booths/${id}/owner`)) !== req.auth.uid) throw new HttpsError('permission-denied', 'owner');
  return id;
}

exports.createPayment = onCall(opts, async req => {
  const id = await asOwner(req);
  const s = (await val(`booths/${id}/settings`)) || {};
  if (!(s.price > 0) || s.rentMode) throw new HttpsError('failed-precondition', 'free');
  const pk = await val(`booths/${id}/keys/pk`), sk = await val(`booths/${id}/secrets/sk`);
  if (!pk || !sk) throw new HttpsError('failed-precondition', 'no_keys');
  const amount = Math.max(100, Math.round(s.price * 100));
  const pi = await pm('/payment_intents', 'POST', sk, { amount, currency: 'PHP', payment_method_allowed: ['qrph'], description: 'Photobooth session' });
  const m = await pm('/payment_methods', 'POST', pk, { type: 'qrph', billing: { name: 'Photobooth Guest', email: 'guest@example.com', phone: '09000000000' } });
  const at = await pm(`/payment_intents/${pi.id}/attach`, 'POST', pk, { payment_method: m.id, client_key: pi.attributes.client_key });
  const qr = at.attributes.next_action?.code?.image_url;
  if (!qr) throw new HttpsError('internal', 'no_qr');
  const ref = db.ref(`booths/${id}/tx`).push();
  await ref.set({ t: admin.database.ServerValue.TIMESTAMP, cost: amount / 100, status: 'pending', session: false, pi: pi.id });
  return { tx: ref.key, qr };
});

exports.checkPayment = onCall(opts, async req => {
  const id = await asOwner(req), ref = db.ref(`booths/${id}/tx/${req.data.tx}`), tx = (await ref.get()).val();
  if (!tx) throw new HttpsError('not-found', 'tx');
  if (tx.status !== 'pending') return { status: tx.status };
  const sk = await val(`booths/${id}/secrets/sk`);
  if (req.data.cancel) { await ref.update({ status: 'expired' }); pm(`/payment_intents/${tx.pi}/cancel`, 'POST', sk).catch(() => {}); return { status: 'expired' }; }
  const pi = await pm(`/payment_intents/${tx.pi}`, 'GET', sk);
  if (pi.attributes.status === 'succeeded') { await ref.update({ status: 'paid' }); return { status: 'paid' }; }
  return { status: 'pending' };
});

exports.testKey = onCall(opts, async req => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'auth');
  const id = req.data.boothId;
  if (!(await val(`booths/${id}/admins/${req.auth.uid}`))) throw new HttpsError('permission-denied', 'admin');
  const sk = await val(`booths/${id}/secrets/sk`); if (!sk) return { ok: false, error: 'No secret key saved' };
  try { await pm('/payments?limit=1', 'GET', sk); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
});
