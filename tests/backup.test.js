const { test, after } = require('node:test');
const assert = require('node:assert');
const { Cloud, openDevice, closeBrowser, settle, reload, line, sheet, jobOf, exportBackup, restore, makeJob, cancel } = require('./backup-tools');

after(closeBrowser);

test('a backup brings everything back on a new computer', async () => {
  const old = await openDevice(new Cloud());
  await makeJob(old, { printed: 10 });
  await old.evaluate(line => {
    sheets.a = { id: 'a', name: 'Mine', labelType: '5160', sheetCount: 1, printed: [0, 1], texts: {}, createdAt: 1 };
    activeSheetId = 'a'; saveSheets();
    jobHistory = [{ id: 'old', name: 'Last year', status: 'completed', completedAt: 3 }]; saveJobHistory();
    window.savedLists = [{ id: 'l1', name: 'Family', items: [[line]] }]; saveSavedLists();
    printHistory = [{ id: 'p1', textName: 'Family', timestamp: 4, count: 1, listId: 'l1' }]; savePrintHistory();
    customTokens = ['table_no', 'x']; saveCustomTokens();
    Object.assign(settings, { printOffsetTop: 0.1, printOffsetLeft: -0.05, safariVScale: 0.97, quickActionsCount: 3, showLabelBoundaries: true, lastLabelType: '5163', darkMode: false }); saveSettings();
    recordCorrection('labelType', '5160', '5163'); recordCorrection('labelType', '5160', '5163'); recordAcceptance('contentMode', 'batch');
  }, line('Ann'));
  const everything = page => page.evaluate(() => {
    const { lastBackupAt, storeId, deviceRole, ...rest } = settings;
    const undated = items => Object.fromEntries(Object.entries(items).map(([id, item]) => [id, { ...item, updatedAt: 0, restoredAt: 0 }]));
    const { stats, ...learned } = structuredClone(learningData);
    return { sheets: undated(sheets), activeSheetId, savedTexts: savedTexts.map(t => ({ ...t, updatedAt: 0, restoredAt: 0 })), inventory: undated(inventory), activeJob: { ...activeJob, restoredAt: 0 }, jobHistory, lists: window.savedLists,
      history: printHistory.map(({ restoredAt, ...e }) => e), customTokens, settings: rest, learned, learnedCount: [stats.totalCorrections, stats.totalAcceptances] };
  });
  const before = await everything(old);
  assert.deepStrictEqual(before.learnedCount, [2, 1]);
  const backup = await exportBackup(old);

  const fresh = await openDevice(new Cloud());
  await restore(fresh, backup);
  assert.deepStrictEqual(await everything(fresh), before);
  await reload(fresh);
  assert.deepStrictEqual(await everything(fresh), before);
  assert.strictEqual(await fresh.evaluate(() => document.documentElement.dataset.theme), 'light');
  // a second restore of the same file changes nothing
  await restore(fresh, backup);
  assert.deepStrictEqual(await everything(fresh), before);
});

test('restoring keeps what is already here', async () => {
  const old = await openDevice(new Cloud());
  await old.evaluate(() => {
    window.savedLists = [{ id: 'l1', name: 'Old name' }, { id: 'l2', name: 'Second' }]; saveSavedLists();
    customTokens = ['a', 'b']; saveCustomTokens();
    Object.assign(settings, { printOffsetTop: 0.1, printOffsetLeft: 0.2 }); saveSettings();
    recordAcceptance('contentMode', 'batch'); recordAcceptance('labelType', '5160');
  });
  const backup = await exportBackup(old);
  const page = await openDevice(new Cloud());
  await page.evaluate(() => {
    window.savedLists = [{ id: 'l1', name: 'New name' }]; saveSavedLists();
    customTokens = ['b', 'c']; saveCustomTokens();
    settings.printOffsetTop = 0.3; saveSettings();
    for (let i = 0; i < 3; i++) recordAcceptance('labelType', '5163');
  });
  await restore(page, backup);
  assert.deepStrictEqual(await page.evaluate(() => [
    window.savedLists.map(l => l.name).sort(), [...customTokens].sort(), settings.printOffsetTop, settings.printOffsetLeft,
    Object.keys(learningData.acceptances.labelType), Object.keys(learningData.acceptances), learningData.stats.totalAcceptances
  ]), [['New name', 'Second'], ['a', 'b', 'c'], 0.3, 0.2, ['5163'], ['labelType', 'contentMode'], 4]);
  // the open Settings window shows them too
  assert.strictEqual(await page.inputValue('#printOffsetLeft'), '0.2');
});

test('things that belong to one device are not restored', async () => {
  const page = await openDevice(new Cloud());
  await restore(page, { version: '1', exportedAt: 'x', settings: { deviceRole: 'satellite', storeId: 'other', lastBackupAt: 5, darkMode: true } });
  assert.deepStrictEqual(await page.evaluate(() => [settings.deviceRole, settings.storeId !== 'other', settings.lastBackupAt]), ['primary', true, undefined]);
});

test('the AI key is never in a backup', async () => {
  const page = await openDevice(new Cloud(), { storage: { lk_ai_key: 'pretend-key-1' } });
  assert.doesNotMatch(JSON.stringify(await exportBackup(page)), /pretend-key-1/);
});

test('restoring on a new computer and then signing in keeps the job and the newer labels', async () => {
  const cloud = new Cloud();
  const old = await openDevice(cloud, { user: 'u1' });
  await settle(old);
  await makeJob(old, { printed: 10 });
  await old.evaluate(() => { savedTexts.push({ id: 't', name: 'old', text: 'left,11,default:old' }, { id: 'gone', name: 'gone', text: 'left,11,default:gone' }); saveSavedTexts(); inventory['5163'] = { stock: 2, lowThreshold: 1 }; saveInventory(); });
  const backup = await exportBackup(old);
  await cancel(old);
  await old.evaluate(() => { savedTexts.find(t => t.id === 't').name = 'new'; saveSavedTexts(); deleteSavedText('gone'); inventory['5163'].stock = 9; saveInventory(); });
  await settle(old);
  const fresh = await openDevice(cloud);
  await restore(fresh, backup);
  await fresh.evaluate(() => window.__signIn('u1'));
  await settle(fresh);
  await reload(old);
  for (const page of [fresh, old]) {
    assert.deepStrictEqual((await jobOf(page)).sheets, [true, true]);
    assert.deepStrictEqual(await page.evaluate(() => [savedTexts.map(t => t.name).sort(), inventory['5163'].stock]), [['Badge', 'gone', 'new'], 9]);
  }
});

test('a tampered backup cannot run code through its lists and history', async () => {
  const page = await openDevice(new Cloud());
  const bad = '"><img src=x onerror="window.top.__ran=1">';
  const lines = [{ text: 'Ann', align: bad, fontSize: bad }];
  await restore(page, { version: '1', exportedAt: 'x', savedLists: [{ id: 'l1', name: 'L', labelType: '5160', content: [lines] }], sheets: { a: sheet('a') },
    printHistory: [{ id: 'p1', textName: 'Batch (1)', count: 1, labelType: '5160', timestamp: 2, listId: 'l1' }, { id: "p2'" + bad, textName: 'H', count: 1, labelType: bad, timestamp: 1, lines }] });
  for (const entry of ['p1', await page.evaluate(() => printHistory[1].id)]) {
    await page.evaluate(id => { wf2Start(); wf2SelectItem('hist_' + id, 'history'); wf2ToStep2(); wf2ToStep3(); if (wf2Step === 3) { wf2SelectSheet('a'); wf2ToStep4(); } wf2ExecutePrint(); wf2ConfirmPrint(true); wf2Close(); }, entry);
    await settle(page);
  }
  assert.strictEqual(await page.evaluate(() => window.__ran), undefined);
  assert.ok(await page.evaluate(() => window.__prints.length) >= 2, 'both were printed');
});

test('a damaged or tampered backup does no harm', async () => {
  const page = await openDevice(new Cloud());
  const bad = '<img src=x onerror="window.__ran=1">';
  await restore(page, { version: '1', exportedAt: 'x', settings: { quickActionsCount: bad, printOffsetTop: null, lastLabelType: 'nope', __proto__x: 1 }, customTokens: [bad, 5, null, 'ok'], savedLists: 'x', jobHistory: { 0: null },
    learningData: { corrections: 'x', acceptances: { labelType: { a: { count: bad } }, other: null } }, activeJob: { id: bad, name: bad, labelType: bad, list: [{}], sheetIds: [bad], printedRowIndices: [] } });
  await page.evaluate(() => { openSettings(); switchTab('sheets'); });
  await settle(page);
  assert.deepStrictEqual(await page.evaluate(() => [window.__ran, settings.quickActionsCount, settings.printOffsetTop, settings.lastLabelType, customTokens, activeJob, window.savedLists]), [undefined, 5, 0, '5160', ['ok'], null, []]);
  await reload(page);
  assert.deepStrictEqual(page.errors, []);
});
