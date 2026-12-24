// JIA POS auto-reply: Cloudflare Worker (free plan). Runs every minute by Cron Trigger.
// Needs one secret named SERVICE_ACCOUNT = the whole Firebase service account JSON.

        // matching: how much of each phrase shows up in the message (typos of one letter allowed)
        const STOP = new Set('a an the is are was were be to of for in on at and or but with my our your i we you it this that can could would please pls po ng ang mga sa na ko ako namin kayo mo lang din ba yung may ito yan'.split(' '));
        const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ');
        const flat = (s) => norm(s).replace(/\s+/g, ' ').trim();
        const stem = (w) => w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w;
        const toks = (s) => norm(s).split(/\s+/).filter((w) => w && !STOP.has(w)).map(stem);
        function lev1(a, b) {
            if (a === b) return true;
            if (Math.abs(a.length - b.length) > 1) return false;
            let i = 0, j = 0, e = 0;
            while (i < a.length && j < b.length) {
                if (a[i] === b[j]) { i++; j++; continue; }
                if (++e > 1) return false;
                if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; }
            }
            return e + (a.length - i) + (b.length - j) <= 1;
        }
        const tokHit = (t, arr) => arr.includes(t) || (t.length >= 5 && arr.some((x) => x.length >= 5 && lev1(t, x)));
        function ruleScore(rule, text) {
            const mt = toks(text), nt = ' ' + flat(text) + ' ';
            let best = 0, hits = 0, bestT = '';
            (rule.triggers || []).forEach((tr) => {
                const tt = toks(tr);
                if (!tt.length) return;
                let cov = nt.includes(' ' + flat(tr) + ' ') ? 1 : tt.filter((t) => tokHit(t, mt)).length / tt.length;
                if (tt.length === 1 && cov > 0.85) cov = 0.85;     // one lone keyword is weaker evidence
                if (cov >= 0.6) hits++;
                if (cov > best) { best = cov; bestT = tr; }
            });
            if (hits > 1) best = Math.min(1, best + 0.1 * (hits - 1) + (best < 1 ? 0.1 : 0));
            return { score: Math.round(best * 100), trigger: bestT };
        }
        const REQ_FORM = /^(Plan request: \w+ plan|PLAN CANCELLATION REQUEST|Online store add-on request|Premium online store request)/i;
        const thrOf = (cfg, r) => Number(r.threshold) > 0 ? Number(r.threshold) : cfg.threshold;
        // your rules plus the approved learned answers (learned ones need at least 80%)
        const allRules = (cfg, learned) => (cfg.rules || []).concat((learned || []).filter((l) => l.approved).map((l) => ({
            id: l.id, name: 'Learned: ' + String((l.triggers || [''])[0]).slice(0, 40), triggers: l.triggers, reply: l.reply, threshold: Math.max(80, cfg.threshold)
        })));
        function evaluate(cfg, learned, text) {
            const scores = allRules(cfg, learned).filter((r) => r.enabled !== false).map((r) => Object.assign({ r }, ruleScore(r, text))).sort((a, b) => b.score - a.score);
            const nt = ' ' + flat(text) + ' ';
            const bad = String(cfg.never || '').split(',').map(flat).filter(Boolean).find((x) => nt.includes(' ' + x + ' '));
            const best = scores[0], second = best && scores.slice(1).find((s) => s.r.reply !== best.r.reply);
            const out = { scores, best, second, decision: 'route', reason: '' };
            if (REQ_FORM.test(String(text).trim())) { out.decision = 'form'; out.reason = 'Plan request form'; return out; }
            if (bad) { out.reason = 'Contains "' + bad + '"'; return out; }
            if (!best) { out.reason = 'No rules yet'; return out; }
            const thr = thrOf(cfg, best.r);
            if (best.score < thr) { out.reason = 'Best match ' + best.score + '% is under ' + thr + '%'; return out; }
            if (cfg.guard && second && second.score >= thrOf(cfg, second.r) && best.score - second.score < 10) { out.reason = 'Two rules match about equally (' + best.r.name + ' / ' + second.r.name + ')'; return out; }
            out.decision = 'auto';
            return out;
        }
        // The owner's question that a manual reply answers (null for follow-ups and announcements)
        function questionFor(history, reply) {
            if (reply.sender !== 'super' || reply.auto || reply.room || !reply.text) return null;
            const before = history.filter((x) => !x.room && x.id !== reply.id && (x.timestamp || 0) < reply.timestamp && !(x.sender === 'super' && x.auto))
                .sort((a, b) => a.timestamp - b.timestamp);
            const q = before[before.length - 1];
            if (!q || q.sender === 'super' || !q.text || reply.timestamp - q.timestamp > 48 * 3600000) return null;
            if (REQ_FORM.test(q.text.trim()) || !toks(q.text).length || q.text.length > 300) return null;
            return q;
        }
        // Folds one question + your answer into the learned list. Returns the entry to store, or null.
        function learnEntry(cfg, learned, q, reply, firstName) {
            if (learned.some((l) => (l.sources || []).includes(reply.id))) return null;
            let answer = reply.text.trim();
            const nm = String(firstName || '').trim().split(' ')[0];
            if (nm.length > 2) answer = answer.replace(new RegExp('\\b' + nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi'), '{name}');
            if (answer.length < 8) return null;
            // anything that looks private always waits for your approval
            const risky = /password|otp|\bpin\b|@|\d{6,}/i.test(answer);
            const approved = !!cfg.autoApprove && !risky;
            const near = learned.map((l) => ({ l, s: ruleScore(l, q.text).score })).filter((x) => x.s >= 80).sort((a, b) => b.s - a.s)[0];
            if (!near) return { id: q.id, triggers: [q.text.trim()], reply: answer, approved, confirms: 1, sources: [reply.id], updatedAt: reply.timestamp };
            const l = near.l, same = flat(l.reply) === flat(answer);
            return Object.assign({}, l, {
                triggers: l.triggers.some((t) => flat(t) === flat(q.text)) ? l.triggers : l.triggers.concat(q.text.trim()).slice(-20),
                reply: answer,
                approved: same ? (l.approved || approved) : approved,      // a changed answer needs approval again
                confirms: same ? (l.confirms || 1) + 1 : 1,
                sources: (l.sources || []).concat(reply.id).slice(-30), updatedAt: reply.timestamp
            });
        }

// ---------------- Firestore over REST ----------------
const WINDOW = 10 * 60000;   // only look at the last 10 minutes of messages
const MAX = 2;               // messages per run, to stay under the free 50 subrequests
let cached = null;
let pausedUntil = 0;         // stop asking for a while once the daily quota is used up
let used = 0;                // requests made in this run (the free plan allows 50)
const EVERY = 20000, CHECKS = 3;   // check every 10 seconds, 6 times per one-minute tick

const b64 = (x) => btoa(typeof x === 'string' ? x : String.fromCharCode(...new Uint8Array(x))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function token(sa) {
    if (cached && cached.exp > Date.now() + 60000) return cached.t;
    const now = Math.floor(Date.now() / 1000), uri = 'https://oauth2.googleapis.com/token';
    const unsigned = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: uri, iat: now, exp: now + 3600 }));
    const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const sig = b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
    const r = await fetch(uri, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + sig }) });
    if (!r.ok) throw new Error('Sign-in failed: ' + await r.text());
    cached = { t: (await r.json()).access_token, exp: Date.now() + 3500000 };
    return cached.t;
}
const enc = (v) => v === null || v === undefined ? { nullValue: null }
    : typeof v === 'boolean' ? { booleanValue: v }
    : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
    : typeof v === 'string' ? { stringValue: v }
    : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } }
    : { mapValue: { fields: encFields(v) } };
const encFields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const dec = (v) => 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue
    : 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue
    : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec) : 'mapValue' in v ? decFields(v.mapValue.fields) : null;
const decFields = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, dec(v)]));
const toDoc = (d) => Object.assign(decFields(d.fields), { id: d.name.split('/').pop() });

async function connect(env) {
    const sa = JSON.parse(env.SERVICE_ACCOUNT), auth = 'Bearer ' + await token(sa);
    const root = 'projects/' + sa.project_id + '/databases/(default)/documents';
    const call = async (path, method, body, okStatus) => {
        used++;
        const r = await fetch('https://firestore.googleapis.com/v1/' + root + path, { method: method || 'GET', headers: { authorization: auth, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
        if (r.status === okStatus) return null;
        if (!r.ok) throw new Error('Firestore ' + r.status + ': ' + await r.text());
        return r.json();
    };
    const at = (p) => '/' + p.split('/').map(encodeURIComponent).join('/');
    return {
        get: async (p) => { const d = await call(at(p), 'GET', null, 404); return d && toDoc(d); },
        list: async (p) => ((await call(at(p) + '?pageSize=300')).documents || []).map(toDoc),
        set: (p, o) => call(at(p), 'PATCH', { fields: encFields(o) }),
        // changes only the listed fields of an existing document
        patch: (p, o) => call(at(p) + '?currentDocument.exists=true&' + Object.keys(o).map((k) => 'updateMask.fieldPaths=' + k).join('&'), 'PATCH', { fields: encFields(o) }),
        where: async (col, field, value) => (await call(':runQuery', 'POST', { structuredQuery: { from: [{ collectionId: col }], where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: enc(value) } } } }))
            .filter((x) => x.document).map((x) => toDoc(x.document)),
        create: (col, id, o) => call('/' + col + '?documentId=' + encodeURIComponent(id), 'POST', { fields: encFields(o) }, 409),
        query: async (field, op, value) => (await call(':runQuery', 'POST', { structuredQuery: { select: { fields: ['adminEmail', 'sender', 'senderName', 'recipient', 'text', 'timestamp', 'auto', 'autoKind', 'end', 'room', 'replyTo'].map((fieldPath) => ({ fieldPath })) }, from: [{ collectionId: 'messages' }], where: { fieldFilter: { field: { fieldPath: field }, op, value: enc(value) } } } }))
            .filter((x) => x.document).map((x) => toDoc(x.document)),
        pending: async () => (await call('/' + ROOT + ':runQuery', 'POST', { structuredQuery: { from: [{ collectionId: 'notices' }], where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: enc('pending') } } } }))
            .filter((x) => x.document).map((x) => toDoc(x.document)),
        scheduled: async () => (await call('/' + ROOT + ':runQuery', 'POST', { structuredQuery: { from: [{ collectionId: 'changes' }], where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: enc('scheduled') } } } }))
            .filter((x) => x.document).map((x) => toDoc(x.document)),
        history: async (email) => (await call(':runQuery', 'POST', { structuredQuery: { select: { fields: ['adminEmail', 'sender', 'senderName', 'recipient', 'text', 'timestamp', 'auto', 'autoKind', 'end', 'room', 'replyTo'].map((fieldPath) => ({ fieldPath })) },
            from: [{ collectionId: 'messages' }], where: { fieldFilter: { field: { fieldPath: 'adminEmail' }, op: 'EQUAL', value: enc(email) } }, orderBy: [{ field: { fieldPath: 'timestamp' }, direction: 'DESCENDING' }], limit: 30 } }))
            .filter((x) => x.document).map((x) => toDoc(x.document)),
        existing: async (paths) => new Set((await call(':batchGet', 'POST', { documents: paths.map((p) => root + '/' + p) }))
            .filter((x) => x.found).map((x) => x.found.name.split('/').pop()))
    };
}

// ---------------- auto-reply ----------------
const tierOf = (a) => Number(a.premiumUntil || 0) > Date.now() ? (['Partner', 'Customize'].includes(a.plan) ? a.plan : 'Premium') : 'Free';
const fill = (t, a) => String(t || '').replace(/\{name\}/g, ((a.firstName || a.name || '').trim() || 'there').split(' ')[0]).replace(/\{plan\}/g, tierOf(a));
const ROOT = 'superSettings/autoReply';

async function run(env, look) {
    const db = await connect(env);
    const recent = (await db.query('timestamp', 'GREATER_THAN', Date.now() - look))
        .filter((m) => !m.room && !m.auto && m.adminEmail && (m.sender === 'super' || m.recipient === 'super-admin'))
        .sort((a, b) => a.timestamp - b.timestamp);
    if (!recent.length) return 'nothing new';
    const done = await db.existing(recent.map((m) => ROOT + '/done/' + m.id));
    const todo = recent.filter((m) => !done.has(m.id)).slice(0, MAX);
    if (!todo.length) return 'nothing new';

    const saved = await db.get(ROOT);
    if (!saved) return 'no setup saved yet: press Save changes in the panel';
    const cfg = Object.assign({ threshold: 75, rules: [] }, saved);
    const learned = await db.list(ROOT + '/learned');
    let sent = 0, failed = null;

    for (const m of todo) {
        if (used > 34) break;      // leave the rest for the next tick
        const history = await db.history(m.adminEmail);
        const owner = (await db.get('admins/' + m.adminEmail)) || {};
        try {
            await handle(db, cfg, learned, m, history, owner) && sent++;
            await db.set(ROOT + '/done/' + m.id, { at: Date.now() });
        } catch (e) { failed = e; }      // retried on the next check; others still go out
    }
    if (failed) throw failed;
    return 'checked ' + todo.length + ', sent ' + sent;
}

// ---------------- conversation flow ----------------
// ---- editable wording (the Scripts tab). {name} {rule} {question} {plan} {price} {inclusions} {duration} {date}
const SCRIPTS = {
    intro: ['Chat JIA introduction (shown every time the chat opens)', 'Hi! I’m JIA, your JIA-POS assistant. Ask me about plans, your account or how to use the app. If I can’t help, I’ll pass you to our admin.'],
    left: ['Note shown when JIA leaves', 'JIA left the chat'],
    paid: ['Payment received', 'Thank you! We have received your payment for the {plan} plan.'],
    unpaid: ['Payment not received', 'We did not receive your payment, so the {plan} plan is cancelled.'],
    greet: ['Greeting (hi, hello)', 'Hi {name}! What can I help you with?'], clarify: ['Owner is confused', 'My bad! What do you need help with?'],
    before_leave: ['Asked before JIA leaves', 'Before I leave, is there anything else I can help you with?'], leaving: ['Said when JIA leaves to the admin', 'Okay {name}, our admin will take it from here.'],
    is_yes: ['Plans: unsure answer', 'Just to confirm, is that a yes?'], scheduled: ['Plans: change set for month end', 'Done! Your change to {plan} takes effect on {date}. You keep your current plan until then.'],
    cancel_set: ['Cancel: recorded', 'Your cancellation is recorded and takes effect on {date}. You keep your current plan until then.'], status: ['Remaining time (never mentions refunds)', 'Anything about your remaining time depends on your account status. Our admin will keep you posted.'],
    changed: ['Month-end change applied', 'Your plan is now {plan}.'],
    renew_terms: ['Terms: auto-renewal (added to all plan terms)', 'All plans renew automatically every month. Payment is due upon renewal. If unpaid for 7 days, a ₱30 late fee is added and the plan is suspended.'],
    reminder: ['Renewal reminder (3, 2, 1 days)', 'Reminder: your {plan} plan renews on {date}. Amount due: {price}.'],
    renewed: ['Renewed, payment due', 'Your {plan} plan has renewed. Amount due: {price}. Please pay within 7 days, or a ₱30 late fee is added and your plan is suspended.'],
    suspended: ['Suspended for non-payment', 'Your {plan} plan is suspended because payment was not received within 7 days of renewal. Amount due with the ₱30 late fee: {price}.'],
    can_do: ['Asked what JIA can do', 'I can help with your plan, payments, account details and how to use the app. What do you need?'],
    again: ['Answer unclear, 1st time', 'Sorry, I missed that.'], again2: ['Answer unclear, 2nd time', 'Let me try once more.'],
    term_ask: ['Plans: choose a term (the options are added below it)', 'Which term would you like?'], got_it: ['Owner sent the requested details', 'Thank you! I have passed this to our admin. They will reply here.'],
    probe_rule: ['Probing: confirm a rule', 'Got it. This is about {rule}, right?'],
    probe_learned: ['Probing: confirm a learned answer', 'Do you mean this: “{question}”?'],
    probe_more: ['Probing: unclear message', 'Sorry, I didn’t quite get that. What do you need help with?'],
    probe_retry: ['Probing: owner said NO', 'Hmm, I’m still not following. Can you give me a bit more detail, like what you were trying to do in the app?'],
    size_q: ['Plans: first question', 'Sure! Roughly how many employees and products do you have?'],
    offer: ['Plans: offer with closing', '{plan}: {price}\nIncludes {inclusions}.\n\nLet’s sign you up! Want to see the terms?'],
    offer_other: ['Plans: offering another', 'No problem! How about this one instead?'],
    terms: ['Plans: terms and confirmation', 'Here are the terms:\nPlan: {plan}\nPrice: {price}\nDuration: {duration}\nIncludes: {inclusions}\n\nDo you agree? I will apply it right away.'],
    agree_again: ['Plans: confirmation unclear', 'To apply the {plan} plan, just say yes or okay. Say no to keep your current plan.'],
    applied: ['Plans: applied', 'Done! Your {plan} plan is active until {date}.'],
    cancel_lead: ['Cancel: offer lower plan', 'Before you cancel, here is a lower-cost option.'],
    custom_q: ['Upgrade: ask what to customize', 'The next step is Customize. Tell me what you would like to customize (businesses, branches, employees, products or features).'],
    nochange: ['Declined', 'No problem. Nothing was changed.'],
    more: ['After every answer', 'Anything else you need?'],
    what_else: ['Owner wants more help', 'Sure, what else do you need?'],
    goodbye: ['Closing message (ends the chat)', 'You’re welcome, {name}! Have a great day.']
};
const PLAN_INFO = {
    partnerPrice: ['Partner price', '0.47% per completed sale'],
    partnerInc: ['Partner inclusions', 'up to 2 businesses, 2 branches, 5 employees, 100 products, Bluetooth receipt printing'],
    premiumMonth: ['Premium, 1 month', '₱375'],
    premiumYear: ['Premium, 12 months + 3 free', '₱3,980'],
    pass8: ['Premium 8-Day Pass', '₱98'], premium3: ['Premium, 3 months', '₱998'], premiumStore: ['Premium 12 months + Online Store', '₱6,767'],
    premiumInc: ['Premium inclusions', 'up to 5 businesses (2 branches each), 15 employees, 300 products, Bluetooth receipt printing, files and polls in chat']
};
let USED = [];
const say_ = (cfg, k, v) => USED.push(k) && String((cfg.scripts || {})[k] || SCRIPTS[k][1]).replace(/\{(rule|question|plan|price|inclusions|duration|date)\}/g, (x, n) => (v && v[n] !== undefined ? v[n] : x));
const info = (cfg, k) => String((cfg.plans || {})[k] || PLAN_INFO[k][1]).replace(/✓\s*\n\s*/g, '✓ ');
const PLANS = (cfg) => ({
    Partner: { price: info(cfg, 'partnerPrice'), inc: info(cfg, 'partnerInc') },
    Premium: { price: info(cfg, 'premiumMonth') + ' for 1 month, or ' + info(cfg, 'premiumYear') + ' for 12 months + 3 months free', inc: info(cfg, 'premiumInc') }
});
const RX = {
    yes: /^(yes|yeah|yep|yup|ya|oo|opo|oho|sige|ok|okay|okey|k|sure|agree|agreed|i agree|confirm|confirmed|go|game|proceed|apply|correct|tama|g|lets go|let s go)\b/,
    no: /^(no|nope|nah|not|hindi|hinde|ayaw|wag|huwag|decline|disagree|dont|don t|do not|maybe later|next time|mahal|too expensive|wala|nothing|none|that s all|thats all)\b/,
    cancel: /\b(unsubscribe|cancellation)\b|\b(cancel|stop|end)\b.*\b(plan|subscription|premium|partner)\b|^(cancel|ipa cancel|pa cancel)( po)?$/,
    upgrade: /\b(upgrade|higher plan|mag upgrade)\b/,
    account: /\b(my account|account details|account info|my plan|current plan|my subscription|expire|expiry|expiration|expires|my store|store details|kailan matatapos|plan ko|account ko)\b/,
    plans: /\b(plans?|pricing|subscribe|subscription|avail|premium|partner plan|magkano)\b/
};
const DAY = 86400000;
const addMonths = (ms, n) => { const d = new Date(ms); d.setUTCMonth(d.getUTCMonth() + n); return d.getTime(); };
const phDate = (ms) => new Date(Number(ms)).toLocaleDateString('en-US', { timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric' });
const firstName = (a) => String(a.firstName || a.name || '').trim().split(' ')[0] || 'there';
const vars = (cfg, plan) => ({ plan, price: PLANS(cfg)[plan].price, inclusions: PLANS(cfg)[plan].inc });
// same order as the POS list
const TERMS = [['8-Day Pass', 'pass8', 8, 0, '8 days'], ['Monthly', 'premiumMonth', 0, 1, '1 month'], ['3 Months', 'premium3', 0, 3, '3 months'],
    ['12 Months', 'premiumYear', 0, 15, '15 months (12 + 3 free)'], ['12 Months + Online Store', 'premiumStore', 0, 15, '15 months Premium (12 + 3 free) + 12 months Online Store']];
const termList = (cfg) => say_(cfg, 'term_ask') + '\n' + TERMS.map((t, i) => (i + 1) + ') ' + t[0] + ', ' + info(cfg, t[1])).join('\n');
function pickTerm(t) {
    if (/^[1-5]$/.test(t)) return Number(t);
    return /store|6767|6 767/.test(t) ? 5 : /8 ?day|pass|\b98\b/.test(t) ? 1 : /\b3 ?month|998|quarter/.test(t) ? 3 : /\b12\b|year|annual|3980|3 980/.test(t) ? 4 : /month|375|buwan/.test(t) ? 2 : 0;
}
const termsOf = (cfg, plan, term) => say_(cfg, 'terms', Object.assign(vars(cfg, plan), {
    price: plan === 'Premium' ? info(cfg, TERMS[term - 1][1]) : PLANS(cfg)[plan].price,
    duration: plan === 'Premium' ? TERMS[term - 1][4] : '12 months' }));
const offer = (cfg, plan, lead) => (lead ? lead + '\n\n' : '') + say_(cfg, 'offer', vars(cfg, plan));
const forward = (cfg, reason) => ({ text: cfg.fallbackText || 'I have passed this to our admin. They will reply here.', kind: 'fallback', state: { step: 'human' }, forward: reason });
const say = (text, step, extra) => ({ text, kind: 'answer', state: Object.assign({ step }, extra) });
const done = (cfg, text) => say(text + '\n\n' + say_(cfg, 'more'), 'more');
function startOffer(cfg, plan, lead, queue) { return say(offer(cfg, plan, lead), 'offer', { plan, queue: queue || [] }); }

// a reply that asks for details waits for them instead of offering more help
function answerRule(cfg, r) {
    USED.push('rule_' + r.id);
    return /reply with|send (us|me)|tell (us|me)|please (send|provide|share)|\?\s*$/i.test(r.reply) ? say(r.reply, 'await', { about: r.name }) : done(cfg, r.reply);
}
// "Plan request" sent by the POS
function request(cfg, text) {
    const plan = (text.match(/Plan request: (Partner|Premium|Customize)/i) || [])[1];
    const label = ((text.match(/Term: (.+)/) || [])[1] || '').trim().toLowerCase();
    if (plan === 'Customize') return say(say_(cfg, 'custom_q'), 'custom');
    if (plan === 'Partner') return say(termsOf(cfg, 'Partner', 4), 'agree', { plan, term: 4, request: true });
    if (plan !== 'Premium') return forward(cfg, 'Request from the POS');
    const term = TERMS.findIndex((x) => x[0].toLowerCase() === label) + 1;
    return term ? say(termsOf(cfg, plan, term), 'agree', { plan, term, request: true }) : say(termList(cfg), 'term', { plan, request: true });
}
// hands the chat to the admin without closing it, so the owner still sees the reply
const leave = (cfg) => ({ text: say_(cfg, 'leaving'), kind: 'answer', leave: true, state: { step: 'human' } });
const monthEnd = () => { const d = new Date(Date.now() + 8 * 3600000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - 8 * 3600000; };
const changeDate = (owner) => Math.min(monthEnd(), Number(owner.premiumUntil));
const endDay = (ms) => phDate(ms - 1000);
// for the admin only: unused time after the change
function refundNote(owner, at) {
    const days = Math.ceil((Number(owner.premiumUntil) - at) / DAY);
    return 'Takes effect ' + endDay(at) + '.' + (days > 0 ? ' ' + days + ' days remain after that. Possible refund of the remaining time ONLY if already paid. Check payment and keep the owner posted.' : '');
}
// say plainly when the plan will start, before they agree
function when(owner, plan) {
    const now = tierOf(owner);
    return now === 'Free' ? 'It starts today.' : now === plan ? 'It is added after your current plan ends on ' + phDate(owner.premiumUntil) + '.' : 'It starts when your current term ends, on ' + phDate(owner.premiumUntil) + '.';
}
// ---- monthly billing
const nextEnd = (ms) => { const d = new Date(ms + 8 * 3600000 + 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - 8 * 3600000; };
const monthly = (cfg, plan) => (plan === 'Premium' ? Number(info(cfg, 'premiumMonth').replace(/[^\d.]/g, '')) : 0);
// charge from a start date to the end of that month
function prorated(cfg, plan, from) {
    const end = nextEnd(from), d = new Date(end - 1000 + 8 * 3600000).getUTCDate(), days = Math.min(d, Math.round((end - from) / DAY));
    return Math.round(monthly(cfg, plan) * days / d);
}
const peso = (n) => '₱' + Number(n).toLocaleString('en-US');
const TERM_PRICE = (cfg, term) => Number(info(cfg, TERMS[term - 1][1]).replace(/[^\d.]/g, ''));
const chargeFor = (cfg, plan, term, from) => (plan !== 'Premium' ? 0 : term === 2 ? prorated(cfg, plan, from) : TERM_PRICE(cfg, term));
function unclear(cfg, st, skip) {
    const n = st.tries || 0;
    return n >= 2 ? forward(cfg, 'Still unclear after two tries') : say(say_(cfg, n ? 'probe_retry' : 'probe_more'), 'probe', { tries: n + 1, skip: skip || st.skip });
}
// what a fresh message starts
function begin(cfg, learned, text, owner, st) {
    const t = flat(text), tier = tierOf(owner);
    if (RX.cancel.test(t)) {
        if (tier === 'Free') return done(cfg, 'You are on the Free plan, so there is nothing to cancel.');
        if (tier === 'Premium') return say(offer(cfg, 'Partner', say_(cfg, 'cancel_lead')), 'offer', { plan: 'Partner', queue: [], cancelling: true });
        return forward(cfg, 'Wants to cancel the ' + tier + ' plan');
    }
    if (RX.upgrade.test(t)) {
        if (tier === 'Free') return startOffer(cfg, 'Premium', 'Great choice to upgrade!', ['Partner']);
        if (tier === 'Partner') return startOffer(cfg, 'Premium', 'The next tier up for you is Premium.');
        if (tier === 'Premium') return say('You are already on Premium. ' + say_(cfg, 'custom_q'), 'custom');
        return say('You are on Customize. Tell me what you would like changed.', 'custom');
    }
    if (RX.account.test(t)) return { account: true };
    if (RX.plans.test(t)) return say(say_(cfg, 'size_q'), 'size');
    const ev = evaluate(cfg, learned, text);
    if (ev.decision === 'form') return { text: cfg.ackText || 'We received your request.', kind: 'ack', state: { step: 'idle' } };
    if (/^Contains/.test(ev.reason)) return forward(cfg, ev.reason);
    // probe the best rule before sending it
    if (ev.best && ev.best.r.id !== st.skip && ev.best.score >= Math.min(40, ev.scores.length ? cfg.threshold : 40)) {
        const r = ev.best.r;
        const q = r.probe ? r.probe + ' (YES / NO)' : /^Learned:/.test(r.name) ? say_(cfg, 'probe_learned', { question: r.triggers[0] }) : say_(cfg, 'probe_rule', { rule: r.name });
        return say(q, 'confirm', { rule: r.id, tries: st.tries || 0 });
    }
    return unclear(cfg, st);
}

// the next reply, given where the conversation is
function next(cfg, learned, text, owner, st) {
    const t = flat(text), yes = RX.yes.test(t), no = RX.no.test(t), fresh = () => begin(cfg, learned, text, owner, {});
    const agree = yes && !no && t.split(' ').length <= 7;
    const newTopic = RX.cancel.test(t) || RX.upgrade.test(t) || RX.account.test(t);
    const reask = (q) => (st.asked || 0) >= 2 ? forward(cfg, 'Could not understand the answer') : { text: say_(cfg, st.asked ? 'again2' : 'again') + ' ' + q, kind: 'answer', state: Object.assign({}, st, { asked: (st.asked || 0) + 1 }) };
    if (/^(hi|hello|hey|yo|good (morning|afternoon|evening|day)|kumusta|kamusta|magandang \w+)( po| jia| there| admin)*$/.test(t)) return say(say_(cfg, 'greet'), 'idle');
    if (st.step === 'confirm' && /^(what|huh|ha|ano|anong)\b/.test(t) && t.split(' ').length <= 4) return say(say_(cfg, 'clarify'), 'probe');
    if (/^(what|ano)\b.*\b(you|mo)\b.*\b(do|fo|help|offer)\b|^help( me)?( po)?$/.test(t)) return say(say_(cfg, 'can_do'), 'idle');
    switch (st.step) {
        case 'leaving':
            if (no && t.split(' ').length > 3) return begin(cfg, learned, text.replace(/^\W*(no|nope|hindi)\W*/i, ''), owner, {});
            if (no || /^(thanks|thank you|salamat|ok|okay|sige)( po)?$/.test(t)) return leave(cfg);
            if (yes && t.split(' ').length < 3) return say(say_(cfg, 'what_else'), 'leaving');
            return fresh();
        case 'more':
            if (no || /^(thanks|thank you|salamat)\b/.test(t)) return Object.assign(say(say_(cfg, 'goodbye'), 'idle'), { end: true });
            if (yes && t.split(' ').length < 3) return say(say_(cfg, 'what_else'), 'idle');
            return fresh();
        case 'probe':
            return begin(cfg, learned, text, owner, st);
        case 'confirm': {
            if (yes) {
                const r = allRules(cfg, learned).find((x) => x.id === st.rule);
                return r ? answerRule(cfg, r) : forward(cfg, 'The rule was removed');
            }
            if (no && t.split(' ').length > 3) return begin(cfg, learned, text.replace(/^\W*(no|nope|hindi)\W*/i, ''), owner, { tries: st.tries || 0, skip: st.skip });
            if (no) return unclear(cfg, st, st.rule);
            // naming the same topic again counts as yes
            const again = evaluate(cfg, learned, text).best;
            const same = again && again.r.id === st.rule && again.score >= 40 && allRules(cfg, learned).find((x) => x.id === st.rule);
            return same ? answerRule(cfg, same) : begin(cfg, learned, text, owner, { tries: st.tries || 0, skip: st.skip });
        }
        case 'await':
            if (newTopic) return fresh();
            if (no) return done(cfg, say_(cfg, 'nochange'));
            return { text: say_(cfg, 'got_it'), kind: 'answer', state: { step: 'human' }, forward: 'Owner sent details for ' + st.about + ': ' + text.slice(0, 150) };
        case 'size': {
            const nums = (t.match(/\d+/g) || []).map(Number), emp = nums[0] || 0, prod = nums[1] || 0;
            if (emp > 15 || prod > 300) return say('That is bigger than Premium covers, so Customize fits you best. Tell me what you need (businesses, branches, employees, products or features).', 'custom');
            if (newTopic) return fresh();
            const small = nums.length && emp <= 5 && prod <= 100;
            const plan = small ? 'Partner' : 'Premium';
            return startOffer(cfg, plan, 'Based on that, I recommend ' + plan + '.', [small ? 'Premium' : 'Partner']);
        }
        case 'offer': {
            if (newTopic && !no) return fresh();
            const named = /premium/.test(t) ? 'Premium' : /partner/.test(t) ? 'Partner' : '';
            if (no && !named) {
                if (st.cancelling) return forward(cfg, 'Declined the lower plan and wants to cancel');
                const other = (st.queue || []).find((p) => p !== tierOf(owner));
                return other ? startOffer(cfg, other, say_(cfg, 'offer_other'), st.queue.filter((p) => p !== other)) : done(cfg, 'No problem at all. You can ask about plans any time.');
            }
            if (named && named !== st.plan) return startOffer(cfg, named, '', []);
            if (yes || named) {
                return st.plan === 'Premium' ? say(termList(cfg), 'term', { plan: st.plan })
                    : say(termsOf(cfg, st.plan, 4), 'agree', { plan: st.plan, term: 4, cancelling: st.cancelling });
            }
            return reask('Shall I show you the ' + st.plan + ' terms?');
        }
        case 'term': {
            const term = pickTerm(t);
            if (term) return say(termsOf(cfg, st.plan, term), 'agree', { plan: st.plan, term, request: st.request });
            if (no) return done(cfg, say_(cfg, 'nochange'));
            return reask(termList(cfg));
        }
        case 'agree': {
            if (no) return st.cancelling ? forward(cfg, 'Declined the lower plan and wants to cancel') : done(cfg, say_(cfg, 'nochange'));
            if (!agree) return newTopic ? fresh() : reask(say_(cfg, 'agree_again', { plan: st.plan }));
            if (!st.sure && /^(sure|ok|okay|okey|k|sige|go|game|g|yup|ya)\b/.test(t) && !/\b(yes|agree|confirm|apply)\b/.test(t)) return { text: say_(cfg, 'is_yes'), kind: 'answer', state: Object.assign({}, st, { sure: true }) };
            const now = tierOf(owner), renew = now === st.plan;
                        if (now === 'Customize') return forward(cfg, 'Customize owner wants to change to ' + st.plan);
            const x = TERMS[(st.term || 4) - 1], label = st.plan === 'Premium' ? x[0] : '12 months';
            if (cfg.autoApply === false) return forward(cfg, 'Agreed to ' + st.plan + ' (' + label + '). Waiting for you to apply it');
            const from = renew ? Math.max(Date.now(), Number(owner.premiumUntil)) : Date.now();
            const length = (start) => (st.plan !== 'Premium' || st.term === 2 ? nextEnd(start) : x[2] ? start + x[2] * DAY : addMonths(start, x[3]));
            const pay = cfg.payText ? '\n\n' + cfg.payText : '';
            let r;
            if (now !== 'Free' && !renew) {
                const at = Number(owner.premiumUntil);
                r = done(cfg, say_(cfg, 'scheduled', { plan: st.plan, date: endDay(at) }) + ' ' + say_(cfg, 'status') + pay);
                r.schedule = { plan: st.plan, effective: at, until: length(at) };
                const amount = chargeFor(cfg, st.plan, st.term, at), bill = st.bill || {};
                const old = bill.next, diff = old && bill.paidNext ? amount - old.amount : 0;
                r.schedule.amount = amount;
                r.text = r.text.replace(say_(cfg, 'more'), (amount ? 'Amount for this change: ' + peso(amount) + (st.term === 2 ? ' (prorated to the end of the month, then ' + peso(monthly(cfg, st.plan)) + ' monthly)' : '') + '.' : '') + (diff > 0 ? ' Please pay the difference of ' + peso(diff) + '.' : '') + '\n\n' + say_(cfg, 'more'));
                if (diff < 0) r.note = 'Replaced a paid follow-on plan with a lower one. Credit owner ' + peso(-diff) + '.';
                if (diff > 0) r.note = 'Follow-on upgraded. Collect the difference ' + peso(diff) + '.';
            } else {
                r = done(cfg, say_(cfg, 'applied', { plan: st.plan, date: phDate(length(from)) }) + pay);
                r.apply = { plan: st.plan, premiumUntil: length(from), premiumSource: 'auto-reply', premiumNoticeFor: 0 };
            }
            if (st.plan === 'Premium' && st.term === 5) r.note = (r.note ? r.note + ' ' : '') + 'Set up their Online Store.';
            return r;
        }
        case 'custom':
            if (newTopic || RX.plans.test(t)) return fresh();
            if (no) return done(cfg, say_(cfg, 'nochange'));
            return forward(cfg, 'Customize request: ' + text.slice(0, 200));
        default:
            return begin(cfg, learned, text, owner, st);
    }
}

// only the sender's own records
async function accountText(db, email, owner) {
    const tier = tierOf(owner);
    const lines = ['Here are your account details:', 'Name: ' + ([owner.firstName, owner.lastName].filter(Boolean).join(' ') || '-'), 'Email: ' + email,
        'Current plan: ' + tier, 'Plan ends: ' + (tier === 'Free' ? 'no end date' : phDate(owner.premiumUntil))];
    const biz = (await db.where('businesses', 'adminEmail', email)).map((b) => b.name || b.businessName).filter(Boolean);
    if (biz.length) lines.push('Businesses: ' + biz.join(', '));
    const s = owner.storeKey ? await db.get('stores/' + owner.storeKey) : null;
    if (s && s.ownerEmail === email) {
        lines.push('Online store: ' + (s.storeName || s.name || owner.storeKey) + ' (' + (s.status || (s.enabled ? 'Active' : 'Off')) + ')');
        if (s.url) lines.push('Store link: ' + s.url);
    } else lines.push('Online store: none');
    return lines.join('\n');
}

const line = (x) => ({ from: x.sender !== 'super' ? 'owner' : x.auto ? 'auto' : 'admin', text: String(x.text || '[attachment]').slice(0, 1500), ts: x.timestamp || Date.now() });
const realQuestion = (t) => { const f = flat(t); return toks(t).length > 0 && !(f.split(' ').length < 4 && (RX.yes.test(f) || RX.no.test(f) || /^(thanks|thank you|salamat|hi|hello)\b/.test(f))); };
async function openCase(db, st) {
    const c = st.caseId && Date.now() - (st.caseAt || 0) < DAY ? await db.get(ROOT + '/cases/' + st.caseId) : null;
    return c;
}
async function handle(db, cfg, learned, m, history, owner) {
    const stPath = ROOT + '/convo/' + m.adminEmail;
    const prev = (await db.get(stPath)) || {};
    const c = await openCase(db, prev);
    if (c && !c.messages.some((x) => x.ts === m.timestamp)) c.messages = c.messages.concat(line(m)).slice(-60);
    // your manual reply: add it to the record and learn from it
    if (m.sender === 'super') {
        let e = null;
        if (c) {
            c.status = 'answered';
            const answer = c.messages.filter((x) => x.from === 'admin').map((x) => x.text).join('\n');
            const old = c.learnedId && learned.find((l) => l.id === c.learnedId);
            if (old) e = Object.assign({}, old, { reply: answer, approved: false, updatedAt: m.timestamp });
            else if (c.questions.length) {
                e = learnEntry(cfg, learned, { id: c.id, text: c.questions[0] }, Object.assign({}, m, { text: answer }), owner.firstName);
                if (e) e.triggers = [...new Set(e.triggers.concat(c.questions))].slice(-20);
            }
            if (e) c.learnedId = e.id;
            await db.set(ROOT + '/cases/' + c.id, c);
        } else {
            const q = questionFor(history, m);
            e = q && learnEntry(cfg, learned, q, m, owner.firstName);
        }
        if (e) {
            await db.set(ROOT + '/learned/' + e.id, e);
            const i = learned.findIndex((l) => l.id === e.id);
            if (i < 0) learned.push(e); else learned[i] = e;
        }
        await db.set(stPath, { step: 'human', at: m.timestamp, caseId: c ? c.id : '', caseAt: c ? prev.caseAt : 0 });
        return false;
    }
    if (c) await db.set(ROOT + '/cases/' + c.id, c);
    if (!cfg.enabled) return false;
    const chat = history.filter((x) => !x.room);
    if (chat.some((x) => x.replyTo && x.replyTo.id === m.id)) return false;                    // already answered
    const endedAt = Math.max(0, ...chat.filter((x) => x.end).map((x) => x.timestamp));
    if (chat.some((x) => x.sender === 'super' && !x.auto && x.timestamp > endedAt && Date.now() - x.timestamp < 30 * 60000)) return false;   // you are chatting

    const text = String(m.text || '').trim();
    USED = [];
    let st = prev;
    if (!st.step || (st.step !== 'human' && Date.now() - (st.at || 0) > DAY)) st = { step: 'idle' };
    if (st.step === 'human') {
        if (endedAt <= st.at) return false;      // the admin has this chat until they end it
        st = { step: 'idle' };
    }
    USED = [];
    let out = !text ? forward(cfg, 'Attachment or poll, no text to read')
        : /^PLAN CANCELLATION REQUEST/i.test(text) ? begin(cfg, learned, 'cancel my plan', owner, {})
        : REQ_FORM.test(text) ? request(cfg, text)
        : next(cfg, learned, text, owner, st);
    if (out.state && out.state.step === 'agree') out.state.bill = await db.get(ROOT + '/billing/' + m.adminEmail);
    if (out.state && out.state.step === 'agree' && !out.state.sure && !out.state.asked) out.text = (out.state.bill && out.state.bill.next ? 'You already have a follow-on plan: ' + (out.state.bill.next.plan || 'cancellation') + ' from ' + phDate(out.state.bill.next.at) + '. Agreeing will replace it.\n\n' : '') + when(owner, out.state.plan) + (out.state.plan === 'Premium' && out.state.term && !['Free', 'Premium'].includes(tierOf(owner)) ? ' Amount for this change: ' + peso(chargeFor(cfg, 'Premium', out.state.term, Number(owner.premiumUntil))) + (out.state.term === 2 ? ' (prorated to the end of that month, then ' + peso(monthly(cfg, 'Premium')) + ' monthly).' : '.') : '') + '\n\n' + say_(cfg, 'renew_terms') + '\n\n' + out.text.replace(/\n?It starts today and replaces[^\n]*/i, '');
    if (out.account) out = done(cfg, await accountText(db, m.adminEmail, owner));

    // something is already waiting for the admin: never close that chat
    if (st.pending) {
        if (out.end) out = leave(cfg);
        else if (!out.leave) out.state.pending = true;
    }
    // always ask before leaving
    if (out.forward) {
        out.text += '\n\n' + say_(cfg, 'before_leave');
        out.state = { step: 'leaving', pending: true };
    }
    const notice = (n) => db.set(ROOT + '/notices/' + m.id, Object.assign(n, { id: m.id, email: m.adminEmail, ts: Date.now(), due: Date.now() + DAY, prevPlan: owner.plan || '', prevUntil: Number(owner.premiumUntil || 0) }));
    const change = (c) => db.set(ROOT + '/changes/' + m.adminEmail, Object.assign(c, { email: m.adminEmail, status: 'scheduled', prevUntil: Number(owner.premiumUntil || 0) }));
    if (/wants to cancel/i.test(out.forward || '') && tierOf(owner) !== 'Free') {
        const at = changeDate(owner);
        out.text = say_(cfg, 'cancel_set', { date: endDay(at) }) + ' ' + say_(cfg, 'status') + '\n\n' + say_(cfg, 'before_leave');
        await change({ plan: '', effective: at, until: at });
        await notice({ type: 'cancel', plan: tierOf(owner), status: 'info', note: refundNote(owner, at) });
    }
    const move = out.apply || out.schedule;
    if (move) {
        // only Premium is paid up front, so only Premium waits for payment
        if (out.schedule) await change(out.schedule);
        await notice({ type: 'applied', scheduled: !!out.schedule, plan: move.plan, until: out.apply ? move.premiumUntil : move.until, status: move.plan === 'Premium' && !out.schedule ? 'pending' : 'info', note: out.note || '' });
    }
    if (move && move.plan) {
        const bill = st.bill || {}, at = out.schedule ? move.effective : 0;
        const rec = out.schedule ? Object.assign({ email: m.adminEmail, plan: tierOf(owner), until: Number(owner.premiumUntil) }, bill, { next: { plan: move.plan, at, amount: move.amount || 0 }, status: 'active' })
            : { email: m.adminEmail, plan: move.plan, until: move.premiumUntil, status: 'active', alerted: [] };
        await db.set(ROOT + '/billing/' + m.adminEmail, rec);
        await db.patch('admins/' + m.adminEmail, { jiaNote: out.schedule ? 'Follow-on plan: ' + move.plan + ' from ' + phDate(at) + (move.amount ? ', ' + peso(move.amount) : '') + '. Renews automatically every month.' : 'Renews automatically every month.' });
    }
    if (out.apply) await db.patch('admins/' + m.adminEmail, out.apply);
    const id = 'auto_' + m.id;
    const words = fill(out.text, owner).replace(/\s*\(\s*YES\s*\/\s*NO\s*\)/gi, '');
    const last = chat.filter((x) => x.auto && x.sender === 'super').sort((a, b) => a.timestamp - b.timestamp).pop();
    const repeat = !out.apply && !out.forward && last && last.text === words && Date.now() - last.timestamp < 10 * 60000;
    let pic = null;
    for (const k of repeat ? [] : [...new Set(USED)].slice(0, 3)) { pic = await db.get(ROOT + '/images/' + k); if (pic) break; }
    const sent = !repeat && await db.create('messages', id, {
        ...(pic ? { att: { url: pic.url, type: 'image', name: 'jia.jpg' } } : {}),
        adminEmail: m.adminEmail, sender: 'super', senderName: 'JIA', timestamp: Date.now(), text: words, ...(out.end || out.leave ? { leftNote: say_(cfg, 'left'), end: !!out.end } : {}),
        auto: true, autoKind: out.kind, server: true,
        replyTo: { id: m.id, name: m.senderName || m.adminEmail, text: text.slice(0, 90) }
    });
    // what the owner has asked about in this topic
    const fresh = st.step === 'idle' || st.step === 'more';
    const topic = (fresh ? [] : st.topic || []).concat(realQuestion(text) ? [text] : []).slice(-6);
    const since = fresh || !st.since ? m.timestamp : st.since;
    let caseId = prev.caseId || '', caseAt = prev.caseAt || 0;
    if (out.forward) {
        const reply = line({ sender: 'super', auto: true, text: words, timestamp: Date.now() });
        const rec = c || { id: m.id, email: m.adminEmail, ts: Date.now(), questions: [], messages: chat.filter((x) => x.timestamp >= since && x.id !== m.id && x.id !== id).sort((a, b) => a.timestamp - b.timestamp).map(line).concat(line(m)) };
        rec.questions = [...new Set(rec.questions.concat(topic))].slice(-8);
        rec.messages = rec.messages.concat(reply).slice(-60);
        rec.reason = out.forward; rec.status = 'waiting';
        caseId = rec.id; caseAt = Date.now();
        await db.set(ROOT + '/cases/' + rec.id, rec);
    }
    await db.set(stPath, Object.assign({ at: Date.now(), topic, since, caseId, caseAt }, out.state));
    const action = out.apply ? 'applied' : out.forward ? 'route' : 'auto';
    await db.set(ROOT + '/log/' + m.id + '_' + action, {
        ts: Date.now(), action, email: m.adminEmail, text: text || '[attachment]',
        reason: out.forward || (out.apply ? 'Applied ' + out.apply.plan : ''), rule: out.apply ? out.apply.plan : '', score: 0
    });
    return !!sent;
}

async function check(env) {
    const out = ['Auto-reply self-check (version 12)'];
    const say = (t) => out.join('\n') + '\n' + t;
    if (!env.SERVICE_ACCOUNT) return say('PROBLEM: the SERVICE_ACCOUNT secret is missing. Add it in Settings > Variables and Secrets, then Deploy.');
    let sa;
    try { sa = JSON.parse(env.SERVICE_ACCOUNT); } catch (e) { return say('PROBLEM: SERVICE_ACCOUNT is not complete JSON. Copy the whole .json file, from the first { to the last }.'); }
    if (!sa.private_key || !sa.client_email || !sa.project_id) return say('PROBLEM: this JSON is not a service account key. Use Firebase > Project settings > Service accounts > Generate new private key.');
    out.push('OK: key found for project ' + sa.project_id);
    try {
        const db = await connect(env);
        out.push('OK: signed in to Google');
        const cfg = await db.get(ROOT);
        if (!cfg) return say('PROBLEM: no auto-reply setup saved. Press Save changes in the panel.');
        out.push('OK: setup found. Auto-reply is ' + (cfg.enabled ? 'ON' : 'OFF') + ', rules: ' + (cfg.rules || []).length);
        await db.query('timestamp', 'GREATER_THAN', Date.now() - WINDOW);
        const health = await db.get(ROOT + '/state/health');
        if (!health) return say('OK: messages can be read. The timer has not reported yet: wait 2 minutes and reload.');
        const ago = Math.round((Date.now() - health.at) / 1000);
        if (ago > 180) return say('PROBLEM: the timer last finished ' + ago + ' seconds ago. Check Settings > Trigger events, and Observability for "Exceeded CPU".');
        try { await db.history('index-check'); } catch (e) { return say('PROBLEM: create the index. Open the link in this message, tap Create, wait a few minutes:\n' + String(e.message).slice(0, 900)); }
        return say(health.problem ? 'PROBLEM in the last run, ' + health.problem : 'OK: timer ran ' + ago + ' seconds ago with no errors. The Worker is ready.');
    } catch (e) { return say(/Firestore 429/.test(e.message) ? 'PROBLEM: the free daily Firebase limit is used up. It resets at 4:00 PM Philippine time.' : 'PROBLEM: ' + String(e.message).slice(0, 900)); }
}

async function expire(env) {
    const db = await connect(env);
    for (const c of (await db.scheduled()).filter((x) => x.effective <= Date.now()).slice(0, 2)) {
        const o = await db.get('admins/' + c.email), cf = (await db.get(ROOT)) || {};
        // skip if the plan was changed by someone else in the meantime
        const same = o && Number(o.premiumUntil || 0) === c.prevUntil;
        if (same) {
            await db.patch('admins/' + c.email, { plan: c.plan, premiumUntil: c.until, premiumSource: 'auto-reply', premiumNoticeFor: 0 });
            await db.create('messages', 'changed_' + c.email + '_' + c.effective, { adminEmail: c.email, sender: 'super', senderName: 'JIA', auto: true, autoKind: 'notice', server: true, timestamp: Date.now(), text: say_(cf, 'changed', { plan: c.plan || 'Free' }) });
        }
        await db.set(ROOT + '/changes/' + c.email, Object.assign(c, { status: same ? 'done' : 'skipped' }));
        if (same) {
            const b = (await db.get(ROOT + '/billing/' + c.email)) || {};
            await db.set(ROOT + '/billing/' + c.email, { email: c.email, plan: c.plan, until: c.until, alerted: [], status: c.plan ? 'active' : 'ended', due: c.plan && c.amount && !b.paidNext ? { amount: c.amount, since: Date.now() } : null });
            await db.patch('admins/' + c.email, { jiaNote: c.plan ? 'Renews automatically every month.' : '' });
        }
    }
    const late = (await db.pending()).filter((n) => n.due < Date.now()).slice(0, 2);
    if (!late.length) return;
    const cfg = (await db.get(ROOT)) || {};
    for (const n of late) {
        const owner = await db.get('admins/' + n.email);
        const tell = () => db.create('messages', 'unpaid_' + n.id, { adminEmail: n.email, sender: 'super', senderName: 'JIA', auto: true, autoKind: 'notice', server: true, timestamp: Date.now(), text: say_(cfg, 'unpaid', { plan: n.plan }) });
        if (n.scheduled) {
            const c = await db.get(ROOT + '/changes/' + n.email);
            if (c && c.status === 'scheduled') { await db.set(ROOT + '/changes/' + n.email, Object.assign(c, { status: 'cancelled' })); await tell(); }
        }
        // only undo the plan JIA applied, never a later change
        if (owner && Number(owner.premiumUntil) === n.until) {
            await db.patch('admins/' + n.email, { plan: n.prevPlan, premiumUntil: n.prevUntil });
            await db.create('messages', 'unpaid_' + n.id, { adminEmail: n.email, sender: 'super', senderName: 'JIA', auto: true, autoKind: 'notice', server: true, timestamp: Date.now(), text: say_(cfg, 'unpaid', { plan: n.plan }) });
        }
        await db.set(ROOT + '/notices/' + n.id, Object.assign(n, { status: 'unpaid' }));
    }
}

async function billing(env) {
    const db = await connect(env), cfg = (await db.get(ROOT)) || {};
    let acted = 0;
    for (const b of await db.list(ROOT + '/billing')) {
        if (acted >= 5 || b.status !== 'active') continue;
        const left = Math.ceil((b.until - Date.now()) / DAY), path = ROOT + '/billing/' + b.email;
        const tell = (id, key, amount) => db.create('messages', id + '_' + b.email + '_' + b.until, { adminEmail: b.email, sender: 'super', senderName: 'JIA', auto: true, autoKind: 'notice', server: true, timestamp: Date.now(), text: say_(cfg, key, { plan: b.plan, price: peso(amount), date: phDate(b.until) }) });
        const price = prorated(cfg, b.plan, b.until);
        if (b.due && Date.now() - b.due.since > 7 * DAY) {
            const amount = b.due.amount + 30;
            await db.patch('admins/' + b.email, { premiumUntil: Date.now(), jiaNote: 'Plan suspended: payment of ' + peso(amount) + ' was not received.' });
            await tell('suspend', 'suspended', amount);
            await db.set(path, Object.assign(b, { status: 'suspended', due: { amount, since: b.due.since } }));
        } else if (b.until <= Date.now() && !b.next && ['Premium', 'Partner'].includes(b.plan)) {
            const owner = await db.get('admins/' + b.email);
            if (!owner) continue;
            if (Number(owner.premiumUntil) > b.until + DAY) { await db.set(path, Object.assign(b, { until: Number(owner.premiumUntil), alerted: [] })); continue; }
            const until = nextEnd(b.until), owed = b.paidNext ? 0 : price;
            await db.patch('admins/' + b.email, { plan: b.plan, premiumUntil: until, premiumNoticeFor: 0 });
            if (owed) await tell('renew', 'renewed', owed);
            await db.set(path, Object.assign(b, { until, paidNext: false, alerted: [], due: b.due || (owed ? { amount: owed, since: Date.now() } : null) }));
        } else if (left >= 1 && left <= 3 && !b.paidNext && !b.next && price && !(b.alerted || []).includes(left)) {
            await tell('remind' + left, 'reminder', price);
            await db.set(path, Object.assign(b, { alerted: (b.alerted || []).concat(left) }));
        } else continue;
        acted++;
    }
}

export default {
    async scheduled(event, env, ctx) {
        if (Date.now() < pausedUntil) return;
        used = 2;    // sign-in
        const start = Date.now();
        let problem = '';
        const safely = async (name, job) => { try { return await job(); } catch (e) { problem = name + ': ' + String(e && e.message || e).slice(0, 900); console.log(problem); if (/Firestore 429/.test(problem)) pausedUntil = Date.now() + 10 * 60000; } };
        for (let i = 0; i < CHECKS && used < 46 && Date.now() >= pausedUntil; i++) {
            const wait = start + i * EVERY - Date.now();
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            // the first check looks back 10 minutes for anything missed, the others only 90 seconds
            const result = await safely('replying', () => run(env, i ? 90000 : WINDOW));
            if (result && result !== 'nothing new') console.log(result);
        }
        // extras run after replies, so they can never hold a reply back
        if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() % 10 === 0) await safely('month-end and payment checks', () => expire(env));
        if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() === 0) await safely('billing', () => billing(env));
        await safely('status', async () => (await connect(env)).set(ROOT + '/state/health', { at: Date.now(), problem }));
    },
    // open the Worker's link to see what is wrong (never shows the key or any messages)
    async fetch(req, env) { return new Response(await check(env)); }
};
