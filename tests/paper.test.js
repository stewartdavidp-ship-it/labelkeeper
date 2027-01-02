const { test, after } = require('node:test');
const assert = require('node:assert');
const { Cloud, openDevice, closeBrowser } = require('./harness');

after(closeBrowser);

const SPECIAL = ['serif', 'mono', 'script', 'elegant', 'handwritten', 'formal', 'display', 'fun', 'bold'];
const FAMILIES = ['Merriweather', 'JetBrains Mono', 'Dancing Script', 'Playfair Display', 'Caveat', 'Cormorant Garamond', 'Oswald', 'Pacifico', 'Lobster'];
// Stands in for the real fonts: any font of this computer, under the special names
const face = src => FAMILIES.map(f => `@font-face { font-family: '${f}'; src: ${src}; }`).join('\n');
const FONTS = face('local("Arial"), local("Liberation Sans"), local("DejaVu Sans")');

// Prints through the real wizard
const print = (page, { type = '5160', qty = 1, fonts = [], text = 'Jane', back }) => page.evaluate(({ type, qty, fonts, text, back }) => {
  window.__prints = [];
  wf1Start();
  wf1LabelType = type; wf1JobType = 'individual'; wf1Quantity = qty;
  wf1ToStep4(); wf1ToStep5(); wf1ToStep6();
  const lines = (fonts.length ? fonts : ['default']).map(fontFamily => ({ text: text + (fonts.length > 1 ? ' ' + fontFamily : ''), align: 'left', fontSize: 11, fontFamily }));
  wf1PopulateEditorFromLines(lines);
  if (fonts.length) wf1FeSnapshot = { lines, alignV: 'top' }; // fonts are chosen in the full editor
  wf1ToStep7();
  if (back) wf1PrintBackLabelFirst(); else wf1ExecutePrint();
}, { type, qty, fonts, text, back });

async function printed(page) {
  await page.waitForFunction(() => window.__prints.length > 0, null, { timeout: 6000 });
  return page.evaluate(() => window.__prints[0]);
}

// The size of each page, in inches, as a printer gets it
async function pages(page, html) {
  const paper = await page.context().newPage();
  await paper.setContent(html);
  const pdf = (await paper.pdf({ preferCSSPageSize: true })).toString('latin1');
  await paper.close();
  return [...pdf.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map(m => Math.round(m[1] / 7.2) / 10 + 'x' + Math.round(m[2] / 7.2) / 10);
}

const toasts = page => page.textContent('#toastContainer');

test('the special fonts are loaded in the print page before it prints', async () => {
  const page = await openDevice(new Cloud(), { fonts: FONTS });
  for (let i = 0; i < 9; i += 3) {
    await print(page, { fonts: SPECIAL.slice(i, i + 3) });
    assert.deepStrictEqual((await printed(page)).fonts.sort(), FAMILIES.slice(i, i + 3).sort());
  }
  assert.doesNotMatch(await toasts(page), /font/);
  assert.deepStrictEqual(page.errors, []);
});

test('so they are with an ID label on the back, and only the ones used', async () => {
  const page = await openDevice(new Cloud(), { fonts: FONTS });
  await print(page, { fonts: ['fun', 'default'], back: true });
  assert.deepStrictEqual((await printed(page)).fonts, ['Pacifico']);
});

test('a label without special fonts prints at once and asks for no fonts', async () => {
  const page = await openDevice(new Cloud(), { fonts: FONTS });
  await print(page, {});
  const now = await page.evaluate(() => window.__prints);
  assert.strictEqual(now.length, 1);
  assert.doesNotMatch(now[0].html, /<link/);
});

test('without the fonts it still prints, and says so', async () => {
  for (const fonts of [null, face('url(https://fonts.gstatic.com/broken.woff2)')]) {
    const page = await openDevice(new Cloud(), { fonts });
    await print(page, { fonts: ['fun'] });
    assert.match((await printed(page)).html, /Jane/);
    assert.match(await toasts(page), /font on this label couldn't be loaded/);
  }
});

test('text the font has no letters for prints without a warning', async () => {
  const page = await openDevice(new Cloud(), { fonts: FONTS.replaceAll('; }', '; unicode-range: U+0-FF; }') });
  await print(page, { fonts: ['fun'], text: '生日快乐' });
  assert.match((await printed(page)).html, /生日快乐/);
  assert.doesNotMatch(await toasts(page), /font/);
});

test('4×6 shipping labels print on 4×6 paper, one page each', async () => {
  const page = await openDevice(new Cloud());
  await print(page, { type: '4x6-fullbleed' });
  assert.deepStrictEqual(await pages(page, (await printed(page)).html), ['4x6']);
  await page.evaluate(() => { settings.printOffsetTop = 0.1; settings.printOffsetLeft = 0.1; });
  await print(page, { type: '4x6-fullbleed', qty: 3 });
  assert.deepStrictEqual(await pages(page, (await printed(page)).html), ['4x6', '4x6', '4x6']);
});

test('the ID label of a 4×6 label is on 4×6 paper too', async () => {
  const page = await openDevice(new Cloud());
  await print(page, { type: '4x6-fullbleed', back: true });
  assert.deepStrictEqual(await pages(page, (await printed(page)).html), ['4x6', '4x6']);
  await page.evaluate(() => { window.__prints = []; printSheetLabel(Object.keys(sheets)[0]); });
  assert.deepStrictEqual(await pages(page, (await printed(page)).html), ['4x6']);
});

test('every other label type still prints on letter paper', async () => {
  const page = await openDevice(new Cloud());
  const types = await page.evaluate(() => TYPE_ORDER.filter(t => t !== '4x6-fullbleed'));
  assert.strictEqual(types.length, 13);
  for (const type of types) {
    await print(page, { type });
    assert.deepStrictEqual(await pages(page, (await printed(page)).html), ['8.5x11'], type);
  }
});
