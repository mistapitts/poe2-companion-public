const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('./helpers/isolated-env');

function loadMarkdownRenderer() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'app.js'), 'utf8');
  const escMatch = src.match(/function escapeHtml\([\s\S]*?\n\}/);
  const mdMatch = src.match(/function renderCleanMarkdown\([\s\S]*?\n\}/);
  assert.ok(escMatch && mdMatch, 'escapeHtml and renderCleanMarkdown must exist in overlay/renderer/app.js');
  const sandbox = {};
  vm.runInNewContext(`${escMatch[0]}\n${mdMatch[0]}\nglobalThis.renderCleanMarkdown = renderCleanMarkdown;`, sandbox);
  return sandbox.renderCleanMarkdown;
}

test('renderCleanMarkdown formats headings, numbered steps, bullets, inline bold/code, and escapes HTML safely', () => {
  const render = loadMarkdownRenderer();
  const sample = [
    'Keep **Lightning Spear** as your core skill.',
    '',
    '### Immediate Steps',
    '1. Cap **Lightning Resistance** via gear.',
    '2. Grab `Projected Mirage` once Spirit allows.',
    '',
    '- Watch **Sniper\'s Mark** on bosses.',
    '- Test `Grab Current Clip` during boss fights.',
    '',
    '<script>alert("xss")</script>',
  ].join('\n');

  const html = render(sample);
  assert.match(html, /<p class="md-p">Keep <strong>Lightning Spear<\/strong> as your core skill\.<\/p>/);
  assert.match(html, /<div class="md-heading">Immediate Steps<\/div>/);
  assert.match(html, /<ol class="md-list md-ol"><li>Cap <strong>Lightning Resistance<\/strong> via gear\.<\/li><li>Grab <code class="md-code">Projected Mirage<\/code> once Spirit allows\.<\/li><\/ol>/);
  assert.match(html, /<ul class="md-list"><li>Watch <strong>Sniper's Mark<\/strong> on bosses\.<\/li><li>Test <code class="md-code">Grab Current Clip<\/code> during boss fights\.<\/li><\/ul>/);
  assert.ok(!html.includes('<script>'), 'raw HTML tags must be escaped');
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
});

test('renderCleanMarkdown also breaks inline dense numbered sections and bold bullets without breaking version numbers', () => {
  const render = loadMarkdownRenderer();
  const inlineWall = 'Intro for Patch 1.0.0 campaign. 1. **Next Point** Check res: - **If dying:** take res. - **If safe:** take damage. 2. **Patch 1.0.0 Notes** Keep spear.';
  const html = render(inlineWall);
  assert.match(html, /Patch 1\.0\.0 campaign\./);
  assert.match(html, /<ol class="md-list md-ol"><li><strong>Next Point<\/strong>/);
  assert.match(html, /<ul class="md-list"><li><strong>If dying:<\/strong> take res\.<\/li><li><strong>If safe:<\/strong> take damage\.<\/li><\/ul>/);
  assert.match(html, /<ol class="md-list md-ol" start="2"><li><strong>Patch 1\.0\.0 Notes<\/strong>/);
});
