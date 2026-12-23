const test = require('node:test');
const assert = require('node:assert/strict');
const { parseEnvContent } = require('../scripts/update-schedule');

test('parseEnvContent handles comments, quotes, export prefix, and inline comments', () => {
  const sample = [
    '# Comment line',
    'SUPABASE_URL=https://example.supabase.co',
    'SUPABASE_SERVICE_ROLE_KEY="secret-key-with-#hash"',
    "export ADMIN_PASSCODE='my-pass'",
    'CRON_SECRET=abc123   # inline comment',
    'EMPTY_VAL=',
  ].join('\r\n');

  const parsed = parseEnvContent(sample);
  assert.deepEqual(parsed, {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'secret-key-with-#hash',
    ADMIN_PASSCODE: 'my-pass',
    CRON_SECRET: 'abc123',
    EMPTY_VAL: '',
  });
});
