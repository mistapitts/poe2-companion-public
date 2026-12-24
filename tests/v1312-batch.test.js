const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');
const { buildGuideSteps } = require('../overlay/pob-bridge');

test('v1.3.12: PoB2 import guide Step 2/3 instructs clicking Start (if shown) before character/Passive Tree/Items & Skills', () => {
  const authedSteps = buildGuideSteps({ needsAuth: false });
  assert.equal(authedSteps[1].id, 'import-char');
  assert.match(authedSteps[1].instruction, /Click <strong>Start<\/strong> \(if it appears\)/i);
  assert.match(authedSteps[1].instruction, /Passive Tree and Jewels/i);
  assert.match(authedSteps[1].instruction, /Items and Skills/i);
  assert.match(authedSteps[1].pointer.label, /Start \(if shown\)/i);

  const freshSteps = buildGuideSteps({ needsAuth: true });
  assert.equal(freshSteps[2].id, 'import-char');
  assert.match(freshSteps[2].instruction, /Click <strong>Start<\/strong> \(if it appears\)/i);
});

test('v1.3.12: PoB2 guide callout measures rendered width and re-clamps on window resize', () => {
  const html = fs.readFileSync(path.join(ROOT, 'overlay', 'pob-guide.html'), 'utf8');
  assert.match(html, /function positionCallout\(cur\)/);
  assert.match(html, /callout\.offsetWidth/);
  assert.match(html, /window\.innerWidth - calloutW - 18/);
  assert.match(html, /window\.addEventListener\('resize'/);
});

test('v1.3.12: Shop & Generate Plan turns buttons into live spinner/elapsed indicators and guards against double-click spam', () => {
  const js = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'styles.css'), 'utf8');

  assert.match(js, /function syncShopperGeneratingUi\(\)/);
  assert.match(js, /function cancelActiveShopperUi\(\)/);
  assert.match(js, /genBtn\.classList\.toggle\('btn-generating', running\)/);
  assert.match(js, /launchBtn\.classList\.toggle\('btn-generating', running\)/);
  assert.match(js, /retryBtn\.classList\.toggle\('btn-generating', running\)/);
  assert.match(js, /shopper-generating-banner/);
  assert.match(js, /shopperElapsedTimer = setInterval\(syncShopperGeneratingUi, 1000\)/);
  assert.match(js, /if \(myPlanGen !== shopperRunGen/);

  assert.match(css, /\.btn\.btn-generating/);
  assert.match(css, /\.btn-spinner\s*\{/);
  assert.match(css, /\.shopper-generating-banner\s*\{/);
});

test('v1.3.12: Voice dictation displays a 3-second countdown on the button before listening and supports clean cancel', () => {
  const js = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'styles.css'), 'utf8');

  assert.match(js, /const DICTATION_COUNTDOWN_SECONDS = 3;/);
  assert.match(js, /function renderDictationCountdownUi\(sec\)/);
  assert.match(js, /⏳ Speak in \$\{rem\}…/);
  assert.match(js, /function enterDictationListeningPhase\(sid\)/);
  assert.match(js, /function tryBeginLiveListening\(sid\)/);
  assert.match(js, /if \(ld\.phase === 'countdown' \|\| ld\.phase === 'connecting'\)\s*\{\s*cancelLiveDictation\(\);/);
  assert.match(js, /if \(sid !== ld\.seq \|\| !ld\.active \|\| ld\.phase !== 'listening'\) return;/);
  assert.match(js, /btn\.classList\.remove\('recording', 'countdown', 'ready-flash'\)/);

  assert.match(css, /\.btn-mic\.countdown\s*\{/);
  assert.match(css, /\.btn-mic\.recording\.ready-flash\s*\{/);
  assert.match(css, /\.ask-live-dictation-bar\.countdown\s*\{/);
});

test('v1.3.12: Cross-model audit fixes (single finishPromise, 12s token deadline, verified MediaRecorder start, aborted shopper switch, viewport-bounded callout & a11y)', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  const buildJs = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  const guideHtml = fs.readFileSync(path.join(ROOT, 'overlay', 'pob-guide.html'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'styles.css'), 'utf8');

  assert.match(appJs, /if \(ld\.finishPromise\) return ld\.finishPromise;/);
  assert.match(appJs, /function endDictation\(rec, outcome\) \{\s*const ld = state\.liveDictation;\s*if \(ld\.recording !== rec\) return;/, 'only the recording that is still current may end the dictation');
  assert.doesNotMatch(appJs, /if \(ld\.finalizeResolve === resolve\)/);
  assert.match(appJs, /const started = startFallbackDictationRecorder\(ld\.stream, sid\);/);
  assert.match(appJs, /signal: ld\.abortCtrl\?\.signal,/);

  assert.match(buildJs, /function cancelActiveShopperUi\(\) \{\s*shopperRunGen \+= 1;\s*abortBuildRequests\('\/api\/build\/advise'/);
  assert.match(buildJs, /\$\('build-advisor-status'\)\?\.classList\.add\('hidden'\)/);
  assert.match(buildJs, /if \(!isSameCharName\(bState\.build\?\.characterName, nextName\)\) \{[\s\S]{0,300}if \(\(confirmed \|\| !bState\.build\) && \(renamed \|\| newlyConfirmed\)\) \{[\s\S]{0,200}clearCurrentBuild\(\);\s*loadSavedBuildIfAny\(\);/);
  assert.match(buildJs, /function clearCurrentBuild\(\) \{\s*stopRequestsForBuild\(\);\s*bState\.build = null;/);
  assert.match(buildJs, /function stopRequestsForBuild\(\) \{[^}]*\n\s*cancelActiveShopperUi\(\);/);
  assert.match(buildJs, /function cancelActiveShopperUi\(\) \{\s*shopperRunGen \+= 1;/);
  assert.match(buildJs, /if \(myPlanGen !== shopperRunGen \|\| err\?\.name === 'AbortError'\) return;/);

  assert.match(guideHtml, /callout\.style\.maxWidth = `\$\{Math\.max\(180, Math\.min\(310, window\.innerWidth - 28\)\)\}px`;/);
  assert.match(indexHtml, /id="ask-live-dictation-bar"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(css, /font-variant-numeric: tabular-nums;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});
