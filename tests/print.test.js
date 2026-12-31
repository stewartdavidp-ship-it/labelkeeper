const { test, after } = require('node:test');
const assert = require('node:assert');
const { Cloud, openDevice, closeBrowser } = require('./harness');

after(closeBrowser);

const QR = { enabled: true, type: 'qr', position: 'right' };
const upTo = n => [...Array(n).keys()];

// Page helpers: walk the real wizard and report what reached the printer
async function open(state = {}) {
  const page = await openDevice(new Cloud());
  await page.evaluate(({ sheets: s, texts, stock }) => {
    sheets = s || {}; saveSheets();
    savedTexts = texts || []; saveSavedTexts();
    if (stock !== undefined) { inventory = { 5160: { stock, lowThreshold: 1 } }; saveInventory(); }
  }, state);
  return page;
}

async function printed(page) {
  await page.waitForFunction(() => window.__prints.length > 0, null, { timeout: 5000 });
  return page.evaluate(() => window.__prints.map(p => {
    const doc = new DOMParser().parseFromString(p.html, 'text/html');
    const labels = [...doc.querySelectorAll('.print-label')];
    return {
      imagesReady: p.imagesReady,
      labels: labels.length,
      qrCodes: doc.querySelectorAll('.print-qr img').length,
      texts: labels.map(l => l.textContent),
      perPage: [...doc.querySelectorAll('.print-sheet')].map(pg => pg.querySelectorAll('.print-label').length),
      // two labels at the same place on the same page would print on top of each other
      stacked: [...doc.querySelectorAll('.print-sheet')].some(pg => {
        const spots = [...pg.querySelectorAll('.print-label')].map(l => l.style.top + l.style.left);
        return new Set(spots).size !== spots.length;
      })
    };
  })[0]);
}

const printCopies = (page, { qty, pick, orientation, savedId }) => page.evaluate(({ qty, pick, orientation, savedId }) => {
  wf1Start();
  wf1LabelType = '5160'; wf1JobType = 'individual'; wf1Quantity = qty;
  wf1ToStep4(); wf1ToStep5();
  if (pick) wf1SelectSheet(pick);
  if (orientation) wf1Orientation = orientation;
  wf1ToStep6();
  wf1PopulateEditorFromLines([{ text: 'Jane Example', align: 'left', fontSize: 11 }]);
  if (savedId) wf1SelectedSavedTextId = savedId;
  wf1ToStep7();
  const preview = document.getElementById('wf1PreviewContent').innerText;
  wf1ExecutePrint();
  return preview;
}, { qty, pick, orientation, savedId });

const printList = (page, { count, pick, templateId, planned }) => page.evaluate(({ count, pick, templateId, planned }) => {
  wf1Start();
  wf1LabelType = '5160'; wf1JobType = 'batch';
  const rows = Array.from({ length: count }, (_, i) => [{ text: 'Guest $$' + (i + 1), align: 'left', fontSize: 11 }]);
  wf1BatchContent = planned ? rows.slice(0, planned) : rows;
  wf1Quantity = wf1BatchContent.length;
  wf1ToStep5();
  if (pick) wf1SelectSheet(pick);
  wf1BatchContent = rows;
  if (templateId) wf1BatchSelectedTemplate = { id: templateId };
  wf1ToStep7();
  const preview = document.getElementById('wf1PreviewContent').innerText;
  wf1ExecutePrint();
  return preview;
}, { count, pick, templateId, planned });

const sheet = (id, used, sheetCount = 1) => ({ id, name: id, labelType: '5160', sheetCount, printed: used, texts: {}, createdAt: 1 });
const usedSpots = page => page.evaluate(() => Object.values(sheets).map(s => s.printed));
const stock = page => page.evaluate(() => inventory['5160'].stock);

test('35 copies of one label print on two new sheets', async () => {
  const page = await open({ stock: 10 });
  const preview = await printCopies(page, { qty: 35 });
  assert.match(preview, /35 labels on 2 sheets/);
  const out = await printed(page);
  assert.deepStrictEqual(out.perPage, [30, 5]);
  assert.ok(out.texts.every(t => t === 'Jane Example'));
  await page.evaluate(() => wf1ConfirmPrint(true));
  assert.strictEqual(await stock(page), 8);
  assert.deepStrictEqual(await usedSpots(page), [upTo(30), upTo(5)]);
  const entry = await page.evaluate(() => printHistory[0]);
  assert.strictEqual(entry.count, 35);
  assert.strictEqual(entry.lines[0].text, 'Jane Example'); // so it can be printed again
  assert.deepStrictEqual(page.errors, []);
});

test('saying the print failed leaves nothing behind', async () => {
  const page = await open({ stock: 10 });
  await printCopies(page, { qty: 35 });
  await page.evaluate(() => wf1ConfirmPrint(false));
  assert.strictEqual(await stock(page), 10);
  assert.deepStrictEqual(await usedSpots(page), []);
});

test('a small job still prints on one sheet', async () => {
  const page = await open({ stock: 10 });
  await printCopies(page, { qty: 5 });
  assert.deepStrictEqual((await printed(page)).perPage, [5]);
  await page.evaluate(() => wf1ConfirmPrint(true));
  assert.strictEqual(await stock(page), 9);
});

test('picking a sheet that is too small carries on to another sheet', async () => {
  const page = await open({ stock: 10, sheets: { small: sheet('small', upTo(27)), other: sheet('other', upTo(2)) } });
  const preview = await printCopies(page, { qty: 10, pick: 'small' });
  assert.match(preview, /"small": 3 labels/);
  assert.match(preview, /"other": 7 labels/);
  assert.deepStrictEqual((await printed(page)).perPage, [3, 7]);
});

test('a group whose first sheet is full prints on the second', async () => {
  const page = await open({ sheets: { pool: sheet('pool', upTo(30), 2) } });
  const preview = await printCopies(page, { qty: 3, pick: 'pool' });
  assert.match(preview, /Load sheet 2 of 2/);
  assert.match(preview, /30 of 60 labels already used/);
  assert.deepStrictEqual((await printed(page)).perPage, [3]);
  await page.evaluate(() => wf1ConfirmPrint(true));
  assert.deepStrictEqual(await usedSpots(page), [upTo(33)]);
});

test('column order works on every sheet of a group', async () => {
  const page = await open({ sheets: { pool: sheet('pool', upTo(30), 2) } });
  await printCopies(page, { qty: 3, pick: 'pool', orientation: 'col2' });
  await page.evaluate(() => wf1ConfirmPrint(true));
  assert.deepStrictEqual((await usedSpots(page))[0].slice(30), [31, 34, 37]);
});

test('a mailing list never stacks labels on a group with used spots', async () => {
  const page = await open({ sheets: { pool: sheet('pool', [...upTo(30), 30, 31], 2) } });
  await printList(page, { count: 4, pick: 'pool' });
  const out = await printed(page);
  assert.strictEqual(out.labels, 4);
  assert.strictEqual(out.stacked, false);
  await page.evaluate(() => wf1ConfirmPrint(true));
  assert.deepStrictEqual(await usedSpots(page), [upTo(36)]);
});

test('a long mailing list prints every row, in order, as typed', async () => {
  const page = await open({ stock: 10 });
  await printList(page, { count: 70 });
  const out = await printed(page);
  assert.deepStrictEqual(out.perPage, [30, 30, 10]);
  assert.deepStrictEqual(out.texts, upTo(70).map(i => 'Guest $$' + (i + 1)));
  await page.evaluate(() => wf1ConfirmPrint(true));
  assert.strictEqual(await stock(page), 7);
});

test('rows added after the sheet was chosen still print', async () => {
  const page = await open({ stock: 10 });
  const preview = await printList(page, { count: 40, planned: 20 });
  assert.match(preview, /40 labels on 2 sheets/);
  assert.strictEqual((await printed(page)).labels, 40);
});

test('a mailing list keeps the QR code of its saved template', async () => {
  const page = await open({ stock: 10, texts: [{ id: 't1', name: 'T', type: 'template', text: 'left,11,default:{name}', barcode: QR }] });
  await printList(page, { count: 35, templateId: 't1' });
  const out = await printed(page);
  assert.strictEqual(out.qrCodes, 35);
  assert.strictEqual(out.imagesReady, true);
});

const reprint = (page, qty, pick) => page.evaluate(({ qty, pick }) => {
  wf2Start();
  wf2SelectItem('saved_t1', 'saved');
  wf2ToStep2();
  wf2Quantity = qty;
  wf2ToStep3();
  if (pick) wf2SelectSheet(pick);
  wf2ToStep4();
  const preview = document.getElementById('wf2PreviewContent').innerText;
  wf2ExecutePrint();
  return preview;
}, { qty, pick });
const saved = [{ id: 't1', name: 'Return', text: 'left,11,default:Jane', barcode: QR }];

test('printing again keeps the QR code', async () => {
  const page = await open({ texts: saved, sheets: { a: sheet('a', []) } });
  await reprint(page, 4, 'a');
  const out = await printed(page);
  assert.strictEqual(out.labels, 4);
  assert.strictEqual(out.qrCodes, 4);
  assert.strictEqual(out.imagesReady, true);
});

test('printing again uses the open sheet of a group', async () => {
  const page = await open({ texts: saved, sheets: { pool: sheet('pool', upTo(30), 2) } });
  assert.match(await reprint(page, 4, 'pool'), /load sheet 2 of 2/);
  assert.strictEqual((await printed(page)).labels, 4);
  await page.evaluate(() => wf2ConfirmPrint(true));
  assert.deepStrictEqual(await usedSpots(page), [upTo(34)]);
});

test('printing 35 again takes two new sheets from stock', async () => {
  const page = await open({ texts: saved, stock: 5 });
  await reprint(page, 35, '__new__');
  assert.deepStrictEqual((await printed(page)).perPage, [30, 5]);
  await page.evaluate(() => wf2ConfirmPrint(true));
  assert.strictEqual(await stock(page), 3);
});

test('the preview says when only some labels fit', async () => {
  const page = await open({ texts: saved, sheets: { a: sheet('a', upTo(28)) } });
  assert.match(await reprint(page, 5, 'a'), /Only 2 of 5 labels fit here/);
  assert.strictEqual((await printed(page)).labels, 2);
});

test('changing your mind about a new sheet does not leave an empty one', async () => {
  const page = await open({ texts: saved, stock: 5, sheets: { a: sheet('a', []) } });
  const ids = await page.evaluate(() => {
    wf2Start(); wf2SelectItem('saved_t1', 'saved'); wf2ToStep2(); wf2Quantity = 3; wf2ToStep3();
    wf2SelectSheet('__new__'); wf2SelectSheet('__new__'); wf2SelectSheet('a');
    return Object.keys(sheets);
  });
  assert.deepStrictEqual(ids, ['a']);
});

const split = (page, mode) => page.evaluate(mode => {
  showSplitDialog('pool');
  document.getElementById('splitName').value = 'Rest';
  document.querySelector('input[name="splitMode"][value="' + mode + '"]').checked = true;
  executeSplit();
  return { open: Object.values(sheets).map(getRemainingCount), pages: Object.values(sheets).map(s => s.sheetCount) };
}, mode);

for (const [name, used] of Object.entries({
  'partly used sheet first': [...upTo(5), ...upTo(30).map(i => i + 30)],
  'partly used sheet last': upTo(35)
})) {
  test('splitting a group keeps the count of open spots: ' + name, async () => {
    const page = await open({ sheets: { pool: sheet('pool', used, 2) } });
    const out = await split(page, 'together');
    assert.deepStrictEqual(out.open, [0, 25]);
    assert.deepStrictEqual(out.pages, [1, 1]);
  });
}

test('a CSV job keeps the QR code of its template', async () => {
  const page = await open({ texts: [{ id: 't1', name: 'T', type: 'template', text: 'left,11,default:{name}', barcode: QR }] });
  await page.evaluate(() => {
    sheets = { j: { id: 'j', name: 'Job #1', labelType: '5160', sheetCount: 1, printed: [], texts: {}, jobId: 'job', jobSheetIndex: 0, jobRowStart: 0, jobRowEnd: 2 } };
    activeJob = { id: 'job', templateId: 't1', name: 'Job', list: [{ name: 'Al' }, { name: 'Bo' }], labelType: '5160', sheetIds: ['j'], printedRowIndices: [] };
    printJobAll();
  });
  const out = await printed(page);
  assert.deepStrictEqual([out.labels, out.qrCodes, out.imagesReady], [2, 2, true]);
});

test('splitting right after printing on a group keeps the used spots', async () => {
  const page = await open({ sheets: { pool: sheet('pool', upTo(32), 2) } });
  await printCopies(page, { qty: 3, pick: 'pool' });
  await printed(page);
  const out = await page.evaluate(() => {
    wf1ConfirmPrint(true);
    document.getElementById('wf1PostSplitSheet').checked = true;
    wf1ProcessPostPrintOptions();
    return Object.values(sheets).map(s => [s.sheetCount, s.printed.length, getRemainingCount(s)]);
  });
  assert.deepStrictEqual(out, [[1, 30, 0], [1, 5, 25]]);
});

test('answering "did it print?" on a CSV job finishes cleanly', async () => {
  const page = await open({ texts: [{ id: 't1', name: 'T', type: 'template', text: 'left,11,default:{name}' }] });
  await page.evaluate(() => {
    sheets = { j: { id: 'j', name: 'Job #1', labelType: '5160', sheetCount: 1, printed: [], texts: {}, jobId: 'job', jobSheetIndex: 0, jobRowStart: 0, jobRowEnd: 2 } };
    activeJob = { id: 'job', templateId: 't1', name: 'Job', list: [{ name: 'Al' }, { name: 'Bo' }], labelType: '5160', sheetIds: ['j'], printedRowIndices: [] };
    printJobAll();
  });
  await page.waitForTimeout(700);
  await page.evaluate(() => closeConfirmModal(true));
  await page.waitForTimeout(100);
  assert.deepStrictEqual(page.errors, []);
  assert.deepStrictEqual(await usedSpots(page), [[0, 1]]);
});

// ---- Borders ----

const RED = { top: true, bottom: true, left: true, right: true, color: '#dc2626' };
const bordered = [{ id: 't1', name: 'Return', text: 'left,11,default:Jane', border: RED }];
const list = [{ id: 't1', name: 'T', type: 'template', text: 'left,11,default:{name}', border: RED }];
const borders = async page => {
  await page.waitForFunction(() => window.__prints.length > 0, null, { timeout: 5000 });
  return page.evaluate(() => {
    const doc = new DOMParser().parseFromString(window.__prints[0].html, 'text/html');
    return [doc.querySelectorAll('.print-label').length,
      [...doc.querySelectorAll('.print-border')].filter(b => b.style.borderTopColor === 'rgb(220, 38, 38)' && b.style.borderLeftColor === 'rgb(220, 38, 38)').length];
  });
};

for (const [name, state, print, count] of [
  ['one label', { texts: bordered, stock: 5 }, page => printCopies(page, { qty: 3, savedId: 't1' }), 3],
  ['copies on several sheets', { texts: bordered, stock: 5 }, page => printCopies(page, { qty: 35, savedId: 't1' }), 35],
  ['a mailing list', { texts: list, stock: 5 }, page => printList(page, { count: 4, templateId: 't1' }), 4],
  ['a long mailing list', { texts: list, stock: 5 }, page => printList(page, { count: 35, templateId: 't1' }), 35],
  ['printing again', { texts: bordered, sheets: { a: sheet('a', []) } }, page => reprint(page, 4, 'a'), 4],
  ['a sheet with content on it', { texts: bordered, sheets: { a: { ...sheet('a', []), texts: { t1: { qty: 5, placement: 'next' } } } } }, page => page.evaluate(() => printFromSheet('a')), 5],
  ['a CSV job', { texts: list }, page => page.evaluate(() => {
    sheets = { j: { id: 'j', name: 'Job #1', labelType: '5160', sheetCount: 1, printed: [], texts: {}, jobId: 'job', jobSheetIndex: 0, jobRowStart: 0, jobRowEnd: 2 } };
    activeJob = { id: 'job', templateId: 't1', name: 'Job', list: [{ name: 'Al' }, { name: 'Bo' }], labelType: '5160', sheetIds: ['j'], printedRowIndices: [] };
    printJobAll();
  }), 2]
]) {
  test('borders print on ' + name, async () => {
    const page = await open(state);
    await print(page);
    assert.deepStrictEqual(await borders(page), [count, count]);
  });
}

test('only the chosen sides print, and no border means no border', async () => {
  const page = await open();
  const out = await page.evaluate(() => {
    const sides = border => {
      const doc = new DOMParser().parseFromString(buildSheetPrintHtml({ labelType: '5160' }, [{ idx: 0, lines: [{ text: 'Jane' }], border }]), 'text/html');
      return [...doc.querySelectorAll('.print-border')].map(b => ['Top', 'Right', 'Bottom', 'Left'].filter(s => b.style['border' + s + 'Style'] === 'solid'));
    };
    const off = { top: false, bottom: false, left: false, right: false, color: '#000000' };
    return [sides({ ...off, top: true, right: true }), sides(off), sides(null)];
  });
  assert.deepStrictEqual(out, [[['Top', 'Right']], [], []]);
});

for (const run of ['buildSheetPrintHtml', 'buildCombinedPrintHtml']) test('on every label size, a border stays on its own label and off the text: ' + run, async () => {
  const page = await open();
  const problems = await page.evaluate(({ RED, run }) => {
    const small = QRCode.toDataURL('x', { size: 60, margin: 4 });
    QRCode.toDataURL = () => small; // full-size QR images are slow to draw, and the layout doesn't depend on them
    const pic = { data: 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2240%22 height=%2240%22/>', size: 'M', widthPct: 20 };
    const looks = {
      plain: {}, picture: { graphics: { left: pic, right: null } }, both: { graphics: { left: pic, right: null }, barcode: { enabled: true, type: 'qr', position: 'right', data: 'https://example.com' } }
    };
    for (const position of ['left', 'right', 'only']) looks['qr ' + position] = { barcode: { enabled: true, type: 'qr', position, data: 'https://example.com' } };
    const draw = html => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'width:816px;height:1056px';
      document.body.appendChild(frame);
      frame.contentDocument.write(html); frame.contentDocument.close();
      const doc = frame.contentDocument;
      const at = sel => [...doc.querySelectorAll(sel)].map(e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
      const qr = doc.querySelector('.print-qr'), line = doc.querySelector('.print-border');
      const out = { crossed: !!(qr && line && !(line.compareDocumentPosition(qr) & 4)), text: at('.print-line'), pictures: at('.print-graphic img'), inside: JSON.stringify(at('.print-line, .print-line *, img')), labels: at('.print-label'), borders: at('.print-border') };
      frame.remove();
      return out;
    };
    const bad = [];
    for (const labelType of Object.keys(LABEL_TYPES)) for (const [name, look] of Object.entries(looks)) {
      const build = window[run];
      const spec = LABEL_TYPES[labelType];
      const item = { idx: spec.cols * spec.rows - 1, lines: [{ text: 'Jane Example', fontSize: 11 }, { text: 'Second line', fontSize: 11 }], alignV: 'center', ...look };
      const sh = { id: 's', name: 'S', labelType, printed: [], sheetCount: 1 };
      const [without, withBorder] = [null, RED].map(border => draw(build(sh, [{ ...item, border }], 's')));
      const where = [build.name, labelType, name].join(' ');
      if (build === buildSheetPrintHtml && without.inside !== withBorder.inside) bad.push(where + ': contents moved');
      const [edge] = withBorder.borders;
      const touches = r => r[0] < edge[0] + 2 || r[1] < edge[1] + 2;
      if (edge && spec.category !== 'round' && spec.category !== 'tent' && [...withBorder.text, ...withBorder.pictures].some(touches)) bad.push(where + ': border touches the contents');
      if (!withBorder.borders.length) bad.push(where + ': no border');
      const [l] = withBorder.labels;
      if (withBorder.crossed) bad.push(where + ': border drawn over the QR code');
      for (const b of withBorder.borders) if (b[0] < l[0] || b[1] < l[1] || b[2] > l[2] || b[3] > l[3]) bad.push(where + ': border outside its label');
    }
    return bad;
  }, { RED, run });
  assert.deepStrictEqual(problems, []);
});

const lastPrint = page => page.evaluate(() => {
  const doc = new DOMParser().parseFromString(window.__prints.at(-1).html, 'text/html');
  return [doc.querySelector('.print-label').textContent, doc.querySelectorAll('.print-label').length, doc.querySelectorAll('.print-border').length];
});
const reprintLast = page => page.evaluate(async () => {
  const n = window.__prints.length;
  wf2Start();
  wf2SelectItem('hist_' + printHistory[0].id, 'history');
  wf2ToStep2(); wf2ToStep3(); wf2SelectSheet('a'); wf2ToStep4();
  const red = document.getElementById('wf2PreviewContent').innerHTML.includes('#dc2626');
  wf2ExecutePrint();
  while (window.__prints.length === n) await new Promise(r => setTimeout(r, 20));
  wf2ConfirmPrint(true);
  return red;
});

test('printing again keeps the border of a style, more than once', async () => {
  const page = await open({ sheets: { a: sheet('a', []) } });
  await page.evaluate(({ RED }) => {
    wf1Start();
    wf1LabelType = '5160'; wf1JobType = 'individual'; wf1Quantity = 2;
    wf1ToStep4(); wf1ToStep5(); wf1SelectSheet('a'); wf1ToStep6();
    wf1PopulateEditorFromLines([{ text: 'Jane', align: 'left', fontSize: 11 }]);
    wf1FeSnapshot = { lines: ['Jane', '', '', ''].map(text => ({ text, align: 'left', fontSize: 11 })), graphics: { left: null, right: null }, border: RED };
    wf1ToStep7(); wf1ExecutePrint(); wf1ConfirmPrint(true);
  }, { RED });
  assert.deepStrictEqual(await borders(page), [2, 2]);
  for (let i = 0; i < 2; i++) {
    assert.strictEqual(await reprintLast(page), true);
    assert.deepStrictEqual(await lastPrint(page), ['Jane', 2, 2]);
  }
  await page.evaluate(() => wf1DoLinkContent());
  assert.deepStrictEqual(await page.evaluate(() => savedTexts.at(-1).border), RED);
  assert.deepStrictEqual(page.errors, []);
});

test('printing again uses the text that was printed, as the preview shows', async () => {
  const page = await open({ texts: bordered, sheets: { a: sheet('a', []) } });
  await printCopies(page, { qty: 1, pick: 'a', savedId: 't1' }); // prints "Jane Example" over saved "Jane"
  await page.waitForFunction(() => window.__prints.length > 0);
  await page.evaluate(() => wf1ConfirmPrint(true));
  await reprintLast(page);
  assert.deepStrictEqual(await lastPrint(page), ['Jane Example', 1, 1]);
});

test('the list preview mentions the border', async () => {
  const page = await open({ texts: [{ ...list[0], barcode: QR }], stock: 5 });
  await printList(page, { count: 2, templateId: 't1' });
  assert.match(await page.textContent('#wf1PreviewContent'), /template's QR code and border\./);
});

// Presses the real Print button on the Sheets tab. The picture comes from the web and takes `delay` ms, or never arrives.
async function printFromSheetsTab(delay) {
  const page = await open({
    sheets: { a: { ...sheet('a', []), texts: { t1: { qty: 2, placement: 'next' } } } },
    texts: [{ id: 't1', name: 'Jam', text: 'left,11,default:Jam', barcode: QR, graphics: { left: { data: 'http://pictures.test/logo.svg', size: 'M' }, right: null } }]
  });
  await page.route('http://pictures.test/**', async route => {
    if (delay === undefined) return; // never answers
    await new Promise(r => setTimeout(r, delay));
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>' });
  });
  await page.evaluate(() => {
    switchTab('sheets');
    selectSheet('a');
    document.querySelector('.sheet-print-btn').click();
  });
  return page;
}

test('printing from the Sheets tab waits for pictures and QR codes', async () => {
  const page = await printFromSheetsTab(600);
  const out = await printed(page);
  assert.deepStrictEqual([out.labels, out.qrCodes, out.imagesReady], [2, 2, true]);
  await page.click('#confirmModalOkBtn');
  await page.waitForTimeout(3200); // past the longest wait: it must not print a second time
  assert.strictEqual(await page.evaluate(() => window.__prints.length), 1);
  assert.deepStrictEqual(await usedSpots(page), [[0, 1]]);
  assert.deepStrictEqual(page.errors, []);
});

test('printing from the Sheets tab goes ahead without a picture that never loads', async () => {
  const page = await printFromSheetsTab();
  const out = await printed(page);
  assert.deepStrictEqual([out.labels, out.qrCodes, out.imagesReady], [2, 2, false]);
  assert.deepStrictEqual(page.errors, []);
});
