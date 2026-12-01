'use strict';

// Version check and self-update. The check reads one public file (the
// package.json on GitHub's main branch) and sends nothing else; set
// WMAD_NO_UPDATE_CHECK=1 to turn it off. Updating is a `git pull --ff-only`
// in the install folder, so it only works for git clones (which is how the
// skill is installed).

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const LATEST_URL = 'https://raw.githubusercontent.com/Charonyuu/whatsmyagentdoing/main/package.json';
const CHECK_EVERY = 30 * 60 * 1000;

function localVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; }
}

function newer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

const state = { latest: null, checkedAt: 0, checking: null, behind: 0, subject: '' };

// The cute-office fork has no releases: it checks the GitHub branch it was
// cloned from instead (git fetch, then count commits we don't have yet).
const FORK_BRANCH = 'cute-office';
function git(args, timeout = 20000, dir = ROOT) {
  return new Promise((resolve) => {
    execFile('git', ['-C', dir, ...args], { timeout }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}
// Personal character art can live in its own (private) git clone at
// assets/chars. When it does, updates check and pull it too.
const CHARS = path.join(ROOT, 'assets', 'chars');
const hasChars = () => fs.existsSync(path.join(CHARS, '.git'));
async function charsBehind() {
  if (!hasChars() || (await git(['fetch', '--quiet'], 30000, CHARS)) == null) return 0;
  const n = Number(await git(['rev-list', '--count', 'HEAD..@{u}'], 20000, CHARS));
  return Number.isFinite(n) ? n : 0;
}
let forkMode = null;
async function isFork() {
  if (forkMode == null) forkMode = canUpdate() && (await git(['rev-parse', '--abbrev-ref', 'HEAD'])) === FORK_BRANCH && !!(await git(['rev-parse', '--abbrev-ref', '@{u}']));
  return forkMode;
}
async function fetchForkLatest() {
  if ((await git(['fetch', '--quiet'], 30000)) == null) return null;
  const n = Number(await git(['rev-list', '--count', 'HEAD..@{u}']));
  const code = Number.isFinite(n) ? n : 0, art = await charsBehind();
  state.behind = code + art;
  state.subject = code ? (await git(['log', '-1', '--format=%s', '@{u}'])) || '' : art ? '캐릭터 그림 업데이트' : '';
  return (await git(['rev-parse', '--short', '@{u}'])) || 'latest';
}

function fetchLatest() {
  return new Promise((resolve) => {
    const req = https.get(LATEST_URL, { headers: { 'user-agent': 'whatsmyagentdoing' }, timeout: 4000 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return resolve(null); }
      let body = '';
      res.on('data', (c) => { body += c; if (body.length > 64 * 1024) res.destroy(); });
      res.on('end', () => { try { resolve(JSON.parse(body).version || null); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

async function checkLatest(force = false) {
  if (process.env.WMAD_NO_UPDATE_CHECK) return null;
  if (process.env.WMAD_LATEST_VERSION) { state.latest = process.env.WMAD_LATEST_VERSION; return state.latest; } // for testing
  if (!force && state.latest && Date.now() - state.checkedAt < CHECK_EVERY) return state.latest;
  if (!state.checking) {
    state.checking = (await isFork() ? fetchForkLatest() : fetchLatest()).then((v) => {
      if (v) { state.latest = v; state.checkedAt = Date.now(); }
      state.checking = null;
      return state.latest;
    });
  }
  return state.checking;
}

function canUpdate() {
  return fs.existsSync(path.join(ROOT, '.git'));
}

function info() {
  const version = localVersion();
  if (forkMode) {
    return { version, latest: state.latest, updateAvailable: state.behind > 0, canUpdate: true, fork: true, behind: state.behind, subject: state.subject };
  }
  return {
    version,
    latest: state.latest,
    updateAvailable: !!(state.latest && newer(state.latest, version)),
    canUpdate: canUpdate(),
  };
}

function update() {
  return new Promise((resolve, reject) => {
    if (!canUpdate()) return reject(new Error(`not a git clone (${ROOT}); reinstall it with git clone to get updates`));
    execFile('git', ['-C', ROOT, 'pull', '--ff-only', '--quiet'], { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim()));
      const done = () => { state.behind = 0; state.subject = ''; resolve(localVersion()); };
      if (!hasChars()) return done();
      execFile('git', ['-C', CHARS, 'pull', '--ff-only', '--quiet'], { timeout: 60000 }, () => done());
    });
  });
}

module.exports = { localVersion, checkLatest, info, update, newer, ROOT };
