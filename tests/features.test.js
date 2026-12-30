// Features that once stopped with an error because they called something that wasn't there.
const { test, after } = require('node:test');
const assert = require('node:assert');
const { Cloud, openDevice, closeBrowser } = require('./harness');

after(closeBrowser);

const QR = { enabled: true, type: 'qr', position: 'right' };
const BORDER = { top: true, bottom: true, left: true, right: true, color: '#dc2626' };
const lines = n => Array.from({ length: n }, (_, i) => 'Person ' + (i + 1));

const open = stored => openDevice(new Cloud(), { storage: stored });
const visible = (page, id) => page.evaluate(id => document.getElementById(id).classList.contains('visible'), id);
const editorLines = (page, prefix) => page.evaluate(p => [1, 2, 3, 4].map(i => document.getElementById(p + i).value), prefix);
const contents = page => page.evaluate(() => getTexts().map(t => deserializeLines(t.text).map(l => l.text)));

// ---- CSV print jobs ----

const startJob = async (page, rows) => {
  await page.evaluate(rows => {
    showBatchImportModal('__builtin_classroom');
    const csv = 'student_name,room\n' + Array.from({ length: rows }, (_, i) => `Student ${i + 1},7`).join('\n');
    processBatchFile(new File([csv], 'class.csv'));
  }, rows);
  await page.click('#batchCreateBtn');
};
const stock = page => page.evaluate(() => JSON.parse(localStorage.getItem('avery_inventory'))['5160'].stock);
const tracked = stock => ({ avery_inventory: { 5160: { stock, lowThreshold: 1 } } });

const answer = (page, yes) => page.evaluate(yes => { window.showConfirmDialog = async () => yes; }, yes);

test('a CSV print job saves, takes its sheets from stock and prints', async () => {
  const page = await open(tracked(10));
  await answer(page, true);
  await startJob(page, 35);
  assert.strictEqual(await visible(page, 'batchImportModal'), false);
  assert.strictEqual(await stock(page), 8);
  await page.reload();
  assert.strictEqual(await page.evaluate(() => activeJob.sheetIds.filter(id => sheets[id]).length), 2);

  await answer(page, true);
  await page.click('[data-tab="sheets"]');
  await page.click('.job-banner >> text=Print All');
  await page.waitForFunction(() => window.__prints.length > 0);
  const texts = await page.evaluate(() => [...new DOMParser().parseFromString(window.__prints[0].html, 'text/html').querySelectorAll('.print-label')].map(l => l.textContent));
  assert.strictEqual(texts.length, 35);
  assert.match(texts[34], /Student 35/);
  await page.waitForFunction(() => document.getElementById('jobCompleteModal').classList.contains('visible'));
  await page.click('#jobCompleteModal >> text=Done');
  assert.strictEqual(await stock(page), 8);
  assert.deepStrictEqual(page.errors, []);
});

test('cancelling a job puts back only what it took', async () => {
  const page = await open(tracked(1));
  await answer(page, true);
  await startJob(page, 35);
  assert.strictEqual(await stock(page), 0);
  await page.evaluate(() => cancelJob());
  assert.strictEqual(await stock(page), 1);
  assert.deepStrictEqual(page.errors, []);
});

test('cancelling a job keeps printed sheets out of stock', async () => {
  const page = await open(tracked(10));
  await answer(page, true);
  await startJob(page, 35);
  await page.evaluate(() => { sheets[activeJob.sheetIds[0]].printed = [0, 1]; return cancelJob(); });
  assert.strictEqual(await stock(page), 9);
});

test('a CSV print job works without stock tracking', async () => {
  const page = await open();
  await answer(page, true);
  await startJob(page, 5);
  assert.strictEqual(await page.evaluate(() => activeJob.sheetIds.length), 1);
  await page.evaluate(() => cancelJob());
  assert.deepStrictEqual(await page.evaluate(() => [inventory, sheets]), [{}, {}]);
  assert.deepStrictEqual(page.errors, []);
});

// ---- Paste and scan ----

const copy = (page, text) => page.evaluate(text => {
  Object.defineProperty(navigator, 'clipboard', { value: { read: async () => [], readText: async () => text }, configurable: true });
}, text);
const scan = (page, rows) => page.evaluate(rows => {
  openOcrModal();
  ocrResults = rows.map(text => ({ text, confidence: 90 }));
  renderOcrResults();
}, rows).then(() => page.click('#ocrConfirmBtn'));
const openEditor = page => page.evaluate(() => openFullEditor(null, false));
const openWizardEditor = page => page.evaluate(() => {
  wf1Start(); wf1LabelType = '5160'; wf1JobType = 'individual'; wf1Quantity = 1;
  wf1ToStep4(); wf1ToStep5(); wf1ToStep6();
});

test('pasting 9 lines imports 9 labels', async () => {
  const page = await open();
  await openEditor(page);
  await copy(page, lines(9).join('\n'));
  await page.click('#fePasteToggle');
  await page.fill('#importBaseName', 'Guest');
  await page.click('#importExecuteBtn');
  assert.strictEqual(await visible(page, 'importTextModal'), false);
  await page.reload();
  assert.deepStrictEqual(await contents(page), lines(9).map(l => [l]));
  assert.strictEqual(await page.evaluate(() => getTexts()[8].name), 'Guest 9');
  assert.deepStrictEqual(page.errors, []);
});

test('scanning 9 lines imports 9 labels and can put them on a sheet', async () => {
  const page = await open({ avery_sheets_v6: { a: { id: 'a', name: 'a', labelType: '5160', sheetCount: 1, printed: [], texts: {} } } });
  await openEditor(page);
  await scan(page, lines(9));
  await page.selectOption('#importSheetAssign', 'a');
  await page.click('#importExecuteBtn');
  assert.strictEqual((await contents(page)).length, 9);
  assert.strictEqual(await page.evaluate(() => Object.keys(sheets.a.texts).length), 9);
  assert.deepStrictEqual(page.errors, []);
});

test('a scan goes to the full editor when that is what is open', async () => {
  const page = await open();
  await openEditor(page);
  await scan(page, ['Jane Example', '1 Main St']);
  assert.deepStrictEqual(await editorLines(page, 'feLine'), ['Jane Example', '1 Main St', '', '']);
  assert.match(await page.textContent('#fePreviewLabel'), /Jane Example.*1 Main St/);

  await scan(page, lines(6)); // 5 to 7 lines: choose which go where
  await page.click('text=Auto-fill top 4');
  await page.click('text=Use Mapped Lines');
  assert.deepStrictEqual(await editorLines(page, 'feLine'), lines(4));
  assert.match(await page.textContent('#fePreviewLabel'), /Person 4/);
  assert.deepStrictEqual(page.errors, []);
});

test('a scan goes to the wizard when that is what is open', async () => {
  const page = await open();
  await openWizardEditor(page);
  await scan(page, ['Jane Example']);
  assert.deepStrictEqual(await editorLines(page, 'wf1Line'), ['Jane Example', '', '', '']);
  assert.deepStrictEqual(page.errors, []);
});

test('Clear empties the preview too', async () => {
  const page = await open();
  await openEditor(page);
  await page.evaluate(() => { document.getElementById('feLine1').value = 'Jane'; document.getElementById('feLine2').value = 'Main St'; updateFullEditorPreview(); });
  await page.click('#feClearToggle');
  assert.deepStrictEqual(await editorLines(page, 'feLine'), ['', '', '', '']);
  assert.match(await page.textContent('#fePreviewLabel'), /Type above to preview/);

  await page.fill('#feLine1', 'Jane');
  await page.fill('#feLine2', 'Main St'); // the line you were typing in is the only one cleared
  await page.click('#feClearToggle');
  assert.strictEqual((await page.textContent('#fePreviewLabel')).trim(), 'Jane');
  assert.deepStrictEqual(page.errors, []);
});

// ---- AI labels ----

test('accepting several AI labels saves each one', async () => {
  const page = await open();
  await page.evaluate(() => {
    showAIPreviewModal({ understanding: 'Three jars', suggestedType: '5160', labels: [
      { lines: ['center,14:Sugar', 'left,11,#dc2626:Best by __'] }, { lines: ['center,14:Flour'] }, { lines: ['', null] }, { lines: ['Salt'] }
    ] }, 'jars', 'custom');
  });
  await page.evaluate(() => acceptAIPreview());
  assert.strictEqual(await visible(page, 'aiPreviewModal'), false);
  assert.match(await page.textContent('#panel-saved.active'), /Content \(3\)/);
  await page.reload();
  assert.deepStrictEqual(await contents(page), [['Sugar', 'Best by __'], ['Flour'], ['Salt']]);
  const second = await page.evaluate(() => deserializeLines(getTexts()[0].text)[1]);
  assert.strictEqual(second.color, '#dc2626');
  assert.strictEqual(await page.evaluate(() => getTexts()[1].name), 'Flour');
  assert.deepStrictEqual(page.errors, []);
});

// ---- Templates from the mailing list ----

// The way most people get there: pick the choice, then Next
const loadList = async (page, rows = 'Ana,Chef\nBen,Host') => {
  await page.click('text=Print Something New');
  await page.evaluate(() => { wf1SelectType('5160'); wf1ToStep3(); });
  await page.click('text=Different content on each label');
  await page.click('#wf1Step3Actions >> text=Next');
  await page.click('#wf1Step4Actions >> text=Next');
  await page.click('text=Create new sheet');
  await page.evaluate(() => wf1ToStep6());
  await page.fill('#wf1ContentArea textarea', 'name,title\n' + rows);
  await page.click('text=Parse pasted data');
};
const templateButtons = '#wf1ContentArea .wf1-template-edit-btn';

test('customizing a template saves it and carries on with the list', async () => {
  const page = await open();
  await loadList(page);
  await page.click(templateButtons + ' >> nth=1'); // Name Tag
  assert.strictEqual(await visible(page, 'fullEditorOverlay'), true);
  assert.deepStrictEqual(await editorLines(page, 'feLine'), ['{name}', '{title}', '', '']);
  assert.strictEqual(await page.evaluate(() => feLines[0].align + feLines[0].fontSize), 'center14'); // as the built-in one looks
  await page.fill('#feLine2', 'Role: {title}');
  await page.fill('#feLine3', 'Welcome');
  await page.click('#feBorderAll');
  await page.click('.fe-actions .fe-btn-primary');

  assert.strictEqual(await visible(page, 'fullEditorOverlay'), false);
  assert.strictEqual(await visible(page, 'wf1Wizard'), true);
  await page.click('text=Preview labels');
  await page.evaluate(() => { wf1ToStep7(); wf1ExecutePrint(); });
  await page.waitForFunction(() => window.__prints.length > 0);
  const out = await page.evaluate(() => [...new DOMParser().parseFromString(window.__prints[0].html, 'text/html').querySelectorAll('.print-label')]
    .map(l => l.textContent));
  assert.deepStrictEqual(out, ['AnaRole: ChefWelcome', 'BenRole: HostWelcome']);
  assert.strictEqual(await page.evaluate(() => wf1ResolveLabels()[1].border.top), true);
  assert.deepStrictEqual(await page.evaluate(() => getTemplates().at(-1).tokens), ['name', 'title']);
  assert.deepStrictEqual(page.errors, []);
});

test('closing the template editor goes back to the choice of templates', async () => {
  const page = await open();
  await loadList(page);
  await page.click('text=Create new template');
  assert.deepStrictEqual(await editorLines(page, 'feLine'), ['{field1}', '{field2}', '', '']);
  await page.keyboard.press('Escape'); // must not close the wizard behind the editor
  await page.click('.full-editor-back');
  assert.strictEqual(await visible(page, 'wf1Wizard'), true);
  assert.match(await page.textContent('#wf1ContentArea'), /2 rows loaded[\s\S]*Batch Template/);

  // later edits elsewhere have nothing to do with the list
  await page.evaluate(() => wf1Close());
  await page.evaluate(() => openFullEditor(getTemplates().at(-1).id, true));
  await page.fill('#feLine1', '{first}');
  await page.click('.fe-actions .fe-btn-primary');
  assert.strictEqual(await visible(page, 'wf1Wizard'), false);
  assert.deepStrictEqual(await page.evaluate(() => getTemplates().at(-1).tokens), ['first', 'field2']);
  assert.deepStrictEqual(page.errors, []);
});

test('the best matching template is marked, and choosing is left to you', async () => {
  const page = await open();
  await loadList(page);
  await page.waitForTimeout(700);
  assert.match(await page.textContent('.wf1-batch-template-item.selected'), /Name Tag/);
  await page.click('.wf1-batch-template-item >> nth=0');
  await page.click('text=Change template');
  assert.match(await page.textContent('#wf1ContentQuestion'), /Choose a template/);
  assert.deepStrictEqual(page.errors, []);
});

test('a list pasted after picking a sheet prints every row', async () => {
  const page = await open(tracked(5));
  await loadList(page, lines(35).map(l => l + ',Guest').join('\n'));
  await page.click('.wf1-batch-template-item >> nth=1');
  await page.click('text=Preview labels');
  await page.evaluate(() => { wf1ToStep7(); wf1ExecutePrint(); });
  await page.waitForFunction(() => window.__prints.length > 0);
  assert.strictEqual(await page.evaluate(() => window.__prints[0].html.split('class="print-label').length - 1), 35);
  await page.evaluate(() => wf1ConfirmPrint(true));
  assert.strictEqual(await stock(page), 3);
  assert.deepStrictEqual(page.errors, []);
});

test('after one mailing list, the next print job starts normally', async () => {
  const page = await open(tracked(5));
  for (const job of ['first', 'second']) {
    await page.click('text=Print Something New');
    await page.evaluate(() => { wf1SelectType('5160'); wf1ToStep3(); });
    await page.dblclick('text=Different content on each label'); // goes straight to the upload
    await page.click('text=Paste from clipboard');
    await page.fill('#wf1BatchPasteText', 'name,title\nAna,Chef');
    await page.click('text=Process Data');
    assert.match(await page.textContent('#wf1Step3List'), /Use 1 new sheet from stock/, job);
    await page.evaluate(() => wf1Close());
  }
  await page.click('text=Print Something New');
  await page.evaluate(() => { wf1SelectType('5160'); wf1ToStep3(); });
  assert.strictEqual((await page.textContent('#wf1Step3Question')), 'What kind of print job?');
  await page.click('text=Same content on every label');
  assert.strictEqual(await page.isVisible('#wf1QtyRow'), true);
  await page.click('#wf1Step3Actions >> text=Next');
  assert.strictEqual(await page.isVisible('#wf1Step4'), true);
  assert.deepStrictEqual(page.errors, []);
});

// ---- Wizard to full editor ----

test('a saved label keeps its border, QR code and styles on the way to the full editor and back', async () => {
  const page = await open();
  await page.evaluate(({ QR, BORDER }) => {
    createSavedText('Fancy', [
      { text: 'Jane: Example', align: 'center', fontSize: 14, bold: true, color: '#2563eb' },
      { text: '1 Main St', align: 'right', fontSize: 9 }
    ], { border: BORDER, barcode: QR, alignV: 'top' });
  }, { QR, BORDER });
  await openWizardEditor(page);
  await page.evaluate(() => wf1LoadSaved(getTexts()[0].id));

  for (const trip of [1, 2]) { // the second trip starts from what the first one brought back
    await page.evaluate(() => wf1UseFullEditor());
    const editor = await page.evaluate(() => ({ lines: feLines.slice(0, 2), feBorder, feCurrentBarcode, feAlignV, size: document.getElementById('feSize1').textContent }));
    assert.deepStrictEqual(await editorLines(page, 'feLine'), ['Jane: Example', '1 Main St', '', ''], 'trip ' + trip);
    assert.deepStrictEqual([editor.lines[0].bold, editor.lines[0].color, editor.lines[0].align, editor.size], [true, '#2563eb', 'center', '14']);
    assert.strictEqual(editor.lines[1].align, 'right');
    assert.deepStrictEqual(editor.feBorder, BORDER);
    assert.deepStrictEqual(editor.feCurrentBarcode, QR);
    assert.strictEqual(editor.feAlignV, 'top');
    await page.click('#feBackToWizardBtn');
  }
  await page.evaluate(() => { wf1ToStep7(); wf1ExecutePrint(); });
  await page.waitForFunction(() => window.__prints.length > 0);
  const html = await page.evaluate(() => window.__prints[0].html);
  assert.match(html, /print-qr/);
  assert.deepStrictEqual(await page.evaluate(() => wf1ResolveLabel().border), BORDER);
  assert.match(html, /font-weight:\s*bold/);
  assert.deepStrictEqual(page.errors, []);
});

const PICTURE = name => ({ left: { data: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" id="' + name + '"/>'), size: 'M' }, right: null });
const saveLabel = (page, name) => page.evaluate(({ name, graphics }) =>
  createSavedText(name, [{ text: name, align: 'left', fontSize: 11 }], { graphics }), { name, graphics: PICTURE(name) });
const printOne = async page => {
  await page.evaluate(() => { wf1ToStep7(); wf1ExecutePrint(); });
  await page.waitForFunction(() => window.__prints.length > 0);
  return page.evaluate(() => {
    const label = new DOMParser().parseFromString(window.__prints[0].html, 'text/html').querySelector('.print-label');
    return [label.textContent, label.querySelector('img')?.getAttribute('src')];
  });
};

test('loading a second saved label brings its own picture', async () => {
  const page = await open();
  const [a, b] = [await saveLabel(page, 'A'), await saveLabel(page, 'B')];
  await openWizardEditor(page);
  await page.evaluate(id => { wf1LoadSaved(id); wf1UseFullEditor(); closeFullEditorToWizard(); }, a);
  await page.evaluate(id => { wf1LoadSaved(id); wf1UseFullEditor(); }, b);
  assert.strictEqual(await page.evaluate(() => feGraphics.left.data), PICTURE('B').left.data);
  await page.evaluate(() => closeFullEditorToWizard());
  assert.deepStrictEqual(await printOne(page), ['B', PICTURE('B').left.data]);
});

test('changes typed over a saved label are what prints', async () => {
  const page = await open();
  const id = await saveLabel(page, 'A');
  await openWizardEditor(page);
  await page.evaluate(id => wf1LoadSaved(id), id);
  await page.fill('#wf1Line1', 'Edited');
  assert.deepStrictEqual(await printOne(page), ['Edited', PICTURE('A').left.data]);
  assert.deepStrictEqual(await contents(page), [['A']]); // the saved one is untouched
});

test('a new list job never starts with the last list', async () => {
  const page = await open(tracked(5));
  await loadList(page);
  await page.evaluate(() => wf1Close());
  await page.click('text=Print Something New');
  await page.evaluate(() => { wf1SelectType('5160'); wf1ToStep3(); });
  await page.click('text=Different content on each label');
  await page.click('#wf1Step3Actions >> text=Next');
  assert.match(await page.textContent('#wf1FeasibilityContent'), /import a list next/);
  await page.click('#wf1Step4Actions >> text=Next');
  await page.click('text=Create new sheet');
  await page.evaluate(() => wf1ToStep6());
  assert.match(await page.textContent('#wf1ContentQuestion'), /Import your list/);
});

test('going back from a list to one design forgets the list', async () => {
  const mine = { id: 'mine', name: 'Mine', labelType: '5160', sheetCount: 3, printed: [], texts: {} };
  const page = await open({ ...tracked(5), avery_sheets_v6: { mine } });
  await page.click('text=Print Something New');
  await page.evaluate(() => { wf1SelectType('5160'); wf1ToStep3(); });
  await page.dblclick('text=Different content on each label');
  await page.click('text=Paste from clipboard');
  await page.fill('#wf1BatchPasteText', 'name\n' + lines(35).join('\n'));
  await page.click('text=Process Data');
  await page.click('#wf1Step3Actions >> text=Next');
  assert.match(await page.textContent('#wf1FeasibilityContent'), /You need 35 labels/);
  await page.evaluate(() => { wf1Back(); wf1SelectPlanOption('newPlusExisting'); wf1ToStep3(); wf1SetJobType('individual'); });
  assert.strictEqual(await page.textContent('#wf1QtyValue'), '1');
  await page.evaluate(() => { wf1ToStep4(); wf1ToStep5(); wf1SelectSheet('mine'); wf1ToStep6(); });
  await page.fill('#wf1Line1', 'Jane');
  await page.evaluate(() => wf1ToStep7());
  assert.match(await page.textContent('#wf1PreviewContent'), /Printing 1 label on Mine/);
  assert.deepStrictEqual(page.errors, []);
});

test('a template for round labels does not turn off pictures for other labels', async () => {
  const page = await open();
  await page.evaluate(() => {
    wf1LabelType = '8293';
    openFullEditorForTemplate(createSavedText('Round', [{ text: '{name}', align: 'center', fontSize: 11 }], { isTemplate: true }));
  });
  assert.strictEqual(await page.inputValue('#fePreviewType'), '8293');
  await page.click('.full-editor-back');
  await openEditor(page);
  assert.strictEqual(await page.inputValue('#fePreviewType'), '5160');
  assert.match(await page.textContent('#feGraphicLeftContent'), /Add Graphic/);
});

test('a template stored as plain text is filled in for CSV jobs', async () => {
  const page = await open();
  const filled = await page.evaluate(() => deserializeLines(applyTemplate({ text: '{name}\n{city}, {state}\ncenter,14:{title}' },
    { name: 'Suite: Ana', city: 'Amherst', state: 'NH', title: 'Chef' })).map(l => [l.text, l.fontSize]));
  assert.deepStrictEqual(filled, [['Suite: Ana', 11], ['Amherst, NH', 11], ['Chef', 14]]);
});

test('cancelling the full editor ends the trip from the wizard', async () => {
  const page = await open();
  const id = await saveLabel(page, 'A');
  await openWizardEditor(page);
  await page.evaluate(() => { wf1UseFullEditor(); return closeFullEditor(); });
  await page.evaluate(id => openFullEditor(id, false), id);
  await page.click('.fe-actions .fe-btn-primary');
  assert.strictEqual(await visible(page, 'wf1Wizard'), false);
});
