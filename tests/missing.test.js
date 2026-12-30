// Finds calls to functions that don't exist, in the scripts and in the page's onclick="..." code.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const LIBRARIES = ['qrcode', 'firebase', 'Tesseract']; // loaded from other sites

// Blank out everything but the scripts, so line numbers still match index.html
function scriptsOnly(html) {
  let out = '', end = 0;
  const blank = s => s.replace(/[^\n]/g, ' ');
  for (const m of html.matchAll(/(<script(?![^>]*\bsrc=)[^>]*>)([\s\S]*?)<\/script>/g)) {
    const start = m.index + m[1].length;
    out += blank(html.slice(end, start)) + m[2];
    end = start + m[2].length;
  }
  return out;
}

// Functions named in onclick="..." and friends, both in the page and in HTML the scripts build
function namesInButtons(html) {
  const names = new Set();
  for (const [, code] of html.matchAll(/\bon[a-z]+=\\?"([^"]*)"/g)) {
    for (const [, name] of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) names.add(name);
  }
  return [...names].filter(name => !['if', 'function'].includes(name));
}

const KNOWN = ts.createSourceFile('libraries.d.ts', LIBRARIES.map(n => `declare var ${n}: any;`).join('\n'), ts.ScriptTarget.Latest, true);

function unknownNames(code) {
  const options = { allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ES2022, lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [] };
  const host = ts.createCompilerHost(options);
  const readFile = host.getSourceFile;
  host.getSourceFile = (name, ...rest) => name === 'app.js' ? ts.createSourceFile(name, code, ts.ScriptTarget.ES2022, true)
    : name === 'libraries.d.ts' ? KNOWN : readFile.call(host, name, ...rest);
  const program = ts.createProgram(['app.js', 'libraries.d.ts'], options, host);
  const file = program.getSourceFile('app.js');
  assert.deepStrictEqual(program.getSyntacticDiagnostics(file).map(d => d.messageText), []);
  return program.getSemanticDiagnostics(file)
    .filter(d => [2304, 2552, 2663, 18004].includes(d.code)) // "Cannot find name"
    .map(d => `${code.slice(d.start, d.start + d.length)} (line ${file.getLineAndCharacterOfPosition(d.start).line + 1})`);
}

test('the scripts only use names that exist', () => {
  assert.deepStrictEqual(unknownNames(scriptsOnly(HTML)), []);
});

test('every button calls a function that exists', () => {
  const names = namesInButtons(HTML);
  assert.ok(names.length > 100, 'found only ' + names.length + ' names');
  assert.deepStrictEqual(unknownNames(scriptsOnly(HTML) + '\n;[' + names.join(', ') + '];')
    .filter(found => names.includes(found.split(' ')[0])), []);
});
