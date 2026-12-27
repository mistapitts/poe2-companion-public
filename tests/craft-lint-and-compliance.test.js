'use strict';

require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createExchangeHistory}=require('../hub/ggg-exchange-history');
const {staleRuleBlocklist}=require('../hub/craft-data/rules-ledger.json');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const ui=read('overlay/renderer/craft-helper.js');
const html=read('overlay/renderer/index.html');
const craftHtml=html.slice(html.indexOf('<section id="tab-craft"'),html.indexOf('<section id="tab-price"'));
const main=read('overlay/main.js');
const app=read('overlay/renderer/app.js');
const window={};
vm.runInNewContext(ui,{window});

test('stale crafting mechanics never appear in the working copy, recommended names, or bundled modifier descriptions',()=>{
  const data=require('../hub/craft-data/essences-and-floors.json');
  const pack=require('../hub/craft-data/craft-pack.json');
  const {actionsFor}=require('../overlay/craft/craft-actions');
  const {buildModel}=require('../overlay/craft/craft-rules');
  const [baseId,base]=Object.entries(pack.bases).find(([,b])=>b.cls==='Boots'&&b.level<=65);
  const m=pack.pools[base.pool].map(id=>pack.mods[id]).find(row=>row.level<=65);
  const model=buildModel({baseId,pool:base.pool,itemLevel:65,goals:[{side:m.side,families:[m.family]}]},{pack});
  const currencies=Object.values(data.additionalMarkets).flat();
  const actions=actionsFor(model,{prices:Object.fromEntries(currencies.map(name=>[name,1]))});
  const corpus=[ui,craftHtml,...Object.values(pack.mods).flatMap(r=>r.lines),...currencies,...actions.flatMap(a=>[a.name||'',...a.omens])];
  for(const pattern of staleRuleBlocklist.map(x=>new RegExp(x,'i')))for(const value of corpus)assert.doesNotMatch(value,pattern);
});

test('the guided first-screen text uses plain English and only renders strings as text',()=>{
  const copy=[...Object.values(window.CRAFT_GUIDED_COPY.words),window.CRAFT_GUIDED_COPY.disclosure,
    ...[...craftHtml.matchAll(/>([^<>]+)</g)].map(m=>m[1])];
  const jargon=/\b(?:affix|modifier|open affix|tier\s*1|T4|mod group|family|pool|weight|brick|expected value|variance|percentile|stop.loss|desecrate|fractured|apply a Forgemark|arm an Omen|community weights)\b/i;
  for(const value of copy)assert.doesNotMatch(value,jargon);
  assert.match(ui,/textContent/);
  assert.doesNotMatch(ui,/\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML\b/);
});

test('GGG 1: F3 Craft Capture is focus-scoped, single-flight, and sends at most one Ctrl+C copy per manual press',()=>{
  assert.match(main,/craftCapture:\s*'F3'/);
  assert.match(main,/id:\s*'craftCapture',\s*name:\s*'Craft Capture'/);
  const fn=main.slice(main.indexOf('async function triggerCraftCapture('),main.indexOf('function registerHotkeyHandlers') > 0 ? main.indexOf('function registerHotkeyHandlers') : main.indexOf('const shortcuts ='));
  assert.ok(fn.length>100);
  assert.match(fn,/craftCaptureInFlight/);
  assert.equal((fn.match(/captureItemFromCursor\('craft'/g)||[]).length,1);
  assert.doesNotMatch(fn,/setInterval|maybePausePoe2BeforeOpening|captureForegroundPoe2Frame/);
  assert.doesNotMatch(ui,/SendInput|copyHoveredItem/);
  assert.match(ui,/button\("Paste the item I'm holding",readOnce/);
});

test('GGG 2: a deliberate manual paste reads at most one payload, with no background clipboard polling',()=>{
  assert.equal((ui.match(/\breadClipboard\(\)/g)||[]).length,1);
  assert.equal((ui.match(/clipboardData\?\.getData\(/g)||[]).length,1);
  assert.match(ui,/if\(state\.reading\)return/);
  assert.doesNotMatch(ui,/setInterval|navigator\.clipboard\.read|WaitForClipboardSequenceChange/);
});

test('GGG 3: Start discloses F3 single-item read and plain Ctrl+C fallback',()=>{
  assert.match(window.CRAFT_GUIDED_COPY.disclosure,/Pressing F3.*reads that item once.*Ctrl\+C/i);
  assert.doesNotMatch(craftHtml,/Ctrl\+Alt\+C/);
  assert.match(app,/createGuidedCraftHelper/);
  assert.match(app,/onHotkeyCapture/);
});

test('GGG 4: no Craft handler opens a game file',()=>{
  assert.doesNotMatch(ui,/\breadFile(?:Sync)?\b|\bClient\.txt\b|\bgetGameInstallPath\b/);
  const branch=main.slice(main.indexOf('  const initCraftRoutes ='),main.indexOf('  initCraftRoutes();'));
  assert.ok(branch.length>500);
  assert.doesNotMatch(branch,/\breadFile(?:Sync)?\b|\bClient\.txt\b|\bgetGameInstallPath\b/);
  assert.match(main,/event\.sender\s*===\s*mainWindow\.webContents/);
  assert.match(main,/event\.senderFrame\s*===\s*mainWindow\.webContents\.mainFrame/);
});

test('GGG 5: one deliberate official-price route, browser-only before dispatch, no renderer or vendor fallback',()=>{
  const route=main.slice(main.indexOf('    const craftRates ='),main.indexOf('    const craftCalls ='));
  assert.ok(route.length>500);
  assert.match(route,/manualAction !== true/);
  assert.ok(route.indexOf('access.blocked()')<route.indexOf('craftExchange.getCraftingRates'));
  assert.match(route,/r\.source==='ggg'/);
  assert.match(route,/\{forceRefresh:false\}/);
  assert.doesNotMatch(route,/getTrade|fetch\(|apiKey|headers.*Authorization|poe\.ninja/);
  assert.doesNotMatch(ui,/\bhubFetch\s*\(|\bfetch\s*\(/);
  assert.doesNotMatch(ui,/refreshPrices\(\{manualAction:false\}\)/);
  assert.match(ui,/now-hour>48\*3600/);
});

test('GGG 6: mock official feed honors Retry-After even if refresh is requested',async()=>{
  let now=Date.UTC(2026,11,27,11,10), requests=0;
  const get=createExchangeHistory({now:()=>now,fetchImpl:async url=>{
    requests++;
    assert.equal(new URL(url).origin,'https://web.poecdn.com');
    return new Response(null,{status:429,headers:{'Retry-After':'120'}});
  }});
  await assert.rejects(get('Fixture'),e=>e.status===429&&e.retryAfterMs===120000);
  now+=119999;
  await assert.rejects(get('Fixture',{forceRefresh:true}),e=>e.status===429&&e.retryAfterMs===1);
  assert.equal(requests,1);
  now+=2;
  await assert.rejects(get('Fixture'),e=>e.status===429);
  assert.equal(requests,2);
});

test('GGG 7: Craft shows the required non-affiliation notice',()=>{
  assert.ok(craftHtml.includes(window.CRAFT_GUIDED_COPY.footer));
  assert.match(craftHtml,/aria-live="polite"/);
});
