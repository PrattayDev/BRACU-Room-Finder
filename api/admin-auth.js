/**
 * POST /api/admin-auth
 * Body: { passcode }
 * Verifies the admin passcode on the server against process.env.ADMIN_PASSCODE.
 */

const { verifyAdminPasscode } = require('../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const { passcode } = req.body || {};
  const check = verifyAdminPasscode(passcode);

  if (!check.configured) {
    return res.status(503).json({
      ok: false,
      error: 'Admin passcode is not configured on the server',
    });
  }

  if (!check.valid) {
    return res.status(401).json({ ok: false, error: 'Incorrect passcode' });
  }

  return res.status(200).json({ ok: true });
};
