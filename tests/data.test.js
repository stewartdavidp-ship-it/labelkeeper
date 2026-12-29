const { test, after } = require('node:test');
const assert = require('node:assert');
const { Cloud, openDevice, closeBrowser } = require('./harness');

after(closeBrowser);

const SHEETS = 'avery_sheets_v6', TEXTS = 'avery5160_saved_texts', STOCK = 'avery_inventory';
const upTo = n => [...Array(n).keys()];
const sheet = (id, used, extra) => ({ id, name: id, labelType: '5160', sheetCount: 1, printed: used, texts: {}, createdAt: 1, ...extra });
const text = (id, extra) => ({ id, name: id, text: 'left,11,default:' + id, createdAt: 1, ...extra });

const settle = page => page.waitForTimeout(250);
const signIn = async (page, uid = 'u1') => { await page.evaluate(id => window.__signIn(id), uid); await settle(page); };
const reload = async page => { await page.reload(); await settle(page); };
const names = page => page.evaluate(() => savedTexts.map(t => t.name).sort());
const used = (page, id) => page.evaluate(id => sheets[id] && sheets[id].printed, id);
const account = data => { const c = new Cloud(); c.data = { labelkeeper: { u1: data } }; return c; };
const mine = cloud => cloud.data.labelkeeper.u1;

test('signing in keeps labels that exist only on this device', async () => {
  const cloud = account({ texts: [text('cloud')] });
  const page = await openDevice(cloud, { storage: { [TEXTS]: [text('local')] } });
  await signIn(page);
  assert.deepStrictEqual(await names(page), ['cloud', 'local']);
  assert.deepStrictEqual(mine(cloud).texts.map(t => t.name).sort(), ['cloud', 'local']);
  await reload(page);
  assert.deepStrictEqual(await names(page), ['cloud', 'local']);
  assert.deepStrictEqual(page.errors, []);
});

test('signing in never frees a used spot', async () => {
  for (const [here, there] of [[6, 2], [2, 6]]) {
    const cloud = account({ sheets: { s: sheet('s', upTo(there)) } });
    const page = await openDevice(cloud, { storage: { [SHEETS]: { s: sheet('s', upTo(here)) } } });
    await signIn(page);
    assert.deepStrictEqual(await used(page, 's'), upTo(6));
    assert.deepStrictEqual(mine(cloud).sheets.s.printed, upTo(6));
  }
});

test('a first sign-in uploads what is on the device', async () => {
  const cloud = new Cloud();
  const page = await openDevice(cloud, { storage: { [TEXTS]: [text('local')], [SHEETS]: { s: sheet('s', [1]) } } });
  await signIn(page);
  assert.strictEqual(mine(cloud).texts[0].name, 'local');
  assert.deepStrictEqual(mine(cloud).sheets.s.printed, [1]);
});

test('opening the app with nothing new writes nothing to the cloud', async () => {
  const cloud = new Cloud();
  const page = await openDevice(cloud, { user: 'u1', storage: { [TEXTS]: [text('a', { graphics: null, tokens: [] })], [SHEETS]: { s: sheet('s', []) } } });
  await settle(page);
  cloud.writes = [];
  await reload(page);
  assert.deepStrictEqual(cloud.writes, []);
});

async function twoDevices(data) {
  const cloud = account(data);
  const a = await openDevice(cloud, { user: 'u1' });
  const b = await openDevice(cloud, { user: 'u1' });
  await settle(a); await settle(b);
  return { cloud, a, b };
}

test('things deleted on one device stay deleted everywhere', async () => {
  const { cloud, a, b } = await twoDevices({ texts: [text('keep'), text('gone')], sheets: { s: sheet('s', []), old: sheet('old', []) } });
  await a.evaluate(() => { deleteSavedText('gone'); deleteSheet('old'); });
  await settle(a);
  // B still has them on screen and saves something of its own
  await b.evaluate(() => { createSavedText('new', [{ text: 'x', align: 'left', fontSize: 11 }]); createSheet('new sheet', '5160'); });
  await settle(b);
  await reload(b); await reload(a);
  for (const page of [a, b]) {
    assert.deepStrictEqual(await names(page), ['keep', 'new']);
    assert.strictEqual(await page.evaluate(() => !!sheets.old), false);
  }
  assert.strictEqual(mine(cloud).texts.length, 2);
});

test('something deleted while signed out is deleted at the next sign-in', async () => {
  const cloud = account({ texts: [text('keep'), text('gone')] });
  const page = await openDevice(cloud, { storage: { [TEXTS]: [text('keep'), text('gone')] } });
  await page.evaluate(() => deleteSavedText('gone'));
  await signIn(page);
  assert.deepStrictEqual(await names(page), ['keep']);
  assert.deepStrictEqual(mine(cloud).texts.map(t => t.name), ['keep']);
});

test('a page left open does not wipe out another device\'s label', async () => {
  const { cloud, a, b } = await twoDevices({ texts: [text('first')] });
  await b.evaluate(() => createSavedText('from B', [{ text: 'b', align: 'left', fontSize: 11 }]));
  await settle(b);
  await a.evaluate(() => createSavedText('from A', [{ text: 'a', align: 'left', fontSize: 11 }]));
  await settle(a);
  assert.deepStrictEqual(mine(cloud).texts.map(t => t.name).sort(), ['first', 'from A', 'from B']);
});

test('prints on two devices both count', async () => {
  const { cloud, a, b } = await twoDevices({ sheets: { s: sheet('s', [0]) } });
  await a.evaluate(() => markPositionsPrinted('s', [1, 2]));
  await b.evaluate(() => markPositionsPrinted('s', [3]));
  await settle(a); await settle(b);
  assert.deepStrictEqual(mine(cloud).sheets.s.printed, [0, 1, 2, 3]);
});

test('the newer edit of a label wins, whichever side it is on', async () => {
  const { cloud, a, b } = await twoDevices({ texts: [text('t')] });
  await a.evaluate(() => updateSavedText('t', { name: 'older edit' }));
  await settle(a);
  await b.evaluate(() => updateSavedText('t', { name: 'newer edit' }));
  await settle(b);
  await reload(a);
  assert.deepStrictEqual(await names(a), ['newer edit']);
  // an edit made while signed out beats the cloud's older copy
  const c = await openDevice(cloud, { storage: { [TEXTS]: mine(cloud).texts } });
  await c.evaluate(() => updateSavedText('t', { name: 'signed-out edit' }));
  await signIn(c);
  assert.strictEqual(mine(cloud).texts[0].name, 'signed-out edit');
});

test('resetting a sheet frees its spots on the other device too', async () => {
  const { cloud, a, b } = await twoDevices({ sheets: { s: sheet('s', upTo(6)) } });
  // B prints first, on the sheet that A then replaces with a fresh one
  await b.evaluate(() => markPositionsPrinted('s', [20]));
  await settle(b);
  await a.evaluate(() => syncSheetMarkAllAvailable('s'));
  await settle(a);
  await reload(b);
  assert.deepStrictEqual(await used(b, 's'), []);
  // and a print after the reset still counts
  await b.evaluate(() => markPositionsPrinted('s', [0]));
  await settle(b); await reload(a);
  assert.deepStrictEqual(await used(a, 's'), [0]);
  assert.deepStrictEqual(mine(cloud).sheets.s.printed, [0]);
});

test('stock counts: the newer count wins, and a removed type stays removed', async () => {
  const { a, b } = await twoDevices({ inventory: { 5160: { stock: 5, lowThreshold: 1 }, 5167: { stock: 2, lowThreshold: 1 } } });
  await a.evaluate(() => { inventory['5160'].stock = 3; delete inventory['5167']; saveInventory(); });
  await settle(a); await reload(b);
  const counts = await b.evaluate(() => Object.entries(inventory).map(([k, v]) => [k, v.stock]));
  assert.deepStrictEqual(counts, [['5160', 3]]);
});

test('histories, saved lists and custom fields are combined; cleared history stays cleared', async () => {
  const cloud = account({ printHistory: [{ id: 'p1', timestamp: 100 }], customTokens: ['cloud'], savedLists: [{ id: 'l1' }], jobHistory: [{ id: 'j1', completedAt: 5 }] });
  const page = await openDevice(cloud, { storage: { lk_print_history: [], lk_savedLists: [{ id: 'l2' }] } });
  await page.evaluate(() => { printHistory = [{ id: 'p2', timestamp: 200 }]; savePrintHistory(); customTokens = ['local']; saveCustomTokens(); });
  await signIn(page);
  const have = await page.evaluate(() => [printHistory.map(p => p.id), customTokens, savedLists.map(l => l.id), jobHistory.map(j => j.id)]);
  assert.deepStrictEqual(have, [['p2', 'p1'], ['cloud', 'local'], ['l1', 'l2'], ['j1']]);
  await page.evaluate(() => { confirmClearHistory(); closeConfirmModal(true); });
  await settle(page); await reload(page); await signIn(page);
  assert.strictEqual(await page.evaluate(() => printHistory.length), 0);
});

test('a job finished on one device does not come back from the other', async () => {
  const job = { id: 'job', name: 'J', templateId: 't', labelType: '5160', list: [{ n: 1 }, { n: 2 }], sheetIds: ['s'], printedRowIndices: [0], createdAt: 1 };
  const { a, b } = await twoDevices({ activeJob: job, sheets: { s: sheet('s', [0]) } });
  await a.evaluate(() => completeJob());
  await settle(a); await reload(b);
  assert.strictEqual(await b.evaluate(() => activeJob), null);
});

test('another account\'s labels are only added after a yes', async () => {
  for (const yes of [true, false]) {
    const cloud = account({ texts: [text('u1 label')] });
    const page = await openDevice(cloud, { storage: { [TEXTS]: [text('u1 label')] } });
    await signIn(page, 'u1');
    await page.evaluate(() => { window.__signIn('u2'); });
    await page.waitForSelector('#confirmModal.visible');
    await page.evaluate(() => saveSheets()); // nothing may be sent while the question is open
    assert.strictEqual(cloud.data.labelkeeper.u2, undefined);
    await page.evaluate(yes => closeConfirmModal(yes), yes);
    await settle(page);
    assert.deepStrictEqual(await names(page), ['u1 label']);
    assert.strictEqual(!!cloud.data.labelkeeper.u2, yes);
    assert.strictEqual(await page.evaluate(() => !!lkCurrentUser), yes);
  }
});

const fillStorage = page => page.evaluate(() => {
  for (const size of [1e6, 1e5, 1e4, 1e3, 100, 10]) {
    try { for (let i = 0; ; i++) localStorage.setItem('fill' + size + '_' + i, 'x'.repeat(size)); } catch (e) {}
  }
});
const warning = page => page.evaluate(() => { const bar = document.getElementById('saveWarning'); return bar && bar.innerText; });

test('a full browser says so, and saves once there is room', async () => {
  const page = await openDevice(new Cloud());
  await fillStorage(page);
  await page.evaluate(() => createSavedText('important', [{ text: 'x'.repeat(500), align: 'left', fontSize: 11 }]));
  assert.match(await warning(page), /out of storage/);
  await page.evaluate(() => {
    Object.keys(localStorage).filter(k => k.startsWith('fill')).forEach(k => localStorage.removeItem(k));
    saveSettings();
  });
  assert.strictEqual(await warning(page), null);
  await reload(page);
  assert.deepStrictEqual(await names(page), ['important']);
});

test('a full browser still saves to the account', async () => {
  const cloud = account({ texts: [text('t')] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await fillStorage(page);
  await page.evaluate(() => createSavedText('important', [{ text: 'x'.repeat(500), align: 'left', fontSize: 11 }]));
  await settle(page);
  assert.deepStrictEqual(mine(cloud).texts.map(t => t.name), ['t', 'important']);
});

test('used spots are not forgotten when they could not be saved', async () => {
  const page = await openDevice(new Cloud(), { storage: { [SHEETS]: { s: sheet('s', []) } } });
  await fillStorage(page);
  await page.evaluate(() => { markPositionsPrinted('s', Array.from({ length: 30 }, (_, i) => i)); printFromSheet('s'); });
  assert.strictEqual((await used(page, 's')).length, 30);
});

test('a refused cloud save is shown, and sent with the next save', async () => {
  const cloud = account({ texts: [text('t')] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  cloud.failing = true;
  await page.evaluate(() => createSavedText('second', [{ text: 'a', align: 'left', fontSize: 11 }]));
  await settle(page);
  assert.match(await warning(page), /not in your account/);
  cloud.failing = false;
  await page.evaluate(() => createSavedText('third', [{ text: 'b', align: 'left', fontSize: 11 }]));
  await settle(page);
  assert.strictEqual(await warning(page), null);
  assert.deepStrictEqual(mine(cloud).texts.map(t => t.name), ['t', 'second', 'third']);
});

test('restoring a backup brings back a label that was deleted', async () => {
  const cloud = account({ texts: [text('t')] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await page.evaluate(() => {
    const backup = JSON.parse(JSON.stringify({ savedTexts }));
    deleteSavedText('t');
    return new Promise(r => setTimeout(() => { performImport(backup); r(); }, 50));
  });
  await settle(page); await reload(page);
  assert.deepStrictEqual(await names(page), ['t']);
});

test('clearing everything clears the account too', async () => {
  const cloud = account({ texts: [text('t')] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await page.evaluate(() => { clearAllData(); closeConfirmModal(true); });
  await settle(page); await reload(page);
  assert.deepStrictEqual(await names(page), []);
});

test('freeing a spot on one device keeps prints made on another', async () => {
  const { cloud, a, b } = await twoDevices({ sheets: { s: sheet('s', [0, 1]) } });
  await b.evaluate(() => markPositionsPrinted('s', [10, 11, 12]));
  await settle(b);
  await a.evaluate(() => toggleCellPrinted('s', 0)); // A never saw B's prints
  await settle(a); await reload(b);
  assert.deepStrictEqual(await used(b, 's'), [1, 10, 11, 12]);
  // and the freed spot can be used again
  await b.evaluate(() => markPositionsPrinted('s', [0]));
  await settle(b); await reload(a);
  assert.deepStrictEqual(await used(a, 's'), [0, 1, 10, 11, 12]);
  assert.deepStrictEqual(mine(cloud).sheets.s.printed, [0, 1, 10, 11, 12]);
});

test('undo on one device does not come back from the other', async () => {
  const { a, b } = await twoDevices({ sheets: { s: sheet('s', []) } });
  await a.evaluate(() => markPositionsPrinted('s', [0, 1]));
  await settle(a); await reload(b);
  await a.evaluate(() => { sheets.s.printed = [1]; saveSheets(); });
  await settle(a);
  await b.evaluate(() => markPositionsPrinted('s', [5]));
  await settle(b); await reload(a);
  assert.deepStrictEqual(await used(a, 's'), [1, 5]);
});

test('a print made by an older LabelKeeper on a freed spot counts', async () => {
  const { cloud, a } = await twoDevices({ sheets: { s: sheet('s', [3]) } });
  await a.evaluate(() => toggleCellPrinted('s', 3));
  await settle(a);
  const old = structuredClone(mine(cloud).sheets);
  old.s.printed = [3]; // no date, as the older version writes it
  cloud.write('labelkeeper/u1/sheets', old);
  await reload(a);
  assert.deepStrictEqual(await used(a, 's'), [3]);
});

async function switchToU2(cloud, storage) {
  const page = await openDevice(cloud, { storage });
  await page.evaluate(() => localStorage.setItem('lk_cloudUser', 'u1'));
  return page;
}

test('one account\'s deletions never touch the next account', async () => {
  const cloud = new Cloud();
  cloud.data = { labelkeeper: { u2: { printHistory: [{ id: 'p', timestamp: 5 }], inventory: { 5160: { stock: 40, lowThreshold: 1, updatedAt: 10 } }, texts: [text('x')] } } };
  const page = await switchToU2(cloud, { [STOCK]: { 5160: { stock: 1, lowThreshold: 1 } } });
  await page.evaluate(() => {
    confirmClearHistory(); closeConfirmModal(true);
    delete inventory['5160']; saveInventory();
  });
  await signIn(page, 'u2'); // nothing left here, so nothing to ask
  assert.strictEqual(cloud.data.labelkeeper.u2.inventory['5160'].stock, 40);
  assert.strictEqual(cloud.data.labelkeeper.u2.printHistory.length, 1);
  assert.strictEqual(await page.evaluate(() => inventory['5160'].stock), 40);
});

test('stock and lists left by another account are asked about too, and never replace a count', async () => {
  const cloud = new Cloud();
  cloud.data = { labelkeeper: { u2: { inventory: { 5160: { stock: 40, lowThreshold: 1, updatedAt: 10 } } } } };
  const page = await switchToU2(cloud, { [STOCK]: { 5160: { stock: 1, lowThreshold: 1, updatedAt: 99 } } });
  await page.evaluate(() => { window.__signIn('u2'); });
  await page.waitForSelector('#confirmModal.visible');
  await page.evaluate(() => closeConfirmModal(true));
  await settle(page);
  assert.strictEqual(cloud.data.labelkeeper.u2.inventory['5160'].stock, 40);
});

test('nothing reaches a new account while it is still loading, or if loading fails', async () => {
  const cloud = new Cloud();
  cloud.data = { labelkeeper: { u2: { texts: [text('theirs')] } } };
  cloud.readDelay = 400;
  const page = await switchToU2(cloud, { [TEXTS]: [text('u1 label')] });
  await page.evaluate(() => { window.__signIn('u2'); saveSavedTexts(); saveSheets(); });
  await page.waitForSelector('#confirmModal.visible');
  await page.evaluate(() => closeConfirmModal(false));
  await page.waitForTimeout(900);
  assert.deepStrictEqual(cloud.writes, []);
  cloud.readDelay = 0; cloud.failing = true;
  await signIn(page, 'u2');
  cloud.failing = false;
  await page.evaluate(() => saveSavedTexts());
  await settle(page);
  assert.deepStrictEqual(cloud.writes, []);
  assert.match(await warning(page), /not in your account/);
});

test('a stock type added again by an older LabelKeeper stays', async () => {
  const cloud = account({ inventory: { 5167: { stock: 2, lowThreshold: 1 } }, texts: [text('x')] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await page.evaluate(() => { delete inventory['5167']; saveInventory(); });
  await settle(page);
  assert.strictEqual(mine(cloud).inventory, undefined);
  cloud.write('labelkeeper/u1/inventory', { 5167: { stock: 25, lowThreshold: 1 } });
  for (let i = 0; i < 3; i++) await reload(page);
  assert.strictEqual(await page.evaluate(() => inventory['5167'].stock), 25);
  assert.strictEqual(mine(cloud).inventory['5167'].stock, 25);
});

test('a label put back by an older LabelKeeper in this browser stays', async () => {
  const cloud = account({ texts: [text('keep'), text('back')] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await page.evaluate(() => deleteSavedText('back'));
  await settle(page);
  await page.evaluate(([key, item]) => {
    localStorage.setItem(key, JSON.stringify([...JSON.parse(localStorage.getItem(key)), item]));
  }, [TEXTS, text('back')]);
  await reload(page);
  assert.deepStrictEqual(await names(page), ['back', 'keep']);
  assert.strictEqual(mine(cloud).texts.length, 2);
});

test('print history restored from a backup stays after a clear', async () => {
  const cloud = account({ printHistory: [{ id: 'p', timestamp: 5 }], texts: [text('x')] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await page.evaluate(() => {
    const backup = JSON.parse(JSON.stringify({ printHistory }));
    confirmClearHistory(); closeConfirmModal(true);
    performImport(backup);
  });
  await settle(page); await reload(page);
  assert.strictEqual(await page.evaluate(() => printHistory.length), 1);
  assert.strictEqual(mine(cloud).printHistory.length, 1);
});

test('Delete Everything beats saves still on their way', async () => {
  const cloud = account({ texts: [text('t')], jobHistory: [{ id: 'j', completedAt: 1 }], savedLists: [{ id: 'l' }] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  cloud.readDelay = 200;
  await page.evaluate(() => {
    savedTexts[0].name = 'one'; saveSavedTexts();
    savedTexts[0].name = 'two'; saveSavedTexts();
    clearAllData(); closeConfirmModal(true);
  });
  await page.waitForTimeout(900);
  assert.strictEqual(await warning(page), null);
  assert.strictEqual((cloud.data.labelkeeper.u1 || {}).texts, undefined);
  await page.evaluate(() => { saveJobHistory(); saveSavedLists(); });
  await page.waitForTimeout(900);
  assert.strictEqual((cloud.data.labelkeeper.u1 || {}).jobHistory, undefined);
  assert.strictEqual((cloud.data.labelkeeper.u1 || {}).savedLists, undefined);
});

test('blank rows in a job keep the other rows in place', async () => {
  const job = { id: 'job', name: 'J', templateId: 't', labelType: '5160', list: [{ n: 'a' }, { n: 'b' }, {}, { n: 'd' }, {}], sheetIds: ['s'], printedRowIndices: [0], createdAt: 1 };
  const { cloud, a, b } = await twoDevices({ sheets: { s: sheet('s', [0]) } });
  await a.evaluate(job => { activeJob = job; saveActiveJob(); }, job);
  await settle(a); await reload(b);
  assert.deepStrictEqual(await b.evaluate(() => activeJob.list), job.list);
  assert.ok(mine(cloud).activeJob);
});

test('data Firebase refuses still saves here, and the next save goes through', async () => {
  const cloud = account({ texts: [text('t')] });
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await page.evaluate(() => {
    const real = lkDb.ref;
    lkDb.ref = where => ({ ...real(where), transaction() { throw new Error('contains an invalid key'); } });
    createSavedText('kept', [{ text: 'a', align: 'left', fontSize: 11 }]);
    lkDb.ref = real;
  });
  assert.match(await warning(page), /not in your account/);
  await page.evaluate(() => createSavedText('next', [{ text: 'b', align: 'left', fontSize: 11 }]));
  await settle(page);
  assert.deepStrictEqual(mine(cloud).texts.map(t => t.name), ['t', 'kept', 'next']);
});

test('the account warning goes away once a failed first upload succeeds', async () => {
  const cloud = new Cloud();
  const page = await openDevice(cloud, { storage: { [TEXTS]: [text('local')] } });
  await page.evaluate(() => {
    const real = lkDb.ref; let first = true;
    lkDb.ref = where => ({ ...real(where), set: v => first ? (first = false, Promise.reject(new Error('offline'))) : real(where).set(v) });
  });
  await signIn(page);
  assert.match(await warning(page), /not in your account/);
  await signIn(page);
  assert.strictEqual(await warning(page), null);
  assert.strictEqual(mine(cloud).texts[0].name, 'local');
});
