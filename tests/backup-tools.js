// Shared by the backup tests: walk through the real buttons in Settings
const assert = require('node:assert');
const fs = require('node:fs');
const { Cloud, openDevice, closeBrowser } = require('./harness');

const settle = page => page.waitForTimeout(250);
const reload = async page => { await page.reload(); await settle(page); };
const line = text => ({ text, align: 'left', fontSize: 11 });
const sheet = (id, extra) => ({ id, name: id, labelType: '5160', sheetCount: 1, printed: [], texts: {}, createdAt: 1, ...extra });
const history = page => page.evaluate(() => jobHistory.map(j => [j.id, j.status]));
const stock = page => page.evaluate(() => inventory['5160'].stock);
const jobOf = page => page.evaluate(() => activeJob && { name: activeJob.name, rows: activeJob.list.length, printed: activeJob.printedRowIndices, sheets: activeJob.sheetIds.map(id => sheets[id] && sheets[id].jobId === activeJob.id) });

// Presses the real buttons in Settings
async function exportBackup(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => { openSettings(); document.querySelector('[onclick="exportAllData()"]').click(); closeSettings(); })]);
  return JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
}
async function chooseBackup(page, backup) {
  await page.evaluate(() => openSettings());
  await page.setInputFiles('input[type=file][onchange*="importData"]', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  await page.waitForSelector('#confirmModal.visible');
  return page.textContent('#confirmModalMessage');
}
async function restore(page, backup) {
  const message = await chooseBackup(page, backup);
  await page.click('#confirmModalOkBtn');
  await settle(page);
  assert.deepStrictEqual(page.errors, []);
  return message;
}

// A print job made from a 40-row list: two sheets out of stock, first `printed` rows already printed
const makeJob = (page, { printed = 0, inStock = 5 } = {}) => page.evaluate(({ printed, inStock }) => {
  inventory = { 5160: { stock: inStock, lowThreshold: 1 } }; saveInventory();
  savedTexts.push({ id: 'tpl', name: 'Badge', type: 'template', text: 'left,11,default:{name}' }); saveSavedTexts();
  const make = (id, i) => ({ id, name: 'Guests #' + (i + 1), labelType: '5160', sheetCount: 1, printed: [], texts: {}, jobId: 'job_1', jobSheetIndex: i, jobRowStart: i * 30, jobRowEnd: i ? 40 : 30, fromStock: true });
  sheets.j1 = make('j1', 0); sheets.j2 = make('j2', 1);
  sheets.j1.printed = [...Array(printed).keys()];
  saveSheets();
  activeJob = { id: 'job_1', templateId: 'tpl', name: 'Guests', list: Array.from({ length: 40 }, (_, i) => i === 3 ? {} : { name: 'Guest ' + i }), labelType: '5160', sheetIds: ['j1', 'j2'], printedRowIndices: [...Array(printed).keys()], status: 'active', createdAt: 5 };
  saveActiveJob();
}, { printed, inStock });
const cancel = async page => {
  await page.evaluate(() => { cancelJob(); });
  await page.click('#confirmModalOkBtn');
  await settle(page);
};

module.exports = { Cloud, openDevice, closeBrowser, settle, reload, line, sheet, history, stock, jobOf, exportBackup, chooseBackup, restore, makeJob, cancel };
