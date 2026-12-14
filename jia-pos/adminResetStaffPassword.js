// Firebase Cloud Function (v2). Add to your functions/index.js, then: firebase deploy --only functions
// Needs firebase-functions v4+ and firebase-admin.
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp();

exports.adminResetStaffPassword = onCall(async (req) => {
  const caller = String((req.auth && req.auth.token && req.auth.token.email) || '').toLowerCase();
  if (!caller) throw new HttpsError('unauthenticated', 'Please sign in first.');
  const {email, newPassword} = req.data || {};
  if (typeof email !== 'string' || typeof newPassword !== 'string' || newPassword.length < 6)
    throw new HttpsError('invalid-argument', 'Use a password with 6 or more characters.');
  const db = admin.firestore();
  const owner = await db.collection('admins').doc(caller).get();
  if (!owner.exists || owner.data().approved !== true)
    throw new HttpsError('permission-denied', 'Only the owner can reset passwords.');
  const target = email.trim().toLowerCase();
  if (target === caller) throw new HttpsError('invalid-argument', 'Change your own password in Settings.');
  const staff = await db.collection('staff').doc(target).get();
  if (!staff.exists || String(staff.data().adminEmail || '').toLowerCase() !== caller)
    throw new HttpsError('permission-denied', 'That employee is not on your team.');
  const user = await admin.auth().getUserByEmail(target);
  await admin.auth().updateUser(user.uid, {password: newPassword});
  await admin.auth().revokeRefreshTokens(user.uid);
  return {ok: true};
});
