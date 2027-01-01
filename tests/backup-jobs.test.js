const { test, after } = require('node:test');
const assert = require('node:assert');
const { Cloud, openDevice, closeBrowser, settle, reload, sheet, history, stock, jobOf, exportBackup, chooseBackup, restore, makeJob, cancel } = require('./backup-tools');

after(closeBrowser);

test('a restored print job prints the rows that were left', async () => {
  const old = await openDevice(new Cloud());
  await makeJob(old, { printed: 10 });
  const fresh = await openDevice(new Cloud());
  await restore(fresh, await exportBackup(old));
  await fresh.evaluate(() => printJobAll());
  await fresh.waitForFunction(() => window.__prints.length > 0);
  const texts = await fresh.evaluate(() => [...new DOMParser().parseFromString(window.__prints[0].html, 'text/html').querySelectorAll('.print-label')].map(l => l.textContent));
  assert.deepStrictEqual([texts.length, texts[0], texts[29]], [30, 'Guest 10', 'Guest 39']);
});

test('a job cancelled by mistake comes back, and stays in the account', async () => {
  const cloud = new Cloud();
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await makeJob(page, { printed: 10, inStock: 3 });
  await settle(page);
  const backup = await exportBackup(page);
  await cancel(page);
  assert.deepStrictEqual([await jobOf(page), await stock(page)], [null, 4], 'the unprinted sheet went back to stock');
  await restore(page, backup);
  const back = { name: 'Guests', rows: 40, printed: [...Array(10).keys()], sheets: [true, true] };
  assert.deepStrictEqual([await jobOf(page), await stock(page)], [back, 3], 'and out again');
  await reload(page);
  assert.deepStrictEqual(await jobOf(page), back);
  const other = await openDevice(cloud, { user: 'u1' });
  await settle(other);
  assert.deepStrictEqual(await jobOf(other), back);
  await restore(page, backup);
  assert.deepStrictEqual([await jobOf(page), await stock(page)], [back, 3], 'restoring twice changes nothing');
  await cancel(page);
  assert.strictEqual(await stock(page), 4);
});

test('a job never takes more out of stock than there is', async () => {
  const page = await openDevice(new Cloud());
  await makeJob(page);
  const backup = await exportBackup(page);
  await cancel(page);
  await page.evaluate(() => { inventory['5160'].stock = 1; saveInventory(); });
  await restore(page, backup);
  assert.strictEqual(await stock(page), 0);
  await cancel(page);
  assert.strictEqual(await stock(page), 1);
});

test('a finished job is not opened again', async () => {
  const page = await openDevice(new Cloud());
  await makeJob(page, { printed: 40 });
  const backup = await exportBackup(page);
  await page.evaluate(() => completeJob());
  const message = await restore(page, backup);
  assert.match(message, /already finished/);
  assert.strictEqual(await jobOf(page), null);
  assert.deepStrictEqual(await history(page), [['job_1', 'completed']]);
  assert.deepStrictEqual(await page.evaluate(() => Object.values(sheets).filter(s => s.jobId).length), 0);
});

test('a job that was restored and then finished is not opened again', async () => {
  const cloud = new Cloud();
  const page = await openDevice(cloud, { user: 'u1' });
  await settle(page);
  await makeJob(page, { printed: 10 });
  const backup = await exportBackup(page);
  await cancel(page);
  await restore(page, backup);
  await page.evaluate(() => { activeJob.printedRowIndices = [...Array(40).keys()]; saveActiveJob(); showJobCompleteModal(); document.querySelector('input[name="jobRemainder"][value="keep"]').checked = true; completeJob(); });
  for (let i = 0; i < 2; i++) {
    assert.match(await restore(page, backup), /already finished/);
    assert.deepStrictEqual([await jobOf(page), await page.evaluate(() => Object.values(sheets).map(s => [s.id, s.jobId]))], [null, [['j2', undefined]]]);
    await reload(page);
  }
  assert.deepStrictEqual(await history(page), [['job_1', 'completed']]);
});

test('bringing a job in later does not count its sheets twice', async () => {
  const old = await openDevice(new Cloud());
  await makeJob(old, { inStock: 3 });
  const backup = await exportBackup(old);
  const page = await openDevice(new Cloud());
  await page.evaluate(() => { activeJob = { id: 'job_2', name: 'Now', list: [{}], labelType: '5163', sheetIds: [], printedRowIndices: [] }; saveActiveJob(); });
  await restore(page, backup);
  await cancel(page);
  await restore(page, backup);
  assert.deepStrictEqual([(await jobOf(page)).name, await stock(page)], ['Guests', 3]);
  await cancel(page);
  assert.strictEqual(await stock(page), 5);
});

test('cancelling a restored job on another device cancels it everywhere', async () => {
  const cloud = new Cloud();
  const a = await openDevice(cloud, { user: 'u1' });
  await settle(a);
  await makeJob(a, { printed: 10 });
  await settle(a);
  const b = await openDevice(cloud, { user: 'u1' });
  await settle(b);
  const backup = await exportBackup(a);
  await cancel(a);
  await restore(a, backup);
  await cancel(b); // b still shows the job
  await reload(a); await reload(b);
  for (const page of [a, b]) {
    assert.deepStrictEqual([await jobOf(page), await page.evaluate(() => Object.keys(sheets).length)], [null, 0]);
  }
});

test('rows printed according to a newer backup are not printed again', async () => {
  const page = await openDevice(new Cloud());
  await makeJob(page, { printed: 10 });
  const backup = await exportBackup(page);
  backup.activeJob.printedRowIndices = [...Array(32).keys()];
  await restore(page, backup);
  await reload(page);
  assert.strictEqual((await jobOf(page)).printed.length, 32);
  assert.deepStrictEqual(await page.evaluate(() => [sheets.j1.printed.length, sheets.j2.printed.length, jobHistory.length]), [30, 2, 0]);
});

test('with another job open, the backup says its job is left out, and can be chosen again later', async () => {
  const page = await openDevice(new Cloud());
  await makeJob(page);
  const backup = await exportBackup(page);
  await cancel(page);
  await page.evaluate(() => { activeJob = { id: 'job_2', name: 'Now', list: [{}], labelType: '5160', sheetIds: [], printedRowIndices: [] }; saveActiveJob(); });
  assert.match(await chooseBackup(page, backup), /"Guests".*left out/s);
  await page.click('#confirmModalCancelBtn');
  await restore(page, backup);
  assert.deepStrictEqual(await page.evaluate(() => [activeJob.name, Object.values(sheets).filter(s => s.jobId === 'job_1').length]), ['Now', 0]);
  await cancel(page);
  assert.doesNotMatch(await restore(page, backup), /left out/);
  assert.strictEqual((await jobOf(page)).name, 'Guests');
});

test('an older backup without its print job does not leave hidden sheets', async () => {
  const old = await openDevice(new Cloud());
  await makeJob(old);
  const { activeJob, jobHistory, savedLists, ...backup } = await exportBackup(old);
  backup.sheets.a = sheet('a');
  const page = await openDevice(new Cloud());
  assert.match(await restore(page, backup), /older LabelKeeper/);
  assert.deepStrictEqual(await page.evaluate(() => Object.keys(sheets)), ['a']);
});

test('a backup from after the open job was finished says so, and the job stays open', async () => {
  const page = await openDevice(new Cloud());
  await makeJob(page, { printed: 10 });
  const backup = await exportBackup(page);
  Object.assign(backup, { activeJob: null, jobHistory: [{ id: 'job_1', status: 'completed', completedAt: 9 }] });
  assert.match(await restore(page, backup), /"Guests" was already finished/);
  await reload(page);
  assert.deepStrictEqual([(await jobOf(page)).printed.length, await history(page)], [10, []]);
});

// Page b keeps showing how things were before page a cancelled the job and restored it
async function restoredBehindBack() {
  const cloud = new Cloud();
  const a = await openDevice(cloud, { user: 'u1' });
  await settle(a);
  await makeJob(a, { printed: 10 });
  await a.evaluate(() => { savedTexts.push({ id: 't', name: 'v1', text: 'left,11,default:v1' }); saveSavedTexts(); });
  const backup = await exportBackup(a);
  await a.evaluate(() => {
    savedTexts.find(t => t.id === 't').name = 'v2'; saveSavedTexts();
    for (let i = 10; i < 20; i++) { activeJob.printedRowIndices.push(i); sheets.j1.printed.push(i); }
    saveActiveJob(); saveSheets();
  });
  await settle(a);
  const b = await openDevice(cloud, { user: 'u1' });
  await settle(b);
  await cancel(a);
  await a.evaluate(() => deleteSavedText('t'));
  await settle(a);
  await restore(a, backup);
  return [a, b];
}

test('restored labels and job sheets survive a save from a page that is behind', async () => {
  const [a, b] = await restoredBehindBack();
  await b.evaluate(() => { createSavedText('other', [{ text: 'x', align: 'left', fontSize: 11 }]); createSheet('extra', '5160'); });
  await settle(b);
  for (const page of [a, b, a]) {
    await reload(page);
    assert.deepStrictEqual((await jobOf(page)).sheets, [true, true]);
    assert.deepStrictEqual(await page.evaluate(() => savedTexts.map(t => t.name).sort()), ['Badge', 'other', 'v2']);
  }
});

test('rows printed from a page that is behind are not printed again', async () => {
  const [a, b] = await restoredBehindBack();
  await b.evaluate(() => printJobAll());
  await b.waitForSelector('#confirmModal.visible');
  await b.click('#confirmModalOkBtn');
  await settle(b);
  for (const page of [a, b]) {
    await reload(page);
    assert.strictEqual((await jobOf(page)).printed.length, 40);
  }
});
