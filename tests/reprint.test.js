// "Print Something Again", the quick reprint buttons and saved lists
const { test, after } = require('node:test');
const assert = require('node:assert');
const { Cloud, openDevice, closeBrowser } = require('./harness');

after(closeBrowser);

const QR = { enabled: true, type: 'qr', position: 'right' };
const RED = { top: true, bottom: true, left: true, right: true, color: '#dc2626' };
const picture = (size = 0) => ({ data: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/><!--' + 'x'.repeat(size) + '--></svg>').toString('base64'), size: 'M' });
const upTo = n => [...Array(n).keys()];
const sheet = (id, used = [], texts = {}) => ({ id, name: id, labelType: '5160', sheetCount: 1, printed: used, texts, createdAt: 1 });

async function open({ sheets, texts, stock = 9, history, lists } = {}, device = {}) {
  const page = await openDevice(device.cloud || new Cloud(), device);
  await page.evaluate(({ s, texts, stock, history, lists }) => {
    if (s) { sheets = s; saveSheets(); }
    if (texts) { savedTexts = texts; saveSavedTexts(); }
    if (history) { printHistory = history; savePrintHistory(); }
    if (lists) { window.savedLists = lists; saveSavedLists(); }
    inventory = { 5160: { stock, lowThreshold: 1 } }; saveInventory();
  }, { s: sheets, texts, stock, history, lists });
  return page;
}

// What the last print put on paper
async function printed(page, count) {
  await page.waitForFunction(n => window.__prints.length === n, count, { timeout: 5000 });
  return page.evaluate(() => {
    const p = window.__prints.at(-1);
    const doc = new DOMParser().parseFromString(p.html, 'text/html');
    const n = sel => doc.querySelectorAll(sel).length;
    return { texts: [...doc.querySelectorAll('.print-label')].map(l => l.textContent), pictures: n('.print-graphic img'), qrCodes: n('.print-qr img'), borders: n('.print-border'), imagesReady: p.imagesReady };
  });
}

// Print a label the way a style or the full editor does: with a look that no saved label has
const printStyled = (page, look, qty = 2) => page.evaluate(({ look, qty }) => {
  wf1Start();
  wf1LabelType = '5160'; wf1JobType = 'individual'; wf1Quantity = qty;
  wf1ToStep4(); wf1ToStep5(); wf1SelectSheet('a'); wf1ToStep6();
  wf1PopulateEditorFromLines([{ text: 'Jane', align: 'left', fontSize: 11 }]);
  wf1FeSnapshot = { lines: ['Jane', '', '', ''].map(text => ({ text, align: 'left', fontSize: 11, bold: true })), alignV: 'top', ...look };
  wf1ToStep7(); wf1ExecutePrint(); wf1ConfirmPrint(true);
}, { look, qty });

const printList = (page, names, template) => page.evaluate(({ names, template }) => {
  wf1Start();
  wf1LabelType = '5160'; wf1JobType = 'batch';
  wf1BatchContent = names.map(text => text ? [{ text, align: 'left', fontSize: 11 }] : []);
  wf1Quantity = names.length;
  wf1BatchSelectedTemplate = template ? { id: template } : null;
  wf1ToStep5();
  if (sheets.a) wf1SelectSheet('a');
  wf1ToStep7();
  wf1ExecutePrint(); wf1ConfirmPrint(true);
  document.getElementById('wf1PostSaveList').checked = true;
  wf1Close();
}, { names, template });

// Choose an item as the person does, then print it on a sheet
const again = (page, title, pick, qty) => page.evaluate(({ title, pick, qty }) => {
  if (title) {
    wf2Start();
    const card = [...document.querySelectorAll('#wf2ContentList .wf2-content-card')].find(c => c.querySelector('.wf2-content-card-title').textContent === title);
    if (!card) return 'not listed';
    card.click();
    wf2ToStep2();
  }
  if (qty) wf2Quantity = qty;
  wf2ToStep3();
  if (wf2Step === 3) { wf2SelectSheet(pick); wf2ToStep4(); }
  const preview = document.getElementById('wf2PreviewContent');
  const seen = { text: preview.innerText, images: preview.querySelectorAll('img').length };
  wf2ExecutePrint();
  wf2ConfirmPrint(true);
  return seen;
}, { title, pick, qty });

for (const [name, look] of Object.entries({
  'picture': { graphics: { left: picture(), right: null } },
  'QR code': { barcode: QR },
  'picture, QR code and border': { graphics: { left: picture(), right: null }, barcode: QR, border: RED }
})) test('printing a style again keeps its ' + name + ', more than once', async () => {
  const page = await open({ sheets: { a: sheet('a') } });
  await printStyled(page, look);
  const first = await printed(page, 1);
  assert.strictEqual(first.pictures + first.qrCodes > 0, true);
  for (const count of [2, 3]) {
    const seen = await again(page, 'Jane', 'a');
    assert.strictEqual(seen.images * 2, first.pictures + first.qrCodes, 'the preview shows them');
    assert.deepStrictEqual(await printed(page, count), first);
  }
  assert.deepStrictEqual(page.errors, []);
});

test('the look of a style survives the cloud', async () => {
  const cloud = new Cloud();
  const page = await open({ sheets: { a: sheet('a') } }, { cloud, user: 'u1' });
  await page.waitForTimeout(500);
  await printStyled(page, { graphics: { left: null, right: picture() }, barcode: QR });
  const first = await printed(page, 1);
  await page.waitForTimeout(500);
  const other = await openDevice(cloud, { user: 'u1' });
  await other.waitForFunction(() => printHistory.length === 1 && sheets.a);
  await again(other, 'Jane', 'a');
  assert.deepStrictEqual(await printed(other, 1), first);
});

test('content linked to a sheet keeps the whole look', async () => {
  const page = await open({ sheets: { a: sheet('a') } });
  await printStyled(page, { graphics: { left: picture(), right: null }, barcode: QR, border: RED });
  const first = await printed(page, 1);
  await page.evaluate(() => { wf1DoLinkContent(); printHistory = []; savePrintHistory(); });
  await again(page, 'Jane', 'a', 2);
  assert.deepStrictEqual(await printed(page, 2), first);
  const saved = await page.evaluate(() => { const t = savedTexts.at(-1); return [t.alignV, deserializeLines(t.text)[0].bold]; });
  assert.deepStrictEqual(saved, ['top', true]);
});

test('a saved list prints its labels again, with the look of its template', async () => {
  const page = await open({
    sheets: { a: sheet('a') },
    history: [{ id: 'old', textName: 'Batch (2)', count: 2, labelType: '5160', timestamp: 5, lines: null }],
    texts: [{ id: 't1', name: 'T', type: 'template', text: 'left,11,default:{name}', barcode: QR, border: RED, graphics: { left: picture(), right: null } }]
  });
  await printList(page, ['Ann', 'Bob', 'Cy'], 't1');
  const first = await printed(page, 1);
  assert.deepStrictEqual(first.texts, ['Ann', 'Bob', 'Cy']);
  assert.deepStrictEqual(await page.evaluate(() => printHistory.map(e => !!e.listId)), [true, false]);
  await page.evaluate(() => { savedTexts = []; saveSavedTexts(); }); // the template may be gone by then
  for (const count of [2, 3]) {
    const seen = await again(page, 'Batch (3)', 'a');
    assert.ok(['Ann', 'Bob', 'Cy'].every(n => seen.text.includes(n)), seen.text);
    assert.deepStrictEqual(await printed(page, count), first);
  }
  assert.deepStrictEqual(page.errors, []);
});

test('a saved list that needs more than one sheet carries on where it stopped', async () => {
  const names = upTo(40).map(i => 'Guest ' + i);
  const page = await open();
  await printList(page, names);
  await printed(page, 1);
  await page.evaluate(({ a, b }) => { sheets = { a, b }; saveSheets(); }, { a: sheet('a', upTo(5)), b: sheet('b') });
  assert.match((await again(page, 'Batch (40) across 2 sheets', 'a')).text, /Only 25 of 40 labels fit here\. After this, you can print the other 15/);
  const one = await printed(page, 2);
  await page.click('text=Print the other 15 labels of the list');
  await again(page, null, 'b');
  const two = await printed(page, 3);
  assert.deepStrictEqual([...one.texts, ...two.texts], names);
  assert.strictEqual(await page.getByText('of the list').count(), 0);
  assert.deepStrictEqual(await page.evaluate(() => [sheets.a.printed.length, sheets.b.printed.length]), [30, 15]);
});

test('blank labels in a saved list survive the cloud', async () => {
  const cloud = new Cloud();
  const page = await open({ sheets: { a: sheet('a') } }, { cloud, user: 'u1' });
  await page.waitForTimeout(500);
  await printList(page, ['Ann', 'Bob', '', '']);
  await page.waitForTimeout(500);
  const other = await openDevice(cloud, { user: 'u1' });
  await other.waitForFunction(() => printHistory.length === 1 && window.savedLists.length === 1 && sheets.a);
  await again(other, 'Batch (4)', 'a');
  assert.deepStrictEqual((await printed(other, 1)).texts, ['Ann', 'Bob', '', '']);
});

test('lists saved by earlier versions are found on the print they came from', async () => {
  const batch = (id, count, timestamp, extra) => ({ id, textName: 'Batch (' + count + ')', count, labelType: '5160', timestamp, ...extra });
  const page = await open({
    sheets: { a: sheet('a') },
    // the old versions put the link on the oldest print
    history: [batch('new', 2, 300), batch('mid', 2, 200), batch('old', 3, 100, { savedListId: 'l1' })],
    lists: [{ id: 'l1', createdAt: 210, labelType: '5160', content: [[{ text: 'Ann', align: 'left', fontSize: 11 }], [{ text: 'Bob', align: 'left', fontSize: 11 }]], template: null }]
  });
  assert.deepStrictEqual(await page.evaluate(() => printHistory.map(e => !!wf2ItemFromHistory(e))), [false, true, false]);
  await again(page, 'Batch (2)', 'a');
  assert.deepStrictEqual((await printed(page, 1)).texts, ['Ann', 'Bob']);
  assert.deepStrictEqual(await page.evaluate(() => printHistory.map(e => !!wf2ItemFromHistory(e))), [true, false, true, false]);
});

test('the quick reprint button works for a saved label', async () => {
  const page = await open({ sheets: { a: sheet('a') }, texts: [{ id: 't1', name: 'Return', text: 'left,11,default:Jane', barcode: QR }] });
  await again(page, 'Return', 'a', 3);
  const first = await printed(page, 1);
  await page.evaluate(() => { wf2Close(); renderQuickActions(); });
  await page.click('.quick-action-item');
  await page.waitForFunction(() => wf2Step === 2);
  assert.match(await page.textContent('#wf2QuantityContent'), /Last time you printed 3/);
  await again(page, null, 'a');
  assert.deepStrictEqual(await printed(page, 2), first);
  assert.deepStrictEqual(page.errors, []);
});

test('quick reprint shows each different label once', async () => {
  const entry = (id, text, extra) => ({ id, textName: text, count: 1, labelType: '5160', timestamp: 1, lines: [{ text, align: 'left', fontSize: 11 }], ...extra });
  const page = await open({ history: [entry('1', 'Jam'), entry('2', 'Honey'), entry('3', 'Jam'), entry('4', 'Batch (9)', { lines: null })] });
  await page.evaluate(() => renderQuickActions());
  assert.deepStrictEqual(await page.locator('.quick-action-title').allTextContents(), ['Jam', 'Honey']);
});

test('a print whose labels were not kept says so instead of printing its name', async () => {
  const page = await open({ sheets: { a: sheet('a') }, history: [
    { id: 'list', textName: 'Batch (9)', count: 9, labelType: '5160', timestamp: 4 },
    { id: 'csv', textName: 'Guests', type: 'batch', count: 9, labelType: '5160', timestamp: 3 },
    { id: 'mixed', textName: 'Jam, Honey', textIds: ['x', 'y'], count: 9, labelType: '5160', timestamp: 2 },
    { id: 'gone', textName: 'Jam', textIds: ['x'], count: 9, labelType: '5160', timestamp: 1 }
  ] });
  for (const [id, message] of Object.entries({ list: /wasn't saved/, csv: /wasn't saved/, mixed: /several different labels/, gone: /wasn't kept/ })) {
    await page.evaluate(id => { document.getElementById('toastContainer').innerHTML = ''; reprintFromHistory(id); }, id);
    assert.match(await page.textContent('#toastContainer'), message);
    assert.strictEqual(await page.evaluate(() => document.getElementById('wf2Wizard').classList.contains('visible')), false);
  }
  assert.strictEqual(await again(page, 'Guests', 'a'), 'not listed');
});

test('a label named "Batch 12 jam" can be printed again', async () => {
  const page = await open({ sheets: { a: sheet('a') }, history: [{ id: '1', textName: 'Batch 12 jam', count: 1, labelType: '5160', timestamp: 1, lines: [{ text: 'Batch 12 jam', align: 'left', fontSize: 11 }] }] });
  await again(page, 'Batch 12 jam', 'a');
  assert.deepStrictEqual((await printed(page, 1)).texts, ['Batch 12 jam']);
});

test('going back from the preview shows the sheets and the quantity', async () => {
  const page = await open({ sheets: { a: sheet('a'), b: sheet('b') }, texts: [{ id: 't1', name: 'Return', text: 'left,11,default:Jane' }] });
  await again(page, 'Return', 'a', 2);
  const steps = await page.evaluate(() => {
    wf2Start();
    document.querySelector('.wf2-quick-btn').click();
    const at = [wf2Step];
    wf2Back(); at.push(document.getElementById('wf2SheetContent').innerText.includes('b'), document.getElementById('wf2SheetNextBtn').disabled);
    wf2Back(); at.push(document.getElementById('wf2QtyValue').textContent);
    return at;
  });
  assert.deepStrictEqual(steps, [4, true, false, '2']);
});

test('pictures in print history stay within their room, and the preview says when one is missing', async () => {
  const page = await open({ sheets: { a: sheet('a') } });
  for (let i = 1; i <= 3; i++) { await printStyled(page, { graphics: { left: picture(150000), right: null } }, 1); await printed(page, i); }
  assert.deepStrictEqual(await page.evaluate(() => printHistory.map(e => pictureSize(e.look) > 0)), [true, true, false]);
  await page.evaluate(() => { wf2Start(); wf2SelectItem('hist_' + printHistory[2].id, 'history'); wf2ToStep2(); wf2ToStep3(); });
  assert.match(await page.textContent('#wf2PreviewContent'), /a picture that wasn't kept/);
});

test('a big picture of a saved label is not stored again in history, but prints again', async () => {
  const page = await open({ sheets: { a: sheet('a') }, texts: [{ id: 't1', name: 'Return', text: 'left,11,default:Jane', graphics: { left: picture(20000), right: null } }] });
  await again(page, 'Return', 'a', 2);
  const first = await printed(page, 1);
  assert.strictEqual(first.pictures, 2);
  assert.ok(await page.evaluate(() => JSON.stringify(printHistory).length < 2000));
  await again(page, 'Return', 'a');
  assert.deepStrictEqual(await printed(page, 2), first);
});

test('a label printed from the Sheets tab can be printed again, even after it is deleted', async () => {
  const page = await open({ sheets: { a: sheet('a', [], { t1: { qty: 2, placement: 'next' } }) }, texts: [{ id: 't1', name: 'Return', text: 'left,11,default:Jane', barcode: QR }] });
  await page.evaluate(() => { window.showConfirm = (m, t, ok, danger, answer) => answer(true); printFromSheet('a'); });
  const first = await printed(page, 1);
  assert.deepStrictEqual([first.texts, first.imagesReady], [['Jane', 'Jane'], true]);
  await page.evaluate(() => { savedTexts = []; saveSavedTexts(); sheets.a.texts = {}; saveSheets(); });
  await again(page, 'Return', 'a');
  assert.deepStrictEqual(await printed(page, 2), first);
});

test('asking the assistant to reprint something selects it', async () => {
  const page = await open({ sheets: { a: sheet('a') }, texts: [{ id: 't1', name: 'Return', text: 'left,11,default:Jane' }] });
  await page.evaluate(() => { window._aiConvWF2Params = { savedContentName: 'return' }; aiConvLaunchWF2(); });
  await page.waitForFunction(() => wf2SelectedItem && wf2SelectedItem.textId === 't1');
});

test('saved lists do not each store the picture of their template', async () => {
  const page = await open({ sheets: { a: sheet('a') }, texts: [{ id: 't1', name: 'T', type: 'template', text: 'left,11,default:{name}', graphics: { left: picture(20000), right: null } }] });
  await printList(page, ['Ann', 'Bob'], 't1');
  const first = await printed(page, 1);
  assert.strictEqual(first.pictures, 2);
  assert.ok(await page.evaluate(() => JSON.stringify(window.savedLists).length < 2000));
  await again(page, 'Batch (2)', 'a');
  assert.deepStrictEqual(await printed(page, 2), first);
});

const back = page => page.click('#wf2Wizard .wizard-back');

test('going back after a reprint on a new sheet does not touch that sheet or the stock again', async () => {
  const page = await open({ texts: [{ id: 't1', name: 'Return', text: 'left,11,default:Jane' }], stock: 5 });
  await again(page, 'Return', '__new__', 20);
  await printed(page, 1);
  const state = () => page.evaluate(() => [inventory['5160'].stock, Object.values(sheets).map(s => s.printed.length), wf2Step]);
  assert.deepStrictEqual(await state(), [4, [20], 5]);
  await page.evaluate(() => wf2ConfirmPrint(false)); // too late to say it failed
  assert.deepStrictEqual(await state(), [4, [20], 5]);
  await back(page);
  assert.deepStrictEqual(await state(), [4, [20], 1]);
  await again(page, 'Return', Object.keys(await page.evaluate(() => sheets))[0], 10);
  await printed(page, 2);
  assert.deepStrictEqual(await state(), [4, [30], 5]);
});

test('after a failed reprint you can try again', async () => {
  const page = await open({ texts: [{ id: 't1', name: 'Return', text: 'left,11,default:Jane' }], sheets: { a: sheet('a') }, stock: 5 });
  for (const [pick, step, leave] of [['a', 4, p => p.click('text=Try again')], ['__new__', 3, p => p.click('text=Try again')], ['__new__', 3, back]]) {
    await page.evaluate(pick => { wf2Start(); wf2SelectItem('saved_t1', 'saved'); wf2ToStep2(); wf2ToStep3(); wf2SelectSheet(pick); wf2ToStep4(); wf2ExecutePrint(); wf2ConfirmPrint(false); }, pick);
    await leave(page);
    assert.deepStrictEqual(await page.evaluate(() => [wf2Step, Object.keys(sheets), inventory['5160'].stock]), [step, ['a'], 5]);
  }
});

test('the rest of a list can be printed later, or after going back', async () => {
  const names = upTo(40).map(i => 'Guest ' + i);
  const page = await open();
  await printList(page, names);
  await printed(page, 1);
  await page.evaluate(({ a, b }) => { sheets = { a, b }; saveSheets(); }, { a: sheet('a', upTo(5)), b: sheet('b') });
  await again(page, 'Batch (40) across 2 sheets', 'a');
  await printed(page, 2);
  await back(page);
  assert.deepStrictEqual(await page.evaluate(() => [wf2Step, wf2Quantity]), [3, 15]);
  await page.evaluate(() => wf2Close()); // comes back another day
  await page.reload();
  await page.evaluate(() => { wf2Start(); wf2SelectItem('hist_' + printHistory[0].id, 'history'); });
  assert.match(await page.textContent('#wf2ContentList .selected'), /40 items, 15 still to print/);
  await page.evaluate(() => wf2ToStep2());
  assert.match(await page.textContent('#wf2QuantityContent'), /The rest of your list: 15 labels/);
  await page.click('text=Print the whole list instead');
  assert.strictEqual(await page.evaluate(() => wf2Quantity), 40);
  await page.evaluate(() => wf2ToStep2());
  await page.evaluate(() => { wf2ToStep3(); wf2SelectSheet('b'); wf2ToStep4(); wf2ExecutePrint(); wf2ConfirmPrint(true); });
  assert.deepStrictEqual((await printed(page, 1)).texts, names.slice(25));
  assert.deepStrictEqual(await page.evaluate(() => printHistory.map(e => wf2ItemFromHistory(e).listDone)), [0, 0, 0]);
});

test('only the labels that printed from the Sheets tab are in history', async () => {
  const text = (id, name) => ({ id, name, text: 'left,11,default:' + name });
  const page = await open({ sheets: { a: sheet('a', [], { j: { qty: 3, placement: 'next' }, h: { qty: 0, placement: 'next' } }) }, texts: [text('j', 'Jam'), text('h', 'Honey')] });
  await page.evaluate(() => { window.showConfirm = (m, t, ok, danger, answer) => answer(true); printFromSheet('a'); });
  await printed(page, 1);
  await again(page, 'Jam', 'a');
  assert.deepStrictEqual((await printed(page, 2)).texts, ['Jam', 'Jam', 'Jam']);
});

test('the preview shows a picture and a QR code on the same side', async () => {
  const page = await open({ sheets: { a: sheet('a') } });
  await printStyled(page, { graphics: { left: null, right: picture() }, barcode: QR }, 1);
  await printed(page, 1);
  assert.strictEqual((await again(page, 'Jane', 'a')).images, 2);
  const out = await printed(page, 2);
  assert.deepStrictEqual([out.pictures, out.qrCodes], [1, 1]);
});

test('a history entry from someone else cannot run code', async () => {
  const bad = '"><img src=x onerror="window.top.__ran=1">';
  const page = await open({ sheets: { a: sheet('a') }, history: [{ id: '1', textName: 'Jam', count: 1, labelType: '5160', timestamp: 1, lines: [{ text: 'Jam', align: 'left', fontSize: 11, color: bad, fillColor: bad }],
    look: { graphics: { left: { data: bad, size: 'M' }, right: { data: bad, size: 'M' } }, border: { ...RED, color: bad }, alignV: bad } }] });
  await again(page, 'Jam', 'a');
  await printed(page, 1);
  await page.waitForTimeout(300);
  assert.strictEqual(await page.evaluate(() => window.__ran), undefined);
});

test('going all the way back in the middle of a list goes on from the last label printed', async () => {
  const names = upTo(40).map(i => 'Guest ' + i);
  const page = await open();
  await printList(page, names);
  await printed(page, 1);
  await page.evaluate(({ a, b, c }) => { sheets = { a, b, c }; saveSheets(); }, { a: sheet('a', upTo(5)), b: sheet('b', upTo(20)), c: sheet('c') });
  await again(page, 'Batch (40) across 2 sheets', 'a');
  const one = await printed(page, 2);
  await page.click('text=Print the other 15 labels of the list');
  await again(page, null, 'b');
  const two = await printed(page, 3);
  for (let i = 0; i < 3; i++) await back(page);
  assert.strictEqual(await page.evaluate(() => wf2Step), 1);
  assert.match(await page.textContent('#wf2ContentList .selected'), /40 items, 5 still to print/);
  assert.strictEqual(await page.getByText('still to print').count(), 1);
  await page.click('#wf2Step1NextBtn');
  await again(page, null, 'c');
  const three = await printed(page, 4);
  assert.deepStrictEqual([...one.texts, ...two.texts, ...three.texts], names);
});

test('another device does not offer the rest of a list that is already printed', async () => {
  const cloud = new Cloud();
  const names = upTo(40).map(i => 'Guest ' + i);
  const page = await open({}, { cloud, user: 'u1' });
  await page.waitForTimeout(500);
  await printList(page, names);
  await printed(page, 1);
  await page.evaluate(({ a, b }) => { sheets = { a, b }; saveSheets(); }, { a: sheet('a', upTo(5)), b: sheet('b') });
  await again(page, 'Batch (40) across 2 sheets', 'a');
  await printed(page, 2);
  await page.waitForTimeout(500);
  const other = await openDevice(cloud, { user: 'u1' });
  await other.waitForFunction(() => printHistory.length === 2 && wf2ItemFromHistory(printHistory[0]).listDone === 25);
  await page.click('text=Print the other 15 labels of the list');
  await again(page, null, 'b');
  await page.waitForTimeout(500);
  await other.reload();
  await other.waitForFunction(() => printHistory.length === 3);
  assert.deepStrictEqual(await other.evaluate(() => printHistory.map(e => wf2ItemFromHistory(e).listDone)), [0, 0, 0]);
});
