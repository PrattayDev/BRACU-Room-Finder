#!/usr/bin/env node
/**
 * One-command schedule updater designed to be invoked directly or from a
 * double-clicked Windows .bat file (`node scripts/update-schedule.js`).
 *
 * What it does:
 *   1. Reads environment variables from `.env` in the repo root (without
 *      overwriting variables already set in the shell).
 *   2. Verifies SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are present.
 *   3. Ensures Puppeteer dependencies are installed in `local-sync/`.
 *   4. Runs `local-sync/sync-with-browser.js` with live output.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const LOCAL_SYNC_DIR = path.join(ROOT_DIR, 'local-sync');
const LOCAL_SYNC_SCRIPT = path.join(LOCAL_SYNC_DIR, 'sync-with-browser.js');

/**
 * Minimal zero-dependency .env parser supporting comments (#), optional
 * `export ` prefix, inline comments on unquoted values, and single/double quotes.
 */
function parseEnvContent(content) {
  const parsed = {};
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = cleaned.slice(0, eqIdx).trim();
    let val = cleaned.slice(eqIdx + 1).trim();

    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    } else {
      // Strip trailing inline comment preceded by whitespace (e.g. `KEY=val # comment`)
      val = val.replace(/\s+#.*$/, '').trim();
    }

    if (key) parsed[key] = val;
  }
  return parsed;
}

function loadDotEnv(envPath = ENV_PATH, targetEnv = process.env) {
  if (!fs.existsSync(envPath)) return { loaded: false, keys: [] };
  const content = fs.readFileSync(envPath, 'utf8');
  const parsed = parseEnvContent(content);
  const loadedKeys = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (targetEnv[k] === undefined || targetEnv[k] === '') {
      targetEnv[k] = v;
      loadedKeys.push(k);
    }
  }
  return { loaded: true, keys: loadedKeys };
}

function main() {
  const { loaded } = loadDotEnv();
  if (loaded) {
    console.log(`[update-schedule] Loaded environment variables from ${ENV_PATH}`);
  } else {
    console.log(`[update-schedule] No .env file found at ${ENV_PATH}; using shell environment.`);
  }

  const missing = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].filter(
    k => !process.env[k] || !process.env[k].trim()
  );
  if (missing.length > 0) {
    console.error(`\n[update-schedule] Missing required environment variable(s): ${missing.join(', ')}`);
    console.error('Copy .env.example to .env in the project root and fill in your Supabase URL and service role key.');
    process.exit(1);
  }

  const localSyncNodeModules = path.join(LOCAL_SYNC_DIR, 'node_modules');
  if (!fs.existsSync(localSyncNodeModules)) {
    console.log('[update-schedule] Installing Puppeteer dependencies in local-sync/ (first run only)...');
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const install = spawnSync(npmCmd, ['install', '--no-package-lock'], {
      cwd: LOCAL_SYNC_DIR,
      stdio: 'inherit',
      env: process.env,
    });
    if (install.status !== 0) {
      console.error('[update-schedule] Failed to install local-sync dependencies.');
      process.exit(install.status || 1);
    }
  }

  console.log('[update-schedule] Running browser-based schedule sync...\n');
  const run = spawnSync(process.execPath, [LOCAL_SYNC_SCRIPT], {
    cwd: LOCAL_SYNC_DIR,
    stdio: 'inherit',
    env: process.env,
  });

  if (run.error) {
    console.error('[update-schedule] Failed to launch sync script:', run.error.message);
    process.exit(1);
  }
  process.exit(run.status || 0);
}

if (require.main === module) {
  main();
}

module.exports = { parseEnvContent, loadDotEnv };
