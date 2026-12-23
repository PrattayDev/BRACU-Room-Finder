const crypto = require('crypto');

function verifyAdminPasscode(provided) {
  const configured = process.env.ADMIN_PASSCODE;
  if (!configured) {
    return { configured: false, valid: false };
  }
  if (typeof provided !== 'string' || !provided) {
    return { configured: true, valid: false };
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(configured);
  if (a.length !== b.length) {
    return { configured: true, valid: false };
  }
  return { configured: true, valid: crypto.timingSafeEqual(a, b) };
}

module.exports = { verifyAdminPasscode };
