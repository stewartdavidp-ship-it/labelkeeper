// Opens LabelKeeper in a real browser with a pretend cloud and a pretend printer.
// Nothing here talks to the real database.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const URL = 'http://labelkeeper.test/';

// Firebase stores no empty lists, empty objects or nulls, and hands numbered items back as a list.
function asStored(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;
  const kept = Object.entries(value).map(([k, v]) => [k, asStored(v)]).filter(([, v]) => v !== null);
  if (kept.length === 0) return null;
  return kept.every(([k], i) => k === String(i)) ? kept.map(([, v]) => v) : Object.fromEntries(kept);
}

class Cloud {
  constructor() { this.data = {}; this.writes = []; this.failing = false; this.readDelay = 0; }
  read(where) {
    const value = where.split('/').reduce((node, key) => (node || {})[key], this.data);
    return value === undefined ? null : structuredClone(value);
  }
  write(where, value) {
    const keys = where.split('/');
    const last = keys.pop();
    const parent = keys.reduce((node, key) => (node[key] = node[key] || {}), this.data);
    const stored = asStored(value);
    if (stored === null) delete parent[last]; else parent[last] = stored;
    this.writes.push(where);
  }
  // Returns false if someone else wrote since `expected` was read, as a transaction does
  swap(where, expected, value) {
    if (JSON.stringify(this.read(where)) !== JSON.stringify(expected)) return false;
    this.write(where, value);
    return true;
  }
}

// Runs in the page in place of the Firebase scripts
function fakeFirebase() {
  const checked = value => {
    JSON.stringify(value, (key, v) => {
      if (v === undefined) throw new Error('set failed: value contains undefined in ' + key);
      return v;
    });
    return value;
  };
  const listeners = [];
  const auth = {
    onAuthStateChanged(fn) { listeners.push(fn); setTimeout(() => fn(window.__startUser || null), 0); },
    signOut: async () => { for (const fn of listeners) await fn(null); }
  };
  window.__signIn = async uid => { for (const fn of listeners) await fn({ uid, email: uid + '@example.com' }); };
  const ref = where => ({
    once: async () => { const v = await window.__cloud('read', where); return { val: () => v }; },
    set(value) {
      // writing a parent cancels transactions below it, as the real one does
      running.forEach(t => { if (t.where.startsWith(where + '/')) t.cancelled = true; });
      return window.__cloud('write', where, checked(value));
    },
    async transaction(update) {
      const me = { where, cancelled: false };
      running.add(me);
      try {
        update(null); // the real one first runs with nothing cached
        for (;;) {
          const current = await window.__cloud('read', where);
          if (me.cancelled) throw new Error('set');
          const next = update(current === null ? null : structuredClone(current));
          if (next === undefined) return { committed: false };
          if (await window.__cloud('swap', where, current, checked(next))) return { committed: true };
        }
      } finally {
        running.delete(me);
      }
    }
  });
  const running = new Set();
  const authFn = () => auth;
  authFn.GoogleAuthProvider = function () {};
  window.firebase = { initializeApp: () => ({ auth: authFn, database: () => ({ ref }) }), auth: authFn, database: () => ({ ref }) };
}

let browser;
// fonts: what the font service answers, as CSS; null when it can't be reached
async function openDevice(cloud, { user, storage, fonts = '' } = {}) {
  // TEST_BROWSER can point at a Chrome or Chromium you already have
  browser = browser || await chromium.launch({ executablePath: process.env.TEST_BROWSER });
  const context = await browser.newContext({ colorScheme: 'dark' });
  await context.exposeFunction('__cloud', async (action, ...args) => {
    if (cloud.failing) throw new Error('PERMISSION_DENIED');
    if (action === 'read' && cloud.readDelay) await new Promise(r => setTimeout(r, cloud.readDelay));
    return cloud[action](...args);
  });
  await context.route(URL + '**', route => route.fulfill({ contentType: 'text/html', body: HTML }));
  await context.route('**/firebasejs/**', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await context.route('**/fonts.g*/**', route => fonts === null ? route.abort() : route.fulfill({ contentType: 'text/css', headers: { 'cache-control': 'no-store' }, body: fonts }));
  await context.addInitScript(`(${fakeFirebase})()`);
  await context.addInitScript(({ user, storage }) => {
    if (user) window.__startUser = { uid: user, email: user + '@example.com' };
    if (window === window.top && !sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('lk_first_run', 'done');
      for (const [k, v] of Object.entries(storage || {})) localStorage.setItem(k, JSON.stringify(v));
    }
    window.__prints = [];
    window.print = () => window.top.__prints.push({
      html: document.documentElement.outerHTML,
      fonts: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/["']/g, '')),
      imagesReady: [...document.images].every(img => img.complete && img.naturalWidth > 0)
    });
  }, { user, storage });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(URL);
  return page;
}

async function closeBrowser() { if (browser) await browser.close(); browser = null; }

module.exports = { Cloud, openDevice, closeBrowser };
