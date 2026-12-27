/* Craft Helper page: paste or pick an item, click the stats you want, follow the
   next step. Item text is read only when the player presses the paste button or
   Ctrl+V: one read per press, never in the background. */
function readCraftClipboardOnce(readClipboard) {
  return typeof readClipboard === 'function' ? readClipboard() : undefined;
}
(() => {
  'use strict';

  const FALLBACK_LEAGUE = 'Conquerors of Wraeclast';
  const PRICE_TTL_MS = 15 * 60 * 1000;
  const PRICE_REFRESH_MS = 10 * 60 * 1000;
  const PRICE_RETRY_MS = 60 * 1000;
  const PRICE_CATEGORIES = ['Currency', 'Ritual', 'Essences', 'Abyss', 'Forgemarks'];
  const SIDES = ['prefix', 'suffix'];
  const SIDE_TITLES = { prefix: 'Prefixes', suffix: 'Suffixes' };
  const RARITIES = ['normal', 'magic', 'rare'];
  // The dear or risky materials people most often want to rule out.
  const QUICK_SWITCHES = ['lock', 'omen-light', 'omen-whittling', 'omen-erasure', 'omen-annulment', 'perfect-orbs', 'fracture', 'perfect-essences'];
  const STATS_SHOWN = 10;
  const BASES_SHOWN = 40;
  const BASIS = { guaranteed: 'Certain', exact: 'Exact odds', estimate: 'Estimate' };
  const SPECIAL_SOURCES = { desecrated: 'Only from Abyssal bones', essence: 'Only from Essences' };
  const FLAG_NAMES = { corrupted: 'Corrupted', mirrored: 'Mirrored', sanctified: 'Sanctified', unidentified: 'Unidentified', unmodifiable: 'Unmodifiable', fractured: 'Fractured', desecrated: 'Desecrated' };
  const COPIED_ITEM = /^\s*(?:Item Class|Rarity):/mi;
  const NO_STATS = { key: '', base: null, families: [], presets: [], flex: [], byKey: new Map(), byTier: new Map() };

  const plural = (count, word) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;
  const wordsOf = text => String(text || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  // "100–119" gives "119" or "100"; "5–9 / 6–13%" gives "9 / 13%" or "5 / 6%".
  const highEnd = value => String(value || '').replace(/[\d.]+–([\d.]+)/g, '$1');
  const lowEnd = value => String(value || '').replace(/([\d.]+)–[\d.]+/g, '$1');
  const tidyRange = label => String(label || '').replace(/\((-?[\d.]+)-(-?[\d.]+)\)/g, '$1–$2');
  const capital = text => text[0].toUpperCase() + text.slice(1);

  function createCraftHelper({ document, craftApi, hubFetch, getLeague, readClipboard = () => window.poe2Overlay?.readClipboard?.() }) {
    const $ = id => document.getElementById(id);
    const state = {
      catalog: null, item: null, rawText: '', goals: [], stats: NO_STATS, card: null, diff: null, undo: null,
      picker: { open: true, group: '', slot: '', style: '', rows: [], note: '', all: new Set() },
      showAll: { prefix: false, suffix: false }, drawers: new Map(), answers: new Map(),
      preset: 'mid', switches: {}, budget: null, budgetTyped: false, spent: 0, prefer: '', baseCost: 1, ownPrices: {}, slots: { prefix: null, suffix: null }, league: '',
    };
    const quotes = new Map();
    let nextId = 1;
    let pasteSeq = 0;
    let statSeq = 0;
    let baseSeq = 0;
    let planSeq = 0;
    let planTimer = null;
    let priceTried = 0;
    let said = '';
    let undoShown = false;

    // -----------------------------------------------------------------------
    // Small DOM helpers. Text always goes in as text, never as markup.
    // -----------------------------------------------------------------------
    function el(tag, options = {}, ...children) {
      const { text, cls, key, on, attrs, ...properties } = options;
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      if (key) node.setAttribute('data-key', key);
      for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, String(value));
      Object.assign(node, properties);
      for (const [event, handler] of Object.entries(on || {})) node.addEventListener(event, handler);
      node.append(...children.flat().filter(Boolean));
      return node;
    }
    const button = (text, onClick, options = {}) => el('button', { type: 'button', cls: 'btn btn-secondary btn-sm', text, on: { click: onClick }, ...options });
    const chip = (text, active, onClick, { cls = '', ...options } = {}) => button(text, onClick, { cls: `craft-chip${active ? ' is-on' : ''}${cls ? ` ${cls}` : ''}`, attrs: { 'aria-pressed': active }, ...options });
    const small = (text, cls = '') => el('span', { cls: `small muted${cls ? ` ${cls}` : ''}`, text });

    function findKey(node, key) {
      for (const child of node.children || []) {
        if (child.getAttribute?.('data-key') === key) return child;
        const inside = findKey(child, key);
        if (inside) return inside;
      }
      return null;
    }

    // Replaces a list without losing the keyboard position.
    function redraw(host, nodes) {
      const key = document.activeElement?.getAttribute?.('data-key');
      host.replaceChildren(...[nodes].flat().filter(Boolean));
      if (key) findKey(host, key)?.focus?.({ preventScroll: true });
    }

    // A collapsible block that stays open across redraws.
    function drawer(key, title, children, startOpen = false) {
      const node = el('details', { cls: 'craft-drawer' }, el('summary', { text: title, key: `drawer:${key}` }), ...children);
      node.open = state.drawers.get(key) ?? startOpen;
      node.addEventListener('toggle', () => state.drawers.set(key, node.open));
      return node;
    }

    function notice(text, { tone = 'info', undo = false } = {}) {
      said = text;
      undoShown = undo;
      const host = $('craft-notice');
      host.className = `craft-notice tone-${tone}${text ? '' : ' hidden'}`;
      redraw(host, text ? [el('span', { text }), undo && state.undo ? button('Undo', restore, { key: 'undo' }) : null, button('✕', () => notice(''), { cls: 'craft-mini', attrs: { 'aria-label': 'Close message' } })] : []);
    }

    const copyOf = value => JSON.parse(JSON.stringify(value));
    function remember() {
      const { item, rawText, goals, budget, spent, slots } = state;
      state.undo = { before: copyOf({ item, rawText, goals, budget, spent, slots }), answers: new Map(state.answers), used: false };
    }
    // An Undo offer ends with the next change, so it never takes back more than it says.
    function changed() {
      if (!state.undo) return;
      if (!state.undo.used) { state.undo.used = true; return; }
      state.undo = null;
      if (undoShown) notice('');
    }
    function restore() {
      if (!state.undo) return;
      const { before, answers } = state.undo;
      Object.assign(state, before, { answers, undo: null, diff: null });
      showSlots();
      state.picker.open = !state.item?.baseId;
      notice('');
      refresh();
    }

    // -----------------------------------------------------------------------
    // Local Path of Building data
    // -----------------------------------------------------------------------
    async function loadCatalog() {
      let found;
      try { found = await craftApi.getCatalog(); } catch (error) { found = { error: error.message }; }
      const ready = found?.metadata?.available === true && Array.isArray(found.categories);
      const problem = found?.metadata?.error || found?.error || 'Path of Building 2 was not found.';
      $('craft-data-status').textContent = ready ? `Version ${found.metadata.pobVersion || 'unknown'} · ${plural(found.metadata.baseCount || 0, 'base')} · ${plural(found.metadata.modCount || 0, 'stat tier')}` : problem;
      redraw($('craft-data-notes'), (ready ? dataNotes(found.metadata) : []).map(text => el('li', { text })));
      if (ready && state.catalog && found.metadata.sourceHash === state.catalog.metadata.sourceHash) return true;
      state.catalog = ready ? found : null;
      state.stats = NO_STATS;
      $('craft-price-status').classList.toggle('hidden', !ready);
      if (ready) return true;
      $('craft-stat-search').classList.add('hidden');
      redraw($('craft-item'), el('div', { cls: 'craft-problem' }, el('strong', { text: 'Path of Building 2 is needed first' }),
        el('p', { text: `The Craft Helper reads bases and stats from it. ${/not found/i.test(problem) ? 'It was not found on this PC.' : problem}` }),
        el('div', { cls: 'craft-row' }, button('Set up Path of Building 2', () => document.querySelector?.('[data-tab="pob-import"]')?.click?.()), button('Try again', onTabOpened))));
      $('craft-picker').classList.add('hidden');
      redraw($('craft-goals'), small('Your stats show up here once Path of Building 2 is ready.'));
      return false;
    }

    // What a player should know about the local data, in plain words.
    function dataNotes({ missingFiles = [], manifestMismatch = [] }) {
      return ['It lists which stats can appear, not how often. That is why some odds are marked “Estimate”.',
        missingFiles.length ? `Missing: ${missingFiles.join(', ')}. Update Path of Building 2 to get everything back.` : '',
        manifestMismatch.length ? `Changed since it was installed: ${manifestMismatch.join(', ')}.` : ''].filter(Boolean);
    }

    // Every stat the current base can have at its item level.
    async function loadStats() {
      const { baseId, ilvl } = state.item || {};
      if (!baseId) { state.stats = NO_STATS; return true; }
      const key = `${baseId}|${ilvl || ''}`;
      if (state.stats.key === key) return true;
      const seq = ++statSeq;
      const found = await craftApi.getEligibleMods({ view: 'families', state: { baseId, ilvl } });
      if (seq !== statSeq) return false;
      const families = found?.families || [];
      state.stats = { key, base: found?.base || null, families, presets: found?.presets || [], flex: found?.flex || [],
        byKey: new Map(families.map(family => [family.key, family])), byTier: new Map(families.flatMap(family => family.tiers.map(tier => [tier.id, { family, tier }]))) };
      return true;
    }

    // -----------------------------------------------------------------------
    // Prices. Live quotes are used only while they are fresh.
    // -----------------------------------------------------------------------
    const isFresh = (quote, limit) => Boolean(quote) && Date.now() - quote.fetchedAt < limit && Date.now() - Date.parse(quote.updatedAt) < PRICE_TTL_MS;
    const quoteFor = category => quotes.get(`${state.league}|${category}`);

    async function fetchCategory(league, category) {
      const response = await hubFetch(`/api/ninja/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(category)}`);
      const updated = Date.parse(response?.updatedAt);
      if (!response || response.error || response.source !== 'poe.ninja (PoE2)' || response.exaltedConversionVerified !== true || response.category !== category || response.league !== league
        || !Array.isArray(response.rates) || !Number.isFinite(updated) || updated > Date.now() + 60000 || Date.now() - updated > PRICE_TTL_MS) throw new Error('No verified live prices.');
      quotes.set(`${league}|${category}`, { fetchedAt: Date.now(), updatedAt: response.updatedAt, rates: response.rates });
    }

    async function refreshPrices({ force = false } = {}) {
      const { league } = state;
      const due = PRICE_CATEGORIES.filter(category => force || !isFresh(quoteFor(category), PRICE_REFRESH_MS));
      if (!due.length || !hubFetch || !force && Date.now() - priceTried < PRICE_RETRY_MS) { renderPriceStatus(); return; }
      priceTried = Date.now();
      $('craft-price-status').textContent = 'Updating prices…';
      const results = await Promise.allSettled(due.map(category => fetchCategory(league, category)));
      if (league !== state.league) return;
      renderPriceStatus();
      if (results.some(result => result.status === 'fulfilled')) replan();
    }

    function priceMap() {
      const prices = {};
      for (const category of state.preset === 'ssf' ? [] : PRICE_CATEGORIES) {
        const quote = quoteFor(category);
        if (!isFresh(quote, PRICE_TTL_MS)) continue;
        for (const rate of quote.rates) {
          if (rate?.name && Number.isFinite(rate.exaltedValue) && rate.exaltedValue > 0) prices[rate.name] = { exalted: rate.exaltedValue, source: 'poe.ninja (PoE2)', updatedAt: quote.updatedAt, league: state.league };
        }
      }
      for (const [name, exalted] of Object.entries(state.ownPrices)) prices[name] = { exalted, source: 'manual' };
      return prices;
    }

    function renderPriceStatus() {
      const live = PRICE_CATEGORIES.map(quoteFor).filter(quote => isFresh(quote, PRICE_TTL_MS));
      const age = live.length ? Math.max(0, Math.round((Date.now() - Math.min(...live.map(quote => Date.parse(quote.updatedAt)))) / 60000)) : 0;
      const when = age < 1 ? 'just now' : `${age} min ago`;
      const saved = (state.catalog?.savedPrices || 'Saved prices').replace(/^Saved price /, 'Saved prices ');
      const ssf = state.preset === 'ssf';
      $('craft-price-status').textContent = ssf ? 'SSF: no trade prices' : live.length === PRICE_CATEGORIES.length ? `Live prices · poe.ninja · ${when}` : live.length ? `Partly live prices · ${when}` : saved;
      $('craft-price-status').title = `${state.league}. Click to refresh.${live.length || ssf ? '' : ' Live prices are not available right now, so saved ones are used.'}`;
    }

    // -----------------------------------------------------------------------
    // The item
    // -----------------------------------------------------------------------
    const topRarity = () => (state.stats.base?.maxRarity === 'magic' ? 'magic' : 'rare');
    const countSide = side => state.item.mods.filter(mod => mod.side === side).length;
    function capsFor(rarity) {
      const { base } = state.stats;
      if (rarity === 'normal') return { prefix: 0, suffix: 0 };
      const bonus = state.item?.suffixRuneBonus || 0;
      if (rarity === 'magic') return { prefix: base?.magicPrefixSlots ?? 1, suffix: (base?.magicSuffixSlots ?? 1) + bonus };
      return { prefix: state.slots.prefix ?? base?.prefixSlots ?? 3, suffix: (state.slots.suffix ?? base?.suffixSlots ?? 3) + bonus };
    }

    // Worst tier a goal accepts. Mirrors tierForQuality in craft-families.js.
    function worstTier(goal, family) {
      if (Number.isInteger(goal.quality)) return Math.min(goal.quality, family.tiers.length);
      if (goal.quality === 'best') return family.bestTier || 1;
      return goal.quality === 'any' ? family.tiers.length : family.goodTier || family.tiers.length;
    }
    // Every goal is filled by one stat on the item, just like in the plan. A stat
    // with a goal of its own never counts for an "any of these" goal as well.
    function filledGoals() {
      const filled = new Map();
      const free = state.goals.slice();
      const named = new Set(free.filter(goal => goal.keys.length === 1).map(goal => goal.keys[0]));
      for (const mod of state.item?.mods || []) {
        const known = state.stats.byTier.get(mod.id);
        const key = known?.family.key;
        const at = known ? free.findIndex(goal => (goal.keys.length === 1 ? goal.keys[0] === key : goal.keys.includes(key) && !named.has(key)) && known.tier.tier <= worstTier(goal, known.family)) : -1;
        if (at >= 0) filled.set(mod, free.splice(at, 1)[0]);
      }
      return filled;
    }
    // Fractured and locked lines are safe, whether they are on the list or not.
    const staysPut = mod => mod.fractured === true || mod.mustKeep === true;
    // The open goal that asks for this kind of stat, but for a better roll.
    function goalAbove(mod, filled = filledGoals()) {
      const known = state.stats.byTier.get(mod.id);
      const taken = new Set(filled.values());
      return known && !filled.has(mod) ? state.goals.find(goal => !taken.has(goal) && goal.keys.includes(known.family.key)) || null : null;
    }

    // A first guess the player can change. Low-level weapons and armour are
    // campaign gear; every other low-level base is still used in the endgame.
    function likelyLevel({ slot, slotGroup, equipLevel }) {
      const campaign = ['weapons', 'armour'].includes(slotGroup) && slot !== 'quiver' && (equipLevel || 1) < 60;
      return campaign ? (equipLevel || 1) + 4 : 82;
    }

    function newItem(base) {
      return {
        baseId: base.id, baseName: base.name, slot: base.slot, group: base.slotGroup, baseOptions: [], title: '', rarity: 'normal', itemClass: base.itemClass, manual: true,
        ilvl: likelyLevel(base), guessedIlvl: true, mods: [], flags: {}, sockets: { total: null, filled: null }, quality: null,
        implicits: String(base.implicit || '').split('\n').filter(Boolean), runes: [], advanced: true, notes: [], tip: '',
      };
    }

    // Loads the stats for the item, drops goals this base can never roll, redraws.
    async function refresh() {
      state.prefer = '';
      changed();
      try { if (!await loadStats()) return; } catch (error) { notice(`The stats for this base could not be read: ${error.message}`, { tone: 'bad' }); }
      if (state.stats.families.length) {
        const kept = state.goals.filter(goal => goal.keys.some(key => state.stats.byKey.has(key)));
        const dropped = state.goals.length - kept.length;
        state.goals = kept;
        if (dropped) notice([said, `${plural(dropped, 'stat')} on your list can't appear on this base, so ${dropped === 1 ? 'it was' : 'they were'} taken off.`].filter(Boolean).join(' '), { undo: true });
      }
      renderAll();
      await plan();
    }

    // again: the same text once more, with a new answer or another base.
    async function loadText(raw, { baseId = '', again = Boolean(baseId) } = {}) {
      const rawText = String(raw || '');
      const seq = ++pasteSeq;
      let result;
      let previous = null;
      try {
        if (!state.catalog && !await loadCatalog()) return false;
        previous = !again && state.item?.baseId ? copyOf(state.item) : null;
        result = await craftApi.parsePastedItem({ rawText, previous, baseId, answers: again || previous ? Object.fromEntries(state.answers) : {}, step: state.card?.step?.click || null, goals: state.goals.map(({ id, keys, name, quality }) => ({ id, keys, name, quality })) });
      } catch (error) { result = { error: `That item could not be read: ${error.message}` }; }
      if (seq !== pasteSeq) return false;
      if (!result?.ok || !result.item) { notice(result?.error || 'That item could not be read. Copy it again and retry.', { tone: 'bad' }); return false; }
      const { item, diff = null } = result;
      notice('');
      if (!again) state.diff = null;
      if (again || diff?.kind === 'same') keepLocks(item);
      const replaces = Boolean(previous) && (!diff || diff.kind === 'other');
      if (replaces) remember(); else state.undo = null;
      if (!again && (!diff || diff.kind === 'other')) forgetItem();
      if (state.item?.baseId !== item.baseId) $('craft-stat-search').value = '';
      if (replaces) Object.assign(state, { spent: 0, diff });
      else if (diff) finishStep(diff);
      Object.assign(state, { rawText, item });
      state.picker.open = !item.baseId;
      if (!item.baseId) Object.assign(state.picker, { group: item.group, slot: item.slot, style: '' });
      await refresh();
      if (state.picker.open) await loadBases();
      return true;
    }

    // Corrections that belong to one item only.
    function forgetItem() {
      state.answers.clear();
      state.slots = { prefix: null, suffix: null };
      showSlots();
    }
    function showSlots() {
      for (const side of SIDES) $(`craft-${side}-cap`).value = state.slots[side] ?? '';
    }

    function keepLocks(item) {
      const candidates = new Set(item.mods);
      for (const old of state.item?.mods.filter(mod => mod.mustKeep) || []) {
        const sided = [...candidates].filter(mod => mod.side === old.side &&
          ['fractured', 'desecrated', 'crafted', 'unrevealed'].every(flag => Boolean(old[flag]) === Boolean(mod[flag])));
        const exact = sided.find(mod => old.id ? mod.id === old.id : !mod.id && old.label === mod.label);
        const possible = item.advanced ? [] : sided.filter(mod => old.id && mod.alsoFits?.includes(old.id)
          || mod.merged && old.key && old.key === mod.key);
        const next = exact || (possible.length === 1 ? possible[0] : null);
        if (next) { next.mustKeep = true; candidates.delete(next); }
      }
    }

    // Same item as before: take the finished step off the budget.
    function finishStep(diff) {
      const price = state.card?.step?.cost?.step;
      const paid = diff.fits && state.preset !== 'ssf' && Number.isFinite(price?.exalted) ? price.exalted : 0;
      state.diff = { ...diff, paid: paid ? price.text : '', budgetMoved: paid > 0 && state.budget !== null };
      spend(paid);
    }

    function spend(exalted) {
      if (!exalted) return;
      state.spent += exalted;
      if (state.budget !== null) Object.assign(state, { budget: Math.max(0, state.budget - exalted), budgetTyped: false });
    }

    async function pasteFromGame() {
      let text;
      try { text = await readCraftClipboardOnce(readClipboard); } catch { text = undefined; }
      if (typeof text !== 'string') { notice('The clipboard is not available here. Open “Paste as text instead” and press Ctrl+V.', { tone: 'bad' }); return; }
      await loadText(text);
    }

    function pickBase(base) {
      // A pasted item with an unknown base: read its lines again for this base.
      if (state.item && !state.item.baseId && state.rawText) { loadText(state.rawText, { baseId: base.id }); return; }
      const lost = state.item?.mods.length || 0;
      if (state.item) remember(); else state.undo = null;
      forgetItem();
      $('craft-stat-search').value = '';
      Object.assign(state, { item: newItem(base), rawText: '', diff: null });
      state.picker.open = false;
      notice(lost ? `Switched to a white ${base.name}.` : '', { undo: lost > 0 });
      refresh();
    }

    function freshBase() {
      if (!state.item) return;
      remember();
      const { step } = state.card || {};
      if (step?.id === 'restart' && Number.isFinite(step.cost?.step?.exalted)) spend(step.cost.step.exalted);
      // The new base may have another item level, so the next paste decides.
      Object.assign(state.item, { rarity: 'normal', title: '', mods: [], flags: {}, runes: [], tip: '', notes: [], manual: true, guessedIlvl: true });
      state.diff = null;
      notice('Back to a white base. Your list stays as it was.', { undo: true });
      refresh();
    }

    function setRarity(rarity) {
      const { item } = state;
      if (item.rarity === rarity) return;
      if (rarity === 'normal' && item.mods.length) { remember(); item.mods = []; notice('A Normal item has no stats, so they were removed.', { undo: true }); }
      item.rarity = rarity;
      refresh();
    }

    function addPresent(mod) {
      const { item } = state;
      const most = capsFor(topRarity())[mod.side];
      if (countSide(mod.side) >= most) { notice(`All ${most} ${mod.side} slots are taken. Remove one from the item first.`, { tone: 'warn' }); return; }
      item.mods.push({ id: '', key: '', name: '', tier: null, reqLevel: null, fractured: false, desecrated: false, crafted: false, unrevealed: false, choices: null, alsoFits: [], status: 'manual', ...mod });
      // The item becomes the lowest rarity that can hold what is on it.
      const magic = capsFor('magic');
      const need = SIDES.some(side => countSide(side) > magic[side]) ? topRarity() : 'magic';
      if (RARITIES.indexOf(item.rarity) < RARITIES.indexOf(need)) item.rarity = need;
      item.edited = true;
      notice('');
      refresh();
    }

    const tierFields = (family, tier) => ({ id: tier.id, alsoFits: [], key: family.key, name: family.name, label: tidyRange(tier.label), tier: tier.tier, reqLevel: tier.minIlvl });

    function addOwned(family) {
      if (state.item.mods.some(mod => state.stats.byTier.get(mod.id)?.family.group === family.group)) { notice(`${family.name} is already on the item. You can change its tier there.`, { tone: 'warn' }); return; }
      const tier = family.tiers.find(entry => entry.available && entry.tier === family.goodTier) || family.tiers.find(entry => entry.available) || family.tiers[0];
      addPresent({ ...tierFields(family, tier), side: family.side, desecrated: family.source === 'desecrated' });
    }

    // "Is this a Prefix or Suffix?" The answer can change how the other lines of
    // a plain copy fit together, so the text is read again with it. Lines the
    // player corrected by hand are left alone.
    function answer(mod, side) {
      state.answers.set(mod.label, side);
      if (!state.item.edited && state.rawText) { loadText(state.rawText, { baseId: state.item.baseId, again: true }); return; }
      const id = mod.choices?.[side] || '';
      const known = state.stats.byTier.get(id);
      Object.assign(mod, { side, status: 'answered' }, known ? { ...tierFields(known.family, known.tier), label: mod.label } : { id, key: '', name: '', tier: null, reqLevel: null });
      refresh();
    }

    // -----------------------------------------------------------------------
    // The list of wanted stats
    // -----------------------------------------------------------------------
    const sameKeys = (a, b) => a.length === b.length && a.every(key => b.includes(key));
    const goalsLike = keys => state.goals.filter(goal => sameKeys(goal.keys, keys));

    function addGoal({ keys, name, side }, quality = 'good') {
      state.goals.push({ id: `goal-${nextId++}`, keys: keys.slice(), name, side, quality });
    }
    function goalsChanged() {
      state.prefer = '';
      changed();
      renderGoals();
      renderStats();
      renderItem();
      return plan();
    }
    // One click adds a stat, the next takes it off again. "Any of these" stats
    // count up first, because an item can hold several of them.
    function toggleGoal(entry) {
      const existing = goalsLike(entry.keys);
      if (existing.length >= (entry.max || 1)) state.goals = state.goals.filter(goal => !existing.includes(goal));
      else addGoal(entry, existing[0]?.quality || (state.stats.byKey.get(entry.keys[0])?.available === false ? 'any' : 'good'));
      goalsChanged();
    }
    // Keep what is on the item. A goal that asks for a better roll of the same
    // stat makes room for it, so the list never grows by accident.
    function wantMod(mod) {
      const known = state.stats.byTier.get(mod.id);
      const filled = filledGoals();
      if (!known || filled.has(mod)) return;
      const { family, tier } = known;
      const above = goalAbove(mod, filled);
      addGoal({ keys: [family.key], name: family.name, side: family.side }, tier.tier <= (family.goodTier || 0) ? 'good' : tier.tier === family.tiers.length ? 'any' : tier.tier);
      if (above) state.goals.splice(state.goals.indexOf(above), 1, state.goals.pop());
    }
    function dropGoal(goal) {
      state.goals = state.goals.filter(other => other !== goal);
      goalsChanged();
    }
    function usePreset(preset) {
      const had = state.goals.length > 0;
      if (had) remember();
      state.goals = [];
      for (const goal of preset.goals) addGoal(goal, goal.quality || 'good');
      notice(had ? `Your list now follows “${preset.label}”.` : '', { undo: had });
      goalsChanged();
    }

    // -----------------------------------------------------------------------
    // The plan
    // -----------------------------------------------------------------------
    function planRequest() {
      const { item, slots } = state;
      return {
        guide: true, baseId: item?.baseId || '', ilvl: item?.ilvl ?? null, rarity: item?.rarity || 'normal', flags: item?.flags || {},
        runeLines: item?.runes || [], socketedCount: item?.sockets?.filled ?? null,
        presentMods: (item?.mods || []).map(({ id, side, label, tier, reqLevel, alsoFits, fractured, desecrated, crafted, unrevealed, mustKeep }) => ({ id, side, label, tier, reqLevel, alsoFits: alsoFits || [], fractured, desecrated, crafted, unrevealed, mustKeep: mustKeep === true })),
        goals: state.goals.map(({ id, keys, name, quality }) => ({ id, keys, name, quality })), prices: priceMap(), preset: state.preset, switches: state.switches, ssf: state.preset === 'ssf',
        budget: state.preset === 'ssf' ? null : state.budget, baseCost: state.baseCost, slots: slots.prefix === null && slots.suffix === null ? null : slots, prefer: state.prefer, league: state.league, plain: item?.advanced === false,
      };
    }

    async function plan({ show = false } = {}) {
      clearTimeout(planTimer);
      const seq = ++planSeq;
      $('craft-plan').setAttribute('aria-busy', 'true');
      let card;
      try {
        card = await craftApi.planCraft(planRequest());
        if (card?.ok === false || !card?.status) throw new Error(card?.error || 'The planner gave no answer.');
      } catch (error) { card = { status: 'blocked', headline: 'That didn’t work', problems: [{ message: error.message }], materials: state.card?.materials || [] }; }
      if (seq !== planSeq) return;
      state.card = card;
      $('craft-plan').setAttribute('aria-busy', 'false');
      renderBudget();
      renderGoals();
      renderCard();
      renderAdvanced();
      if (show) showPlan();
      if (state.preset !== 'ssf') refreshPrices();
    }
    // Brings the card into view and marks it for a moment, so the click is never silent.
    function showPlan() {
      const host = $('craft-plan');
      const top = host.getBoundingClientRect?.().top ?? 0;
      if (top < 0 || top > (window.innerHeight || Infinity) * 0.6) host.scrollIntoView?.({ block: 'start' });
      host.classList.add('is-found');
      setTimeout(() => host.classList.remove('is-found'), 700);
    }
    function replan() {
      clearTimeout(planTimer);
      planTimer = setTimeout(plan, 40);
    }
    function choose(key) {
      state.prefer = key;
      return plan({ show: true });
    }

    function applyIdea({ change }) {
      if (change.quality) state.goals.forEach(goal => { goal.quality = change.quality; });
      if (change.drop) state.goals = state.goals.filter(goal => goal.id !== change.drop);
      for (const id of change.allow || []) state.switches[id] = true;
      if (state.item?.mods[change.unlock]) state.item.mods[change.unlock].mustKeep = false;
      if (change.budget === null) Object.assign(state, { budget: null, budgetTyped: false });
      goalsChanged();
    }

    // -----------------------------------------------------------------------
    // Drawing: base picker
    // -----------------------------------------------------------------------
    function renderPicker() {
      const { picker, catalog, item } = state;
      const open = Boolean(catalog) && picker.open;
      $('craft-picker').classList.toggle('hidden', !open);
      if (!open) return;
      const group = catalog.categories.find(entry => entry.id === picker.group);
      const slot = group?.slots.find(entry => entry.id === picker.slot);
      $('craft-picker-title').textContent = !item ? 'Or pick a base' : item.baseId ? 'Change the base' : 'Pick the closest base';
      const go = change => { Object.assign(picker, change); picker.all.clear(); renderPicker(); loadBases(); };
      redraw($('craft-groups'), catalog.categories.map(entry => {
        const active = entry.id === picker.group;
        return chip(`${entry.icon} ${entry.label}`, active, () => go({ group: active ? '' : entry.id, slot: !active && entry.slots.length === 1 ? entry.slots[0].id : '', style: '' }), { key: `group:${entry.id}` });
      }));
      const row = (list, name, active) => list.map(entry => chip(entry.label, entry.id === active, () => go({ ...(name === 'slot' ? { style: '' } : {}), [name]: entry.id === active ? '' : entry.id }), { key: `${name}:${entry.id}`, title: plural(entry.count, 'base') }));
      redraw($('craft-slots'), group?.slots.length > 1 ? row(group.slots, 'slot', picker.slot) : []);
      redraw($('craft-styles'), slot?.styles.length > 1 ? row(slot.styles, 'style', picker.style) : []);
      renderBases();
    }

    // Every base in the catalog can be reached: long lists open with one click.
    async function loadBases() {
      const { picker } = state;
      const seq = ++baseSeq;
      const query = $('craft-base-search').value.trim();
      const { group, slot, style } = picker;
      let rows = [];
      let note = '';
      try {
        if (query || group) rows = await craftApi.getBases({ view: 'list', query, group, slot, style });
        if (query && group && Array.isArray(rows) && !rows.length) {
          rows = await craftApi.getBases({ view: 'list', query });
          note = rows.length ? 'Nothing in this category, so every category is shown.' : '';
        }
      } catch (error) { note = `The base list could not be read: ${error.message}`; }
      if (seq !== baseSeq) return;
      Object.assign(picker, { rows: Array.isArray(rows) ? rows : [], note });
      renderBases();
    }

    function renderBases() {
      const { picker } = state;
      const query = $('craft-base-search').value.trim();
      if (!picker.rows.length) {
        redraw($('craft-bases'), small(picker.note || (query || picker.group ? 'No base matches. Try fewer letters or another category.' : `Choose a category, or search all ${plural(state.catalog?.metadata.baseCount || 0, 'base')}.`)));
        return;
      }
      const slots = new Map();
      for (const base of picker.rows) slots.set(base.slot, [...(slots.get(base.slot) || []), base]);
      const share = slots.size > 1 ? Math.max(4, Math.floor(BASES_SHOWN / slots.size)) : BASES_SHOWN;
      // Browsing follows the menu order; a search keeps its best matches on top.
      const menu = state.catalog.categories.flatMap(group => group.slots.map(slot => slot.id));
      const ordered = query ? [...slots] : [...slots].sort((a, b) => menu.indexOf(a[0]) - menu.indexOf(b[0]));
      redraw($('craft-bases'), [picker.note ? small(picker.note) : null, ...ordered.map(([slot, rows]) => {
        const shown = picker.all.has(slot) ? rows : rows.slice(0, share);
        return el('div', { cls: 'craft-base-group' }, el('h5', { text: `${rows[0].slotLabel} (${rows.length})` }), el('div', { cls: 'craft-base-list' }, ...shown.map(baseButton)),
          shown.length < rows.length ? button(`Show all ${rows.length}`, () => { picker.all.add(slot); renderBases(); }, { key: `all:${slot}` }) : null);
      })]);
    }

    const baseButton = base => el('button', { type: 'button', cls: 'craft-base', key: `base:${base.id}`, title: [base.name, base.implicit, base.poolWarning].filter(Boolean).join('\n'), on: { click: () => pickBase(base) } },
      el('span', { text: base.name }), small([base.equipLevel ? `Lv ${base.equipLevel}` : '', base.styleLabel].filter(Boolean).join(' · ')));

    // -----------------------------------------------------------------------
    // Drawing: the item
    // -----------------------------------------------------------------------
    function renderItem() {
      const { item } = state;
      if (!item) { if (state.catalog) redraw($('craft-item'), []); return; }
      const { base } = state.stats;
      const has = flag => item.flags?.[flag] || item.mods.some(mod => mod[flag] === true);
      const facts = [item.title ? item.baseName : '', base?.slotLabel, base?.styleLabel, item.sockets?.total ? `${plural(item.sockets.total, 'socket')}${item.sockets.filled ? ` (${item.sockets.filled} filled)` : ''}` : '', item.quality ? `${item.quality}% quality` : ''].filter(Boolean);
      const level = el('input', { type: 'number', min: '1', max: '100', cls: 'craft-level', key: 'ilvl', value: item.ilvl ?? '', title: 'Hold Alt over the item in game to see it.', attrs: { 'aria-label': 'Item level' }, on: { change: () => {
        const value = Number(level.value);
        item.ilvl = Number.isInteger(value) && value >= 1 && value <= 100 ? value : null;
        item.guessedIlvl = false;
        refresh();
      } } });
      const caps = capsFor(item.rarity);
      const guesses = item.mods.filter(mod => mod.status === 'close');
      const filled = filledGoals();
      const togglePicker = () => { state.picker.open = !state.picker.open; renderItem(); renderPicker(); if (state.picker.open) loadBases(); };
      const body = () => {
        if (!item.baseId) return null;
        if (base && !base.supportedOrdinaryPool) return el('p', { cls: 'craft-tip tone-warn', text: base.poolWarning || 'This base does not roll normal stats.' });
        if (item.rarity === 'normal' && !item.mods.length) return small(`A white base with no stats yet.${item.manual ? ' If yours already has some, press “On item” next to a stat below.' : ''}`);
        return el('div', { cls: 'craft-sides' }, ...SIDES.map(side => {
          const rows = item.mods.filter(mod => mod.side === side);
          return el('div', { cls: 'craft-side' }, el('h4', { text: `${SIDE_TITLES[side]} ${rows.length}/${caps[side]}` }), ...rows.map(mod => modRow(item, mod, filled)),
            ...Array.from({ length: Math.max(0, caps[side] - rows.length) }, () => el('div', { cls: 'craft-open', text: `Open ${side} slot` })));
        }));
      };
      redraw($('craft-item'), [
        el('div', { cls: 'craft-item-head' }, el('div', {}, el('strong', { cls: `craft-item-name is-${item.rarity}`, text: item.title || item.baseName }), small(facts.join(' · '))),
          item.baseId && (item.mods.length || item.rarity !== 'normal') ? button('I have a fresh base', freshBase, { key: 'fresh', title: 'Same base, white again. Your list stays.' }) : null,
          button(state.picker.open && item.baseId ? 'Close base list' : 'Change base', togglePicker, { key: 'change-base' })),
        item.tip ? el('p', { cls: 'craft-tip', text: item.tip }) : null,
        ...(item.notes || []).map(text => el('p', { cls: 'craft-tip tone-warn', text })),
        item.baseOptions?.length ? el('div', { cls: 'craft-question' }, el('span', { text: `There are ${item.baseOptions.length} kinds of ${item.baseName}. Which one is yours?` }), ...item.baseOptions.map(option => button(option.label, () => loadText(state.rawText, { baseId: option.id })))) : null,
        el('div', { cls: 'craft-row' }, el('label', { cls: 'craft-inline' }, small('Item level'), level), item.manual ? small('Set yours: it decides which tiers can roll.') : null,
          el('div', { cls: 'craft-chips', attrs: { role: 'group', 'aria-label': 'Rarity' } }, ...RARITIES.filter(rarity => rarity !== 'rare' || topRarity() === 'rare').map(rarity => chip(capital(rarity), item.rarity === rarity, () => setRarity(rarity), { cls: `is-${rarity}`, key: `rarity:${rarity}` }))),
          ...Object.entries(FLAG_NAMES).filter(([flag]) => has(flag)).map(([, text]) => el('span', { cls: 'craft-flag', text }))),
        SIDES.some(side => state.slots[side] !== null) ? el('div', { cls: 'craft-row' }, small('You changed the slot limits under Advanced.'), button('Reset', () => { state.slots = { prefix: null, suffix: null }; showSlots(); refresh(); }, { key: 'slots-reset' })) : null,
        item.implicits?.length ? small(`Built in: ${item.implicits.map(tidyRange).join(' · ')}`) : null,
        body(),
        guesses.length ? small(`${plural(guesses.length, 'line')} marked “guess”: ${guesses.some(mod => mod.merged || mod.maybeSum) ? 'a plain copy adds equal stats together, so one line can be two stats. ' : ''}${item.advanced ? `Your Path of Building data lists ${guesses.length === 1 ? 'it' : 'them'} a little differently.` : 'Ctrl+Alt+C in game shows the exact lines.'}`) : null,
        item.mods.some(mod => state.stats.byTier.has(mod.id) && !filled.has(mod) && !staysPut(mod)) ? small('Dimmed stats are not on your list, or their tier is too low. A step may replace them.') : null,
      ]);
    }

    function modRow(item, mod, filled) {
      const known = state.stats.byTier.get(mod.id);
      const wanted = filled.has(mod);
      const above = goalAbove(mod, filled);
      const id = item.mods.indexOf(mod);
      const note = mod.status === 'unlisted' ? 'Not in your local data. It still takes up a slot.' : '';
      const guessed = mod.status === 'close';
      const flip = field => () => { mod[field] = mod[field] !== true; refresh(); };
      return el('div', { cls: `craft-mod${wanted ? ' is-wanted' : staysPut(mod) ? ' is-kept' : known ? ' is-extra' : ''}${mod.status === 'ask' ? ' is-asking' : ''}` },
        el('div', { cls: 'craft-mod-line' },
          known && known.family.tiers.length > 1 && (item.manual || guessed) ? tierSelect(item, mod, known, id) : el('span', { cls: 'craft-tier', text: mod.tier ? `T${mod.tier}` : '–', title: known ? `${known.tier.value} · needs item level ${known.tier.minIlvl}` : note }),
          el('span', { cls: 'craft-mod-text', text: `${mod.merged ? tidyRange(mod.label) : mod.label} ` }, guessed ? el('span', { cls: 'craft-flag', text: 'guess' }) : null,
            ...['fractured', 'crafted', 'desecrated'].filter(flag => mod[flag]).map(flag => el('span', { cls: 'craft-flag', text: capital(flag), title: flag === 'fractured' ? 'Permanent. Nothing can remove it.' : '' }))),
          wanted ? el('span', { cls: 'craft-ok', text: '✓', title: 'On your list' }) : known ? button(above ? `T${known.tier.tier} is fine` : '+ Want', () => { wantMod(mod); goalsChanged(); }, { cls: 'craft-mini', key: `want-mod:${id}`, title: above ? `Your list asks for a better ${above.name}. Click to accept this one.` : 'Keep this stat: add it to your list' }) : null,
          mod.fractured ? null : button(mod.mustKeep ? '🔒 Locked' : '🔓', flip('mustKeep'), { cls: `craft-mini${mod.mustKeep ? ' is-on' : ''}`, key: `lock:${id}`, title: mod.mustKeep ? 'Locked: no step may risk this stat' : 'Never risk this stat', attrs: { 'aria-pressed': mod.mustKeep === true, 'aria-label': `Never risk ${mod.label}` } }),
          item.manual ? button('❄', flip('fractured'), { cls: `craft-mini${mod.fractured ? ' is-on' : ''}`, key: `fracture:${id}`, title: 'Is this stat fractured?', attrs: { 'aria-pressed': mod.fractured === true, 'aria-label': `${mod.label} is fractured` } }) : null,
          button('✕', () => { item.mods = item.mods.filter(other => other !== mod); item.edited = true; refresh(); }, { cls: 'craft-mini', key: `drop:${id}`, title: 'Not on the item', attrs: { 'aria-label': `Remove ${mod.label}` } })),
        note ? small(note) : null,
        mod.status === 'ask' ? el('div', { cls: 'craft-question' }, el('span', { text: 'Is this a Prefix or Suffix?' }), ...SIDES.map(side => button(capital(side), () => answer(mod, side), { key: `side:${id}:${side}` }))) : null,
        mod.status === 'answered' && mod.choices ? button(`Move to ${SIDE_TITLES[mod.side === 'prefix' ? 'suffix' : 'prefix']}`, () => answer(mod, mod.side === 'prefix' ? 'suffix' : 'prefix'), { cls: 'craft-link', key: `move:${id}` }) : null);
    }

    function tierSelect(item, mod, { family }, id) {
      const select = el('select', { cls: 'craft-tier-pick', key: `tier:${id}`, title: 'Tier on your item. T1 is the best.', attrs: { 'aria-label': `Tier of ${mod.label}` }, on: { change: () => {
        const chosen = family.tiers.find(tier => tier.id === select.value);
        if (!chosen) return;
        // A pasted line keeps its real numbers; only its tier was in doubt.
        Object.assign(mod, tierFields(family, chosen), mod.status === 'manual' ? {} : { label: mod.label, status: 'matched' });
        item.edited = true;
        refresh();
      } } }, ...family.tiers.map(tier => el('option', { value: tier.id, text: `T${tier.tier} · ${tier.value}`, selected: tier.id === mod.id })));
      select.value = mod.id;
      return select;
    }

    // -----------------------------------------------------------------------
    // Drawing: wanted stats and the stat list
    // -----------------------------------------------------------------------
    function qualityChoices(goal) {
      const family = goal.keys.length === 1 ? state.stats.byKey.get(goal.keys[0]) : null;
      if (!family) return [['any', 'Any tier'], ['good', 'Good tier'], ['best', 'Best tier only']];
      const at = number => family.tiers.find(tier => tier.tier === number);
      const [best, good, worst] = [at(family.bestTier), at(family.goodTier), family.tiers[family.tiers.length - 1]];
      const orBetter = tier => `T${tier.tier} or better (${lowEnd(tier.value)}+)`;
      return [['any', `Any tier (${lowEnd(worst.value)}+)`], good && good !== worst ? ['good', `Good: ${orBetter(good)}`] : null, best && best !== good ? ['best', `Best: T${best.tier} only (${best.value})`] : null,
        ...family.tiers.filter(tier => ![worst, good, best].includes(tier)).map(tier => [String(tier.tier), `${orBetter(tier)}${tier.available ? '' : `, needs item level ${tier.minIlvl}`}`])].filter(Boolean);
    }

    function goalRow(goal) {
      const done = state.card?.progress?.goals.find(entry => entry.id === goal.id)?.done;
      const choices = qualityChoices(goal);
      const current = choices.some(([value]) => value === String(goal.quality)) ? String(goal.quality) : 'any';
      // Several "any of these" goals of one kind share one lowest tier.
      const twins = goalsLike(goal.keys);
      const select = el('select', { key: `quality:${goal.id}`, title: `Lowest tier you accept${twins.length > 1 ? `. Counts for every “${goal.name}” on your list` : ''}`, attrs: { 'aria-label': `Lowest tier for ${goal.name}` }, on: { change: () => {
        for (const twin of twins) twin.quality = /^\d+$/.test(select.value) ? Number(select.value) : select.value;
        goalsChanged();
      } } }, ...choices.map(([value, text]) => el('option', { value, text, selected: value === current })));
      select.value = current;
      return el('div', { cls: `craft-goal${done ? ' is-done' : ''}` }, el('span', { cls: `craft-side-tag is-${goal.side}`, text: capital(goal.side) }), el('span', { cls: 'craft-goal-name', text: goal.name }), select,
        el('span', { cls: 'craft-ok', text: done ? '✓' : '', title: done ? 'On the item now' : '' }),
        button('✕', () => dropGoal(goal), { cls: 'craft-mini', key: `goal-x:${goal.id}`, title: 'Take off the list', attrs: { 'aria-label': `Remove ${goal.name} from your list` } }));
    }

    function renderGoals() {
      const { stats, item, goals } = state;
      const follows = preset => preset.goals.length === goals.length && preset.goals.every((goal, index) => sameKeys(goal.keys, goals[index].keys));
      const filled = filledGoals();
      const loose = (item?.mods || []).filter(mod => stats.byTier.has(mod.id) && !filled.has(mod) && !goalAbove(mod, filled));
      redraw($('craft-presets'), [
        stats.presets.length ? small('Quick goals:') : null,
        ...stats.presets.map(preset => chip(preset.label, follows(preset), () => usePreset(preset), { key: `preset:${preset.id}`, title: preset.goals.map(goal => goal.name).join('\n') })),
        loose.length ? chip(`Keep what's on it (${loose.length})`, false, () => { loose.forEach(wantMod); goalsChanged(); }, { key: 'keep-all', cls: 'is-soft', title: loose.map(mod => mod.label).join('\n') }) : null,
      ]);
      const hint = !item?.baseId ? 'Paste an item or pick a base first. Every stat it can have then shows up here.' : stats.families.length ? 'Nothing on your list yet. Pick a quick goal, or click any stat below.' : '';
      redraw($('craft-goals'), goals.length ? goals.map(goalRow) : hint ? small(hint) : []);
    }

    const matches = (entry, words) => { const text = `${entry.name} ${entry.search || ''}`.toLowerCase(); return words.every(word => text.includes(word)); };

    // One click on the card adds the stat to the list.
    function statCard(entry) {
      const family = entry.key ? entry : null;
      const goal = { keys: family ? [family.key] : entry.keys, name: entry.name, side: entry.side, max: entry.max };
      const count = goalsLike(goal.keys).length;
      const top = family?.tiers.find(tier => tier.tier === family.bestTier);
      const range = !family ? `${entry.members.length} kinds` : family.source === 'essence' ? family.essences?.[0] || '' : family.available ? `up to ${highEnd(top?.value)}` : `needs item level ${family.needsLevel}`;
      const detail = family ? family.tiers.map(tier => `T${tier.tier}: ${tier.value}${tier.available ? '' : ` (item level ${tier.minIlvl})`}`) : entry.members;
      return el('div', { cls: `craft-stat${count ? ' is-on' : ''}${family && !family.available ? ' is-far' : ''}` },
        el('button', { type: 'button', cls: 'craft-stat-main', key: `want:${goal.keys.join('+')}`, title: detail.join('\n'), attrs: { 'aria-pressed': count > 0 }, on: { click: () => toggleGoal(goal) } },
          el('span', { cls: 'craft-stat-name', text: goal.name }), el('span', { cls: 'craft-stat-range', text: range }), el('span', { cls: 'craft-stat-add', text: count > 1 ? `✓ Wanted ×${count}` : count ? '✓ Wanted' : '+ Want' })),
        family ? button('On item', () => addOwned(family), { cls: 'craft-stat-own', key: `own:${family.key}`, title: 'Already on Item: yours has this stat now' }) : null);
    }

    function renderStats() {
      const { stats, item } = state;
      const words = wordsOf($('craft-stat-search').value);
      $('craft-stat-search').classList.toggle('hidden', !stats.families.length);
      if (!stats.families.length) { redraw($('craft-stats'), item?.baseId && stats.base ? small('This base has no stats to choose from.') : []); return; }
      redraw($('craft-stats'), SIDES.map(side => {
        const found = [...stats.flex, ...stats.families.filter(family => family.source === 'ordinary')].filter(entry => entry.side === side && matches(entry, words));
        const shown = words.length || state.showAll[side] ? found : found.slice(0, STATS_SHOWN);
        const special = Object.entries(SPECIAL_SOURCES).map(([source, title]) => {
          const rows = stats.families.filter(family => family.source === source && family.side === side && matches(family, words));
          return rows.length ? drawer(`${source}:${side}${words.length ? ':search' : ''}`, `${title} (${rows.length})`, rows.map(statCard), words.length > 0) : null;
        }).filter(Boolean);
        return el('div', { cls: 'craft-side' }, el('h4', { text: SIDE_TITLES[side] }), ...shown.map(statCard),
          !found.length && !special.length ? small(words.length ? `No ${side} matches.` : `This base has no ${side} stats.`) : null,
          shown.length < found.length ? button(`Show all ${found.length}`, () => { state.showAll[side] = true; renderStats(); }, { key: `more:${side}` }) : null, ...special);
      }));
    }

    // -----------------------------------------------------------------------
    // Drawing: budget and materials
    // -----------------------------------------------------------------------
    const unitSize = () => ($('craft-budget-unit').value === 'div' ? state.card?.divine || 1 : 1);
    function readBudget() {
      const value = numberFrom($('craft-budget'));
      Object.assign(state, { budget: value === null ? null : value * unitSize(), budgetTyped: value !== null });
      changed();
      replan();
    }
    const spentText = () => (state.card?.divine && state.spent >= state.card.divine ? `${(state.spent / state.card.divine).toFixed(1)} Div` : `${Number(state.spent.toFixed(1))} Ex`);

    function showBudget() {
      $('craft-budget').value = state.budget === null ? '' : String(Number((state.budget / unitSize()).toFixed(2)));
    }

    // Anything that is on, even partly, goes off first. Then it is all on.
    function flipSwitch(entry) {
      state.switches[entry.id] = entry.state === 'off';
      state.prefer = '';
      plan();
    }

    function renderBudget() {
      const presets = state.catalog?.budgetPresets || [];
      redraw($('craft-budget-presets'), presets.map(preset => chip(preset.label, preset.id === state.preset, () => {
        Object.assign(state, { preset: preset.id, switches: {}, prefer: '' });
        renderPriceStatus();
        plan();
      }, { key: `budget:${preset.id}`, title: preset.hint })));
      $('craft-budget-hint').textContent = presets.find(preset => preset.id === state.preset)?.hint || '';
      if (document.activeElement !== $('craft-budget')) showBudget();
      $('craft-spent').textContent = state.spent > 0 ? `Spent so far: ${spentText()}` : '';
      const materials = state.card?.materials || [];
      const ssf = state.preset === 'ssf';
      $('craft-budget-row').classList.toggle('hidden', ssf);
      const quick = QUICK_SWITCHES.map(id => materials.find(entry => entry.id === id)).filter(entry => entry && entry.exalted !== null);
      redraw($('craft-switches'), quick.map(entry => {
        const allowed = entry.state !== 'off';
        return chip(`${allowed ? '✓' : '✕'} ${entry.label.replace(/ \(choose a side\)$/, '')}${ssf ? '' : ` · ${entry.price}`}`, allowed, () => flipSwitch(entry), { key: `switch:${entry.id}`, cls: 'is-switch', title: [allowed ? 'Allowed. Click to exclude.' : 'Excluded. Click to allow.', entry.optional].filter(Boolean).join('\n') });
      }));
      const groups = new Map();
      for (const entry of materials) groups.set(entry.group, [...(groups.get(entry.group) || []), entry]);
      redraw($('craft-materials'), [...groups].map(([group, entries]) => el('div', { cls: 'craft-material-group' }, el('h5', { text: group }), ...entries.map(entry => el('label', { cls: 'craft-check', title: entry.items.map(material => `${material.on ? '✓' : '✕'} ${material.name}: ${material.price}`).join('\n') },
        el('input', { type: 'checkbox', checked: entry.state !== 'off', indeterminate: entry.state === 'some', key: `box:${entry.id}`, on: { change: () => flipSwitch(entry) } }),
        el('span', { text: entry.label }), ssf ? null : small(`${entry.price}${entry.saved ? ' (saved)' : ''}`))))));
    }

    // -----------------------------------------------------------------------
    // Drawing: what changed, and the next step
    // -----------------------------------------------------------------------
    function renderDiff() {
      const { diff } = state;
      const host = $('craft-diff');
      host.classList.toggle('hidden', !diff);
      if (!diff) { redraw(host, []); return; }
      const tone = change => (change.lost ? 'bad' : change.wanted ? 'good' : ['removed', 'downgraded'].includes(change.type) ? 'muted' : 'info');
      redraw(host, [
        el('strong', { text: diff.headline }),
        ...(diff.changes || []).map(change => el('div', { cls: `craft-change tone-${tone(change)}` }, el('span', { cls: 'craft-change-verb', text: change.verb }), el('span', { text: change.from ? `${change.from} → ${change.label}` : change.label }), change.wanted ? el('span', { cls: 'craft-ok', text: '✓ wanted' }) : null)),
        diff.paid ? small(`${diff.budgetMoved ? 'Taken off your budget' : 'This step cost'}: ${diff.paid}.`)
          : diff.kind !== 'same' ? null : !diff.changes.length && !diff.rarity && !diff.flags?.length ? small('Used the orb already? Hover the item in game, press Ctrl+Alt+C again, then paste.')
            : diff.changes.length && state.budget !== null && state.preset !== 'ssf' ? small('This was not the suggested step, so your budget was left alone. Change it in step 3 if you spent something.') : null,
        diff.kind === 'other' && state.undo ? button('Undo: back to the last item', restore, { key: 'undo-item' }) : null,
      ]);
    }

    const badge = ({ badge: text, tone }) => el('span', { cls: `craft-badge tone-${tone}`, text });
    const tipList = (tips, title) => (tips?.length ? el('div', { cls: 'craft-tips' }, el('h5', { text: title }), el('ul', {}, ...tips.map(text => el('li', { text })))) : null);
    const ideaButtons = ideas => (ideas?.length ? el('div', { cls: 'craft-ideas' }, el('h5', { text: 'Make it easier' }), ...ideas.map(idea => el('button', { type: 'button', cls: 'craft-idea', key: `idea:${idea.label}`, on: { click: () => applyIdea(idea) } }, el('strong', { text: idea.label }), small(idea.detail)))) : null);

    function problemRow(problem) {
      const goal = state.goals.find(entry => entry.id === problem.goal);
      const locked = state.item?.mods[problem.unlock];
      return el('div', { cls: 'craft-problem' }, el('p', { text: problem.message }), locked ? button('Unlock the line', () => { locked.mustKeep = false; goalsChanged(); }, { key: 'unlock' }) : null, goal ? button(`Remove ${goal.name}`, () => dropGoal(goal)) : null,
        problem.field === 'ilvl' ? button('Set the item level', () => findKey($('craft-item'), 'ilvl')?.focus?.()) : null);
    }

    function stepCard(card) {
      const { step, picked, alternatives, budget } = card;
      const { odds, cost } = step;
      const restart = step.id === 'restart';
      const stay = restart ? alternatives.find(entry => entry.id !== 'restart') : null;
      const tile = (title, value, hint) => el('div', { cls: 'craft-tile', title: hint }, small(title), el('strong', { text: value }));
      const branch = (title, side, tone) => (side ? el('div', { cls: `craft-branch tone-${tone}` }, el('h5', { text: `${title}${side.chance === '100%' ? '' : ` (${side.chance})`}` }), el('p', { text: side.text }), small(`Next: ${side.next}`)) : null);
      return el('div', { cls: 'craft-hero' },
        el('div', { cls: 'craft-row' }, el('span', { cls: 'craft-kicker', text: 'Do this next' }), card.progress ? small(`${card.progress.done} of ${card.progress.total} stats done`) : null, odds.natural || odds.meaning ? null : badge(odds)),
        picked ? el('div', { cls: 'craft-tip' }, el('span', { text: `Your pick. Recommended: ${picked.title} (typical cost ${picked.typical}).` }), button('Use the recommended step', () => choose(''), { key: 'recommended' })) : null,
        el('h3', { text: step.title }), el('p', { cls: 'craft-why', text: step.why }),
        el('ol', { cls: 'craft-checklist' }, ...step.checklist.map(text => el('li', { text }))),
        ...step.interlocks.map(note => el('div', { cls: `craft-interlock tone-${note.tone}` }, note.title ? el('strong', { text: `${note.title} ` }) : null, el('span', { text: note.text }))),
        odds.natural || odds.meaning ? el('div', { cls: `craft-odds tone-${odds.tone}` }, odds.natural ? el('strong', { text: odds.natural }) : null, badge(odds), odds.meaning ? el('span', { text: odds.meaning }) : null, BASIS[odds.basis] ? el('span', { cls: 'craft-basis', text: BASIS[odds.basis], title: odds.note }) : null) : null,
        el('div', { cls: 'craft-tiles' }, tile('This step', cost.step.text, cost.items.map(item => `${item.quantity}× ${item.name}: ${item.price}`).join('\n')), tile('Typical Cost', cost.typical.text, 'To finish the whole list. Half of all crafts cost less.'), tile('Unlucky Safe Cost', cost.unlucky.text, 'To finish the whole list. 9 in 10 crafts cost less.')),
        cost.note ? small(cost.note) : null,
        budget ? el('p', { cls: `craft-budget-line tone-${budget.tone}`, text: budget.text }) : null,
        restart ? null : el('div', { cls: 'craft-branches' }, branch('If It Hits', step.hit, 'good'), branch('If It Misses', step.miss, 'bad')),
        el('div', { cls: 'craft-row' }, restart ? button('I have a fresh base', freshBase, { cls: 'btn btn-primary', key: 'hero-fresh' }) : null,
          button('📋 Paste the result (Ctrl+Alt+C)', pasteFromGame, { cls: `btn ${restart ? 'btn-secondary' : 'btn-primary'}`, key: 'hero-paste' }),
          stay ? button(`One more try on this one: ${stay.title} (typical ${stay.typical})`, () => choose(stay.key), { cls: 'btn btn-secondary', key: 'hero-stay' }) : null));
    }

    function stepDetails(card) {
      const { roadmap = [], shopping = [], alternatives = [] } = card;
      return [
        ideaButtons(card.ideas), tipList(card.tips, 'Good to know'),
        roadmap.length > 1 ? drawer('roadmap', `Full roadmap (${plural(roadmap.length, 'step')})`, [small('The most likely way there. It adjusts every time you paste.'), el('ol', { cls: 'craft-roadmap' }, ...roadmap.map(entry => el('li', {}, el('strong', { text: entry.title }), el('span', { text: entry.aim }), small([entry.odds, entry.ifMiss ? `If it misses: ${entry.ifMiss}` : ''].filter(Boolean).join(' · ')))))]) : null,
        shopping.length ? drawer('shopping', 'What an average run uses', [el('ul', { cls: 'craft-shopping' }, ...shopping.map(entry => el('li', { title: (entry.others || []).join('\n') }, el('span', { text: [entry.amount, entry.name].filter(Boolean).join(' ') }), small(entry.price)))), small(`Average total: ${card.step.cost.average.text}. A few very unlucky runs pull it above the Typical Cost.`)]) : null,
        alternatives.length ? drawer('others', `Other good steps (${alternatives.length})`, alternatives.map(entry => el('div', { cls: 'craft-alternative' }, el('div', {}, el('strong', { text: entry.title }), small([entry.odds, `typical ${entry.typical}, unlucky ${entry.unlucky}`, entry.recommended ? 'Recommended.' : entry.compare].filter(Boolean).join(' · '))), button('Do this instead', () => choose(entry.recommended ? '' : entry.key), { key: `alt:${entry.key}` })))) : null,
        drawer('sure', 'How sure are these numbers?', [el('ul', { cls: 'small' }, ...[card.step.odds.note, ...(card.assumptions || []), card.ruleNote].filter(Boolean).map(text => el('li', { text })))]),
      ];
    }

    function renderCard() {
      let { card } = state;
      if (card?.status === 'needs-item' && state.item) card = { ...card, headline: 'Pick the closest base', message: 'Choose it in step 1. Your stats are read right after that.' };
      renderDiff();
      if (card?.disclaimer) $('craft-disclaimer').textContent = card.disclaimer;
      if (!card) { redraw($('craft-plan'), []); return; }
      redraw($('craft-plan'), card.status === 'ready' ? [stepCard(card), ...stepDetails(card)] : el('div', { cls: `craft-hero is-${card.status}` }, el('h3', { text: card.headline }), card.message ? el('p', { text: card.message }) : null,
        ...(card.problems || []).map(problemRow), ideaButtons(card.ideas), tipList(card.tips, 'Before you go')));
    }

    // -----------------------------------------------------------------------
    // Drawing: advanced
    // -----------------------------------------------------------------------
    function fillSelect(select, rows, value) {
      if (document.activeElement === select) return;
      redraw(select, rows.map(([id, text]) => el('option', { value: id, text, selected: id === value })));
      select.value = value;
    }

    function renderAdvanced() {
      const methods = state.card?.methods || [];
      fillSelect($('craft-method'), [['', 'Recommend the best one'], ...methods.map(entry => [entry.key, `${entry.title} (typical ${entry.typical})`])], methods.some(entry => entry.key === state.prefer) ? state.prefer : '');
      const names = [...new Set((state.card?.materials || []).flatMap(entry => entry.items.map(material => material.name)))].filter(name => name !== 'Exalted Orb');
      const current = $('craft-price-name').value;
      fillSelect($('craft-price-name'), names.map(name => [name, name]), names.includes(current) ? current : names[0] || '');
      redraw($('craft-own-prices'), Object.entries(state.ownPrices).map(([name, exalted]) => chip(`${name}: ${exalted} Ex ✕`, true, () => { delete state.ownPrices[name]; plan(); }, { title: 'Remove your price', key: `own-price:${name}` })));
    }

    function renderAll() {
      renderItem();
      renderPicker();
      renderGoals();
      renderStats();
      renderBudget();
      renderCard();
      renderAdvanced();
    }

    // -----------------------------------------------------------------------
    // Events
    // -----------------------------------------------------------------------
    function clearAll() {
      if (!state.item && !state.goals.length && state.budget === null) return;
      remember();
      forgetItem();
      Object.assign(state, { item: null, rawText: '', goals: [], diff: null, budget: null, budgetTyped: false, spent: 0, card: null });
      Object.assign(state.picker, { open: true, group: '', slot: '', style: '', rows: [], note: '' });
      $('craft-base-search').value = '';
      $('craft-stat-search').value = '';
      notice('Ready for a new craft. Your materials and prices stay as they were.', { undo: true });
      refresh();
    }

    function numberFrom(input, { max = Infinity, whole = false } = {}) {
      const value = Number(input.value);
      return String(input.value).trim() !== '' && Number.isFinite(value) && value >= 0 && value <= max && (!whole || Number.isInteger(value)) ? value : null;
    }

    function addByHand() {
      const label = $('craft-hand-text').value.trim();
      if (!label || !state.item?.baseId) { notice(label ? 'Paste an item or pick a base first.' : 'Type the stat as it is shown in game.', { tone: 'warn' }); return; }
      addPresent({ label, side: $('craft-hand-side').value === 'suffix' ? 'suffix' : 'prefix', reqLevel: numberFrom($('craft-hand-level'), { max: 100, whole: true }), status: 'unlisted' });
      $('craft-hand-text').value = '';
    }

    function setOwnPrice() {
      const value = numberFrom($('craft-price-value'));
      if (!$('craft-price-name').value || value === null) { $('craft-price-value').focus?.(); return; }
      state.ownPrices[$('craft-price-name').value] = value;
      $('craft-price-value').value = '';
      plan();
    }

    async function openCraftOfExile() {
      try {
        const result = await craftApi.openCraftOfExile(state.rawText);
        $('craft-coe-note').textContent = result?.ok ? result.manualPaste ? result.message || 'Opened Craft of Exile. Paste your item there.' : 'Opened your item in the browser.' : result?.error || 'Craft of Exile could not be opened.';
      } catch (error) { $('craft-coe-note').textContent = `Craft of Exile could not be opened: ${error.message}`; }
    }

    function init() {
      state.league = getLeague?.() || FALLBACK_LEAGUE;
      if (!craftApi) { redraw($('craft-plan'), el('p', { cls: 'craft-problem', text: 'The Craft Helper is not available in this build.' })); return; }
      const on = (id, event, handler) => $(id).addEventListener(event, handler);
      on('craft-paste-btn', 'click', pasteFromGame);
      on('craft-reset', 'click', clearAll);
      on('craft-price-status', 'click', () => refreshPrices({ force: true }));
      // Always works. With something missing, the card says what to do.
      on('craft-find', 'click', () => plan({ show: true }));
      on('craft-base-search', 'input', () => { state.picker.all.clear(); loadBases(); });
      on('craft-base-search', 'keydown', async event => {
        if (event.key !== 'Enter') return;
        await loadBases();
        if (state.picker.rows.length) pickBase(state.picker.rows[0]);
      });
      on('craft-stat-search', 'input', renderStats);
      on('craft-paste-text', 'input', async event => {
        const text = $('craft-paste-text').value;
        if ((COPIED_ITEM.test(text) || text.trim() && event.inputType === 'insertFromPaste') && await loadText(text)) $('craft-paste-text').value = '';
      });
      on('craft-budget', 'input', readBudget);
      // "5", then Div: the player means 5 Div. An amount the app counted down is converted.
      on('craft-budget-unit', 'change', () => { if (state.budgetTyped) readBudget(); else showBudget(); });
      on('craft-method', 'change', () => choose($('craft-method').value));
      on('craft-base-cost', 'input', () => { state.baseCost = numberFrom($('craft-base-cost')) ?? 1; replan(); });
      on('craft-league', 'change', () => { state.league = $('craft-league').value; priceTried = 0; plan(); });
      on('craft-price-add', 'click', setOwnPrice);
      for (const side of SIDES) on(`craft-${side}-cap`, 'change', () => { state.slots[side] = numberFrom($(`craft-${side}-cap`), { max: 6, whole: true }); changed(); renderItem(); plan(); });
      on('craft-hand-add', 'click', addByHand);
      on('craft-data-refresh', 'click', async () => { state.catalog = null; if (await loadCatalog()) refresh(); });
      on('craft-coe', 'click', openCraftOfExile);
      // Ctrl+V anywhere on this page. A copied item always loads, even while a
      // field has the focus. Any other text goes into that field as usual.
      document.addEventListener('paste', event => {
        const { target } = event;
        if ($('tab-craft').classList.contains('hidden') || target === $('craft-paste-text') ||
            $('craft-details')?.contains?.(target)) return;
        const text = event.clipboardData?.getData('text') || '';
        const typing = target?.tagName === 'TEXTAREA' || target?.tagName === 'INPUT' && target.type !== 'checkbox';
        if (!text.trim() || typing && !COPIED_ITEM.test(text)) return;
        event.preventDefault?.();
        loadText(text);
      });
    }

    async function onTabOpened() {
      if (!craftApi) return;
      const before = state.catalog;
      if (!before) {
        state.league = getLeague?.() || FALLBACK_LEAGUE;
        if (!Array.from($('craft-league').options || []).some(option => option.value === state.league)) $('craft-league').append(el('option', { value: state.league, text: state.league }));
        $('craft-league').value = state.league;
      }
      if (!await loadCatalog()) return;
      renderPriceStatus();
      if (state.catalog === before && state.card) { refreshPrices(); return; }
      await refresh();
    }

    return { init, onTabOpened };
  }

  window.createCraftHelper = createCraftHelper;
})();


/* The current Craft tab. The old constructor above is kept for legacy parser
   fixtures, not mounted by the app when this guided tab is present. */
(() => {
  'use strict';
  const STORE = 'craft-guided-project-v2';
  const SNAPSHOT = 'craft-guided-market-v2';
  const groups = [
    ['One hand', /one hand|dagger|wand|sceptre|spear/i],
    ['Two hands', /two hand|crossbow|^bows?$|quartersta|^staves$|talisman|trap/i],
    ['Off hand', /shield|targe|buckler|foci|quiver/i],
    ['Armour', /helmet|body armou?r|glove|boot/i],
    ['Jewellery', /ring|amulet|belt|jewel/i],
  ];
  const MATERIALS = ['Orb of Transmutation','Greater Orb of Transmutation','Perfect Orb of Transmutation',
    'Orb of Augmentation','Greater Orb of Augmentation','Perfect Orb of Augmentation','Regal Orb','Greater Regal Orb',
    'Perfect Regal Orb','Exalted Orb','Greater Exalted Orb','Perfect Exalted Orb','Orb of Alchemy','Chaos Orb',
    'Greater Chaos Orb','Perfect Chaos Orb','Orb of Annulment','Fracturing Orb','Incurable Hide','Sanguine Iron',
    'Omen of Whittling','Omen of Greater Exaltation','Divine Orb','Vaal Orb',"Hinekora's Lock",'Mirror of Kalandra'];
  const special = new Set(["Hinekora's Lock",'Mirror of Kalandra']);
  const WORDS = Object.freeze({
    NO_ITEM:'No item found. Hover it in game, press Ctrl+C, then paste here.',
    SHORT_TEXT:'This text is missing details. Copy the item from the game with Ctrl+C.',
    UNIDENTIFIED:'Identify the item in game, then copy and paste it again.',
    LOCKED_ITEM:'This item cannot be crafted any further.',
    LOCKED_STAT:'One stat is locked for good, so you cannot use the bench on this item.',
    UNKNOWN_STAT:'One stat could not be read. It still takes up a slot. Check the copy before you continue.',
    UNREACHABLE:'Nothing can finish with these choices. Try a lower number or allow an Exalted Orb.',
    BASE_NOT_FOUND:'The game copy does not match a known base. Pick the base first or try a fresh copy.',
    BUDGET_SMALL:'This budget may not cover the job. Raise it or look for a safer plan.',
    OLD_PRICE:'These prices are from an earlier hour. Check the hour before spending.',
    NO_PRICE:'There is no recent price for this. Enter one, or leave it out.',
    OFFLINE:'Offline. Use your saved or entered prices.',
    PATCH:'New patch. These odds may be out of date.',
    WORKING:'Still working out the best price.',
    OVER_BUDGET:'That is a lot for one item. Drop one goal or loosen it.',
    NO_ODDS:'Random. No reliable odds yet.',
    PAUSED:'The longer check waits until you are in town or your hideout.',
    NO_CONVERGENCE:'There is no reliable answer for these choices yet. Try fewer goals.',
    REPLAN_REQUIRED:'This copy needs a fresh plan before you use another currency.',
    UNVERIFIED_ITEM:'Check the full in-game copy before you use another currency.',
    WORKER_STOPPED:'The longer check ended. Try fewer goals, or start again.',
    UNAVAILABLE:'This part of Craft Helper is not available right now.',
    UNVERIFIED_TRANSITION:'There is not enough information to show a safe next step.',
    INPUT:'Check this item and your choices, then try again.',
  });
  const DISCLOSURE = 'Pressing F3 while hovering an item in game reads that item once. You can also press Ctrl+C in game and paste it here.';
  const FOOT = "This product isn't affiliated with or endorsed by Grinding Gear Games in any way.";
  const number = x=>typeof x==='number'&&Number.isFinite(x);
  const fmt=x=>number(x)?new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(x):'';
  const cost=x=>number(x)?fmt(x)+' Ex':'No reliable price';
  const text=x=>String(x??'');
  const list=x=>Array.isArray(x)?x:[];
  function wordsFor(p){
    if(!number(p)||p<=0)return WORDS.NO_ODDS;
    if(p>=1)return 'Certain';
    if(p>=.99)return 'Almost certain';
    if(p<.009)return 'Very unlikely';
    const options=p>.5?[[1,2],[3,5],[2,3],[3,4],[4,5],[9,10],[19,20]]:
      p>=.1?[[1,2],[2,5],[1,3],[3,10],...Array.from({length:7},(_,i)=>[1,4+i])]:
      [12,15,20,30,50,100].map(n=>[1,n]);
    const pair=p>.5?options.filter(([a,b])=>a/b<=p).at(-1):
      [...options].sort((a,b)=>Math.abs(a[0]/a[1]-p)-Math.abs(b[0]/b[1]-p))[0];
    return 'Roughly '+pair[0]+' in '+pair[1];
  }
  const goalId=g=>g.side+'|'+g.families.join('|');
  const identity=i=>[i.baseId,i.itemLevel,i.ownerKey||''].join('|');
  let gen=0;
  function createGuidedCraftHelper({document,craftApi,readClipboard,copyClipboard,storage,getLeague,getCraftPriceSnapshot}){
    const $=id=>document.getElementById(id);
    const state={screen:'start',active:false,group:'',itemClass:'',base:null,level:null,levels:[],goals:[],
      market:null,prices:{},budget:null,basePrice:null,finPrice:null,presets:{},bans:new Set(),priceOf:{},spent:0,
      item:null,raw:'',receipt:null,plans:[],ranking:null,risk:null,step:null,choice:null,pinned:false,
      pending:null,score:null,variantReplan:false,newId:0,revision:0,pasteRev:0,busy:false,confirming:null,bestAsked:false,progressOff:null};
    function getStored(key){try{return JSON.parse(storage?.getItem(key)||'null');}catch{return null;}}
    function put(key,value){try{storage?.setItem(key,JSON.stringify(value));}catch{}}
    function notify(message){const node=$('craft-v2-status');if(node)node.textContent=message||'';}
    function el(tag,value='',attrs={},children=[]){
      const n=document.createElement(tag);
      if(value!==null)n.textContent=text(value);
      for(const [k,v] of Object.entries(attrs))if(v!==null&&v!==false&&v!==undefined)n.setAttribute(k,v===true?'':text(v));
      for(const child of children)if(child)n.append(child);
      return n;
    }
    function button(label,action,{primary=false,id,pressed}={}){
      const b=el('button',label,{id,type:'button',class:'btn '+(primary?'btn-primary craft-v2-primary':'btn-secondary'),'aria-pressed':pressed===undefined?undefined:String(pressed)});
      b.addEventListener('click',async ()=>{
        try{await action();}catch{notify(WORDS.UNAVAILABLE);}
      });
      return b;
    }
    const note=(label)=>el('p',label,{class:'craft-v2-note'});
    function field(title, type, value, changed, options={}){
      const name='craft-v2-field-'+(++state.newId);
      const n=el('input','',{type,id:name,...options});
      n.value=value??'';
      n.addEventListener('input',()=>changed(n.value));
      return el('label',title,{for:name,class:'craft-v2-field'},[n]);
    }
    const commandRow=(...parts)=>el('div',null,{class:'craft-v2-actions'},parts);
    function show(screen,focus=true){state.screen=screen;render(focus);}
    function cancel(){
      state.revision++;
      state.pending=null;state.busy=false;state.receipt=null;state.step=null;state.risk=null;state.plans=[];state.ranking=null;state.variantReplan=false;state.score=null;
      return Promise.resolve(craftApi?.cancelV2?.()).catch(()=>{});
    }
    const expirePlan=()=>{ if(state.pending||state.step||state.plans.length||state.busy)void cancel(); };
    function saveProject(){
      if(!state.base||!state.level||!state.goals.length)return;
      put(STORE,{v:2,baseId:state.base.id,itemClass:state.itemClass,pool:state.base.pool,level:state.level,
        label:state.base.name.slice(0,80),basePrice:state.basePrice,finPrice:state.finPrice,budget:state.budget,spent:state.spent,
        goals:state.goals.map(g=>({side:g.side,families:g.families,minLevel:g.minLevel,count:1,label:g.label})),
        bans:[...state.bans].slice(0,120)});
    }
    const title=(label)=>el('h3',label,{tabindex:'-1',class:'craft-v2-title'});
    function header(label,back){
      return el('div',null,{},[back?button('Back',back):null,title(label)]);
    }
    async function catalog(input){
      if(!craftApi?.catalogV2)return {rows:[],pages:1};
      const x=await craftApi.catalogV2(input);
      return x?.ok?x:{rows:[],pages:1};
    }
    function paging(rows,step){
      if(!(rows.pages>1))return null;
      return commandRow(rows.page>0?button('Previous',()=>step(rows.page-1)):null,
        note('Page '+(rows.page+1)+' of '+rows.pages),rows.page+1<rows.pages?button('Next choices',()=>step(rows.page+1)):null);
    }
    async function chooseGroup(group, page=0){
      const x=await catalog({mode:'classes'});
      state.group=group;
      state.classes=list(x.rows).filter(c=>groups.find(row=>row[0]===group)?.[1].test(c));
      state.classPage={page,pages:Math.ceil(state.classes.length/8)};
      show('class');
    }
    async function chooseClass(itemClass,page=0){
      state.itemClass=itemClass;
      state.modes=await catalog({mode:'kinds',itemClass,page});
      show('kind');
    }
    async function otherBases(page=0){
      state.more=await catalog({mode:'bases',itemClass:state.itemClass,pool:state.base.pool,page});
      show('base');
    }
    async function chooseBase(base,level=null){
      await cancel();
      state.manualLevels=[];
      const changed=state.base?.pool!==base.pool||state.base?.id!==base.id;
      if(changed){state.item=null;state.raw='';state.goals=[];state.spent=0;state.bestAsked=false;}
      state.base=base;
      state.level=level||base.itemLevel;
      state.stats=await catalog({mode:'goals',baseId:base.id});
      state.levels=await verifiedLevels();
      show(level?'goals':'level');
    }
    async function verifiedLevels(){
      if(!state.base)return [];
      const floor=Math.max(state.base.itemLevel||1,...state.goals.map(g=>g.minLevel||1));
      const rows=[...list(state.market?.baseLevels?.[state.base.id]),...list(state.manualLevels)];
      const proved=list(rows).filter(r=>Number.isInteger(r.itemLevel)&&r.itemLevel>=floor&&r.itemLevel<=100&&number(r.craftCost)&&number(r.basePrice));
      const result=proved.length>1&&craftApi?.levelsV2?await craftApi.levelsV2(proved):null;
      const compared=list(result?.rows);
      const best=[...compared].sort((a,b)=>a.total-b.total)[0];
      const stepped=[{itemLevel:floor, title:'Lowest that can work'}, best&&{...best,title:'Best value'},
        floor<=82?{itemLevel:82,title:'Level 82'}:null].filter(Boolean);
      const keep=new Map();
      for(const row of stepped){const priced=compared.find(x=>x.itemLevel===row.itemLevel);
        keep.set(row.itemLevel,{...priced,...row,worthPayingUpToForBase:priced?.worthPayingUpToForBase??null});
      }
      return [...keep.values()].slice(0,3);
    }
    async function findStats(query,page=0){
      const seq=++state.revision;
      const x=await catalog({mode:'goals',baseId:state.base.id,query,page});
      if(seq!==state.revision)return;
      state.query=query;state.stats=x;
      render(false);
    }

    function checkedPrice(value){
      if(value==null||(typeof value==='string'&&!value.trim()))return null;
      const x=Number(value);
      return number(x)&&x>=0&&x<=1e9?x:null;
    }
    const sourceKey=()=>String(getLeague?.()||'').trim().slice(0,90);
    function acceptSnapshot(doc){
      const hour=doc?.hour, now=Math.floor(Date.now()/1000);
      if(!doc||doc.source!=='GGG Currency Exchange'||doc.league!==sourceKey()||!Number.isSafeInteger(hour)||hour%3600||
        hour>=Math.floor(now/3600)*3600||now-hour>48*3600||!doc.quotes||Array.isArray(doc.quotes))return null;
      const quotes=Object.fromEntries(Object.entries(doc.quotes).slice(0,300).filter(([k,v])=>k.length<=110&&number(v?.buy)&&v.buy>=0)
        .map(([name,v])=>[name,{buy:v.buy,units:number(v.units)?v.units:null,high:number(v.high)?v.high:null,
          stale:v.stale===true,thin:v.thin===true}]));
      return {hour,league:doc.league,source:doc.source,quotes,patchChanged:doc.patchChanged===true,
        gold:number(doc.gold)?doc.gold:null,baseLevels:doc.baseLevels&&typeof doc.baseLevels==='object'?doc.baseLevels:null};
    }
    function priceStatus(){
      const node=$('craft-v2-price-status');
      if(node)node.textContent=state.market?'Prices from '+new Date(state.market.hour*1000).toISOString().slice(11,16)+' UTC':'No saved prices';
    }
    async function refreshPrices({ manualAction = true } = {}){
      if(typeof getCraftPriceSnapshot!=='function'){notify(WORDS.OFFLINE);if(manualAction)show('limits');return;}
      const tag=state.revision,league=sourceKey();
      const result=acceptSnapshot(await getCraftPriceSnapshot({league,manualAction}).catch(()=>null));
      if(tag!==state.revision||league!==sourceKey())return;
      if(!result){if(manualAction)notify(WORDS.OFFLINE);return;}
      if(state.market&&state.market.hour>=result.hour){if(manualAction)notify('Those are the latest saved prices.');return;}
      state.market=result;
      put(SNAPSHOT,{hour:result.hour,league:result.league,source:result.source,quotes:result.quotes,
        patchChanged:result.patchChanged,gold:result.gold});
      priceStatus();
      if(result.patchChanged)notify(WORDS.PATCH);
      else if(Date.now()/1000-result.hour>3*3600)notify(WORDS.OLD_PRICE);
      if(state.active&&state.step&&!state.presets.noTrade)await submit({refresh:true});
    }
    function selectBand(f,row){
      if(row.level>state.level){
        state.suggestedLevel=row.level;
        notify(f.label+' needs item level '+row.level+'.');
        render(false);
        return;
      }
      const g={side:f.side,families:[f.id],minLevel:row.level,label:f.label,count:1,display:row.text};
      const existing=state.goals.findIndex(x=>goalId(x)===goalId(g));
      const side=state.goals.filter(x=>x.side===g.side).length;
      const lim=list(state.item?.limits||state.base?.limits)[g.side==='suffix'?1:0]??3;
      if(existing<0&&(side>=lim||state.goals.length>=6)){notify('There is no free '+g.side+' slot. Remove a goal to make room.');render(false);return;}
      expirePlan();
      if(existing<0)state.goals.push(g);else state.goals.splice(existing,1,g);
      state.suggestedLevel=null;
      saveProject();render(false);
    }
    function removeGoal(g){
      expirePlan();
      state.goals=state.goals.filter(x=>goalId(x)!==goalId(g));saveProject();render(false);
    }
    const fingerprint = row=>[row.side,row.id||row.group||row.label,row.hidden||false,row.mark||''].join('|');
    function diffPastes(before,after,cut){
      if(!before)return {kind:'first',message:''};
      if(identity(before)!==identity(after))return {kind:'other',message:'This looks like a different item. Track it instead?'};
      const prior=new Map(list(before.observed).map(x=>[fingerprint(x),x]));
      const later=new Map(list(after.observed).map(x=>[fingerprint(x),x]));
      const added=[...later].filter(([k])=>!prior.has(k)).map(([,x])=>x);
      const removed=[...prior].filter(([k])=>!later.has(k)).map(([,x])=>x);
      const changed=[...later].filter(([k,x])=>prior.has(k)&&prior.get(k).label!==x.label).map(([,x])=>x);
      if(!added.length&&!removed.length&&!changed.length&&before.rarity===after.rarity)return {kind:'same',message:'Nothing has changed yet. Did the currency go on this item?'};
      const expected=/Chaos|Essence|Alloy/i.test(cut)?added.length===1&&removed.length<=1:
        /Annulment/i.test(cut)?removed.length===1&&!added.length:
        /Divine/i.test(cut)?!added.length&&!removed.length&&changed.length>0:
        /Regal|Transmutation|Augmentation|Exalt/i.test(cut)?added.length>=1&&added.length<=2&&!removed.length:null;
      const win=added.some(x=>state.goals.some(g=>g.side===x.side&&g.families.includes(x.group)&&x.level>=g.minLevel));
      if(expected===false)return {kind:'unexpected',message:'That is not what we expected. The new copy is what matters.'};
      if(win)return {kind:'win',message:'Hit: '+(added.find(x=>state.goals.some(g=>g.families.includes(x.group)))?.label||'a stat you wanted')+'.'};
      if(removed.some(x=>state.goals.some(g=>g.families.includes(x.group))))return {kind:'miss',message:'A stat you wanted is gone. Check the next step.'};
      return {kind:'miss',message:added.length?'Missed. Added: '+added[0].label+'.':'The values changed. The new copy is what matters.'};
    }
    async function readOnce(){
      if(state.reading)return;
      state.reading=true;
      try{
        if(typeof readClipboard!=='function'){notify(WORDS.NO_ITEM);return;}
        await loadPaste(await readCraftClipboardOnce(readClipboard));
      }finally{state.reading=false;}
    }
    async function loadPaste(raw){
      const p=++state.pasteRev;
      if(typeof raw!=='string'||!raw.trim()){notify(WORDS.NO_ITEM);return;}
      if(!craftApi?.pasteV2){notify(WORDS.UNAVAILABLE);return;}
      if(raw.length>16000){notify(WORDS.SHORT_TEXT);return;}
      const out=await craftApi.pasteV2(raw);
      if(p!==state.pasteRev||!state.active)return;
      if(!out?.ok){notify(WORDS[out?.code]||WORDS.INPUT);if(out?.code==='UNKNOWN_STAT')state.editor=true;render(false);return;}
      const previous=state.item||(state.base&&state.step?{baseId:state.base.id,itemLevel:state.level,
        ownerKey:'',observed:[],rarity:'Normal'}:null);
      const diff=diffPastes(previous,out.item,state.step?.click?.use||'');
      if(diff.kind==='other'){
        state.confirming={item:out.item,raw};notify(diff.message);render(false);return;
      }
      if(diff.kind==='same'){notify(diff.message);return;}
      return acceptPaste(out.item,raw,diff);
    }
    async function acceptPaste(item,raw,diff={kind:'first',message:''}){
      state.confirming=null;
      const epoch=state.pasteRev;
      const same=state.item?identity(state.item)===identity(item):
        state.base?.id===item.baseId&&state.level===item.itemLevel;
      const hasPlan=Boolean(state.step);
      const consumed=state.step?.click?.cost;
      if(!same){
        await cancel();
        if(!state.active||epoch!==state.pasteRev)return;
        state.base={id:item.baseId,pool:item.pool,name:item.name,itemClass:item.itemClass,
          itemLevel:item.itemLevel,limits:item.limits};
        state.itemClass=item.itemClass;state.level=item.itemLevel;state.spent=0;state.bestAsked=false;state.goals=[];
      }
      state.item=item;state.raw=raw;
      if(item.observed.some(x=>x.locked)&&!diff.message)notify(WORDS.LOCKED_STAT);
      else if(diff.message)notify(diff.message);
      if(same&&hasPlan&&diff.kind!=='unexpected'){
        state.revision++;
        const reply=await craftApi.stepV2({rawText:raw});
        if(state.raw!==raw||!state.active||epoch!==state.pasteRev)return;
        if(reply?.ok&&reply.step){
          if(['win','miss'].includes(diff.kind)&&number(consumed)&&!/^(?:Buy|Start over|Finished)/i.test(state.step?.click?.use||''))state.spent+=consumed;
          state.step=reply.step;state.risk=null;saveProject();show('step');
          return;
        }
        notify(WORDS[reply?.code]||WORDS.REPLAN_REQUIRED);
        if(reply?.code==='PAUSED'){state.step=null;show('limits');return;}
      }
      if(same&&hasPlan)return submit();
      const stats=await catalog({mode:'goals',baseId:item.baseId});
      if(!state.active||epoch!==state.pasteRev)return;
      state.stats=stats;
      saveProject();show('goals');
    }
    function payload(){
      const manual={...state.prices},market=state.market?.league===sourceKey()?state.market:null;
      const prices={...(market?.quotes||{}),...manual};
      const bans=new Set(state.bans);
      for(const name of new Set([...MATERIALS,...Object.keys(prices)])){
        if((state.presets.noOmens&&/^Omen /i.test(name))||
           (state.presets.cheap&&!/^(?:Orb of Transmutation|Orb of Augmentation|Regal Orb|Exalted Orb|Orb of Alchemy)$/i.test(name))||
           (!state.presets.special&&special.has(name)))bans.add(name);
      }
      return {pool:state.base?.pool,baseId:state.base?.id,itemLevel:state.level,goals:state.goals,
        rawText:state.raw||undefined,basePrice:state.basePrice,finishedPrice:state.finPrice,budget:state.budget,
        bans:[...bans],prices,priceHour:market?.hour??null,manualAction:true};
    }
    function acceptProgress(result){
      if(!state.active||!state.pending||result?.clientRequestId!==state.pending)return;
      state.busy=result.refining===true;
      state.receipt=result;
      if(result.step)state.step=result.step;
      if(result.risk)state.risk=result.risk;
      if(state.step){
        const old=state.plans.filter(r=>r.kind!=='overall');
        state.plans=[{kind:'overall',title:'Best overall value',step:state.step,risk:state.risk},...old];
      }
      notify(result.refining?WORDS.WORKING:!result.ok?WORDS[result.code]||WORDS.UNAVAILABLE:
        state.risk&&number(state.risk.insideBudgetPct)&&state.risk.insideBudgetPct<25?WORDS.BUDGET_SMALL:'');
      if(state.screen==='plans'||state.screen==='step')render(false);
    }
    async function submit({refresh=false}={}){
      if(!state.base?.id||!state.goals.length||!number(state.basePrice)){notify('Choose a base, a goal and a price for a fresh base.');show('limits');return;}
      if(state.presets.noTrade){await cancel();notify('This plan needs verified supplies for no trade. No market prices were used.');show('limits');return;}
      const draft=payload();
      if(!Object.keys(draft.prices).length){notify(WORDS.NO_PRICE);show('limits');return;}
      if(state.market?.patchChanged&&state.presets.patchAccepted!==true){notify(WORDS.PATCH);show('limits');return;}
      if(!craftApi?.planV2){notify(WORDS.UNAVAILABLE);return;}
      const id='craft-'+(++gen);
      state.revision++;
      state.pending=id;state.busy=true;state.step=null;state.risk=null;state.plans=[];state.ranking=null;
      saveProject();notify(WORDS.WORKING);
      if(!refresh)show('plans');else render(false);
      const result=await craftApi.planV2({...draft,clientRequestId:id});
      if(id!==state.pending||!state.active)return;
      acceptProgress({...result,clientRequestId:id});
    }
    async function comparePlans(){
      if(state.busy){notify(WORDS.WORKING);return;}
      const id=state.pending;
      const result=await craftApi.variantV2?.({manualAction:true});
      if(id!==state.pending||!state.active)return;
      if(!result?.ok||!Array.isArray(result.result?.plans)){notify(WORDS[result?.code]||WORDS.UNAVAILABLE);return;}
      state.ranking=result.result;
      const distinct=new Set();
      state.plans=result.result.plans.filter(p=>{
        const fp=JSON.stringify([p.step?.click,p.risk?.middle_half,p.risk?.insideBudgetPct]);
        if(distinct.has(fp))return false;distinct.add(fp);return true;
      }).slice(0,3);
      render(false);
    }

    function startScreen(){
      const saved=getStored(STORE);
      const resume=saved?.v===2&&typeof saved.label==='string'&&typeof saved.baseId==='string'?
        button('Carry on with: '+saved.label,async()=>{
          const opts=await catalog({mode:'bases',itemClass:saved.itemClass,pool:saved.pool});
          let base=list(opts.rows).find(r=>r.id===saved.baseId);
          for(let page=1;!base&&page<Math.min(32,opts.pages||1);page++){
            const next=await catalog({mode:'bases',itemClass:saved.itemClass,pool:saved.pool,page});
            base=list(next.rows).find(r=>r.id===saved.baseId);
          }
          if(!base){notify(WORDS.BASE_NOT_FOUND);return;}
          await chooseBase(base,Number.isInteger(saved.level)?saved.level:base.itemLevel);
          state.itemClass=base.itemClass;
          state.goals=list(saved.goals).filter(g=>['prefix','suffix'].includes(g.side)&&Array.isArray(g.families)).slice(0,6);
          state.bans=new Set(list(saved.bans).filter(s=>typeof s==='string').slice(0,120));
          state.budget=checkedPrice(saved.budget);state.basePrice=checkedPrice(saved.basePrice);state.finPrice=checkedPrice(saved.finPrice);
          state.spent=checkedPrice(saved.spent)??0;
          render();
        }):null;
      return [title('What are we making?'),button("Paste the item I'm holding",readOnce,{primary:true,id:'craft-v2-paste'}),
        note(DISCLOSURE),note('Or start from a fresh base:'),commandRow(...groups.map(g=>button(g[0],()=>chooseGroup(g[0])))),resume];
    }
    function bar(){
      const limits=list(state.item?.limits||state.base?.limits);
      return commandRow(...['prefix','suffix'].map((side,i)=>{
        const max=Number.isInteger(limits[i])?Math.min(5,limits[i]):3;
        const used=state.goals.filter(g=>g.side===side).length;
        return el('span',(i?'Suffix':'Prefix')+' slots '+Array.from({length:max},(_,j)=>j<used?'[x]':'[ ]').join(' '),
          {'aria-label':used+' of '+max+' '+side+' slots requested',class:'craft-v2-slots'});
      }));
    }
    function statCard(family){
      const tiers=list(family.rows);
      const bands=[[50,'Starter'],[72,'Solid'],[82,'Top']];
      const choices=new Set();
      const bars=bands.map(([level,name])=>{
        const row=tiers.filter(t=>t.level<=level).at(-1);
        if(!row||choices.has(row.id))return null;
        choices.add(row.id);
        return button(name+' '+(number(row.value)?fmt(row.value):''),()=>selectBand(family,row));
      });
      let custom='';
      const apply=()=>{
        const want=Number(custom);
        if(!custom.trim()||!number(want)){notify('Enter the number shown on the item.');return;}
        const eligible=tiers.filter(t=>number(t.value)&&t.level<=state.level);
        const row=[...eligible].sort((a,b)=>Math.abs(a.value-want)-Math.abs(b.value-want)||b.value-a.value)[0];
        if(!row){notify('This item level cannot reach that number. Choose a higher item level.');return;}
        notify('Your number uses '+fmt(row.value)+', where this range starts.');
        selectBand(family,row);
      };
      const wanted=state.goals.find(g=>g.side===family.side&&g.families.includes(family.id));
      return el('section',null,{class:'craft-v2-panel'},[
        el('h4',family.label),note(family.side==='suffix'?'Suffix stat':'Prefix stat'),commandRow(...bars),
        commandRow(field('My number','number','',v=>{custom=v;},{min:0,step:'any'}),button('Use this number',apply)),
        wanted?button("Don't need",()=>removeGoal(wanted)):null,
      ]);
    }
    async function rolePreset(kind){
      if(!state.base)return;
      const choices=kind==='damage'?['damage','attack speed','critical']:kind==='defence'?
        ['energy shield','armour','evasion']:['life','movement speed','resistance'];
      const added=[];
      for(const query of choices){
        const result=await catalog({mode:'goals',baseId:state.base.id,query});
        const f=list(result.rows)[0],r=list(f?.rows).filter(t=>t.level<=state.level).at(-1);
        if(!f||!r||added.some(g=>g.side===f.side&&g.families.includes(f.id)))continue;
        const max=list(state.item?.limits||state.base.limits)[f.side==='suffix'?1:0]??3;
        if(added.filter(g=>g.side===f.side).length>=max)continue;
        added.push({side:f.side,families:[f.id],minLevel:r.level,label:f.label,count:1,display:r.text});
      }
      if(!added.length){notify('No known stats for that role on this base. Add a stat below.');return;}
      expirePlan();state.goals=added;saveProject();render(false);
    }
    function goalScreen(){
      const selected=state.goals.map(g=>el('li',g.label+' - '+(g.display||'Your chosen range'),{},[button("Don't need",()=>removeGoal(g))]));
      const obs=list(state.item?.observed);
      const observed=obs.map(x=>{
        const picked=state.goals.find(g=>g.side===x.side&&g.families.includes(x.group));
        return el('li',x.label+(x.locked?' - Locked for good':''),{},[
          x.group&&number(x.level)?picked?button("Don't need",()=>removeGoal(picked)):
            button('Keep',()=>selectBand({id:x.group,side:x.side,label:x.label},{level:x.level,text:x.label})):null,
        ]);
      });
      const next=()=>{
        if(!state.goals.length){notify('Choose at least one stat before you go on.');return;}
        show('limits');
      };
      const explain=getStored('craft-slots-explained')!==true?el('div',null,{class:'craft-v2-panel'},[
        note('Most rare items have six slots: three prefix slots and three suffix slots. Each stat fits only one kind. When that kind is full, nothing new can land there.'),
        button('Got it',()=>{put('craft-slots-explained',true);render(false);}),
      ]):null;
      const hint=state.suggestedLevel?el('div',null,{class:'craft-v2-panel'},[
        note('That number needs item level '+state.suggestedLevel+'.'),
        button('Show bases',()=>{state.levels=[{itemLevel:state.suggestedLevel,title:'Can reach that number'},...list(state.levels)].slice(0,3);show('level');}),
        button('Ask for a lower number',()=>{state.suggestedLevel=null;state.query='';render(false);}),
      ]):null;
      let query=state.query||'';
      return [header('What should it have?',()=>show(state.item?'start':'level')),note(state.base.name+', item level '+state.level),bar(),explain,hint,
        commandRow(button('Damage and speed',()=>rolePreset('damage')),button('Survive bigger hits',()=>rolePreset('defence')),
          button('Life and resistance',()=>rolePreset('life'))),
        selected.length?el('ul',null,{id:'craft-v2-goals'},selected):note('No goals picked yet.'),
        observed.length?el('details',null,{open:true},[el('summary','On it now'),el('ul',null,{},observed)]):null,
        obs.length||state.editor?el('details',null,{open:state.editor===true},[el('summary',"Something's wrong?"),
          note('Check the copied lines against the item. Copy it again to replace a reading, or change the number you want above.'),
          ...obs.map(o=>note(o.label)),button('Paste a better copy',readOnce)]):null,
        commandRow(field('Find a stat','search',query,v=>{query=v;},{maxlength:80}),button('Find',()=>findStats(query))),
        ...list(state.stats?.rows).map(statCard),paging(state.stats||{},page=>findStats(query,page)),
        list(state.ranking?.nudges).length?note('A slightly higher goal may cost less than 5% more. Check the higher number above.'):null,
        button('Next',next,{primary:true,id:'craft-v2-go-next'})];
    }
    function limitsScreen(){
      const change=(key,value)=>{expirePlan();state[key]=checkedPrice(value);};
      const setting=(key,label)=>button(label,()=>{expirePlan();state.presets[key]=!state.presets[key];render(false);},{pressed:state.presets[key]===true});
      const quotes=payload().prices;
      const sampleNames=[...new Set([...MATERIALS,...Object.keys(quotes)])].slice(0,100);
      let selected='Exalted Orb',price='';
      const options=el('select','',{'aria-label':'Currency to price'},sampleNames.map(name=>el('option',name,{value:name})));
      options.value=selected;
      options.addEventListener('change',()=>{selected=options.value;});
      const pricePanel=el('details',null,{open:!Object.keys(quotes).length},[el('summary','Enter a price'),
        note('A missing price is not zero. Enter what you would pay in Exalted Orbs.'),
        commandRow(options,field('Price in Exalted Orbs','number','',v=>{price=v;},{min:0,step:'any'}),
          button('Save price',()=>{const n=checkedPrice(price);if(n===null){notify(WORDS.NO_PRICE);return;}
            expirePlan();state.prices={...state.prices,[selected]:n};notify('Price saved for this craft.');render(false);})),
      ]);
      const banPanel=el('details',null,{},[el('summary','Leave out a material'),
        ...sampleNames.map(name=>commandRow(
          button((state.bans.has(name)?'Allow ':'Leave out ')+name,()=>{expirePlan();
            if(state.bans.has(name))state.bans.delete(name);else state.bans.add(name);saveProject();render(false);}),
          Object.hasOwn(quotes,name)?button('What would that cost?',async()=>{
            if(!state.pending||!state.step){notify('Find a plan first, then check what leaving this out would cost.');return;}
            const id=state.pending;
            const r=await craftApi.variantV2?.({kind:'ban',material:name,manualAction:true});
            if(id===state.pending)notify(r?.ok&&number(r.result?.extra)?'About '+cost(r.result.extra)+' more without it.':WORDS[r?.code]||WORDS.UNAVAILABLE);
          }):null,
        ))]);
      return [header('What can you spend?',()=>show('goals')),
        field('Budget in Exalted Orbs','number',state.budget,v=>change('budget',v),{min:0,step:'any'}),
        button('No limit',()=>{change('budget','');render(false);}),
        field('Price of one new base in Exalted Orbs','number',state.basePrice,v=>change('basePrice',v),{min:0,step:'any'}),
        field('Price of a finished item (optional)','number',state.finPrice,v=>change('finPrice',v),{min:0,step:'any'}),
        commandRow(setting('cheap','Cheap orbs only'),setting('noOmens','No Omens'),setting('noTrade','No trade (solo self-found)')),
        note(state.presets.noTrade?'This plan needs verified supplies for no trade. No market prices will be used.':''),
        el('details',null,{},[el('summary','Other limits'),setting('useUp','I want to use these up'),setting('special',"Show Hinekora's Lock and Mirror of Kalandra"),
          state.presets.useUp?note('Your owned stock is not known here. Set the price you are willing to count before you plan.'):null,
          state.presets.special?note('These are shown for checking only. This card does not assume a paid preview or a mirrored copy.'):null]),
        state.market?.patchChanged?setting('patchAccepted','Use these older estimates anyway'):null,
        pricePanel,banPanel,
        button('Find a plan',()=>submit(),{primary:true,id:'craft-v2-find'})];
    }

    const riskLines = r => !r?[]:[
      number(r.middle_half?.[0])&&number(r.middle_half?.[1])?
        note('Usually '+fmt(r.middle_half[0])+' to '+fmt(r.middle_half[1])+' Ex.'):null,
      number(r.one_in_ten_above)?note('1 in 10 costs over '+cost(r.one_in_ten_above)+'.'):null,
      number(r.insideBudgetPct)&&number(state.budget)?note('Inside '+cost(state.budget)+': '+fmt(r.insideBudgetPct)+'%.'):null,
    ];
    function plansScreen(){
      const rows=state.plans;
      return [header('Choose a plan',()=>show('limits')),
        ...(rows.length?rows.map(p=>el('section',null,{class:'craft-v2-panel'},[
          el('h4',p.kind==='safe'&&number(state.budget)?p.title.replace('your budget',cost(state.budget)):p.title),
          ...riskLines(p.risk),p.step?.budgetWarning?note('Direction only. No reliable price for this many goals.'):null,
          p.kind==='overall'?button('Start',()=>{state.choice=p;state.step=p.step;state.risk=p.risk||state.risk;show('step');},
            {primary:true,id:'craft-v2-start-plan'}):
            button('Adjust goals for this plan',()=>{notify(p.title+'. Choose the change on the next screen.');show('goals');}),
        ])):[note(state.busy?WORDS.WORKING:WORDS.NO_ODDS)]),
        !state.busy&&state.step?button('Compare safer and stronger plans',comparePlans,{id:'craft-v2-compare'}):null,
        state.risk?.practiceRun?.average?button('Watch a practice run',()=>show('practice')):null,
        state.risk?button('See the shopping list',openShopping):null];
    }
    function outcome(kind){
      state.score=kind;
      notify(kind==='ok'?'You got it. Paste the updated item so the next step uses what actually rolled.':
        'It missed. Paste the updated item to see what to do next.');
      render(false);
    }
    function detailPanel(p){
      const weight=el('details',null,{class:'craft-v2-details'},[
        el('summary','Local number overrides'),
        note('These change how often the planner expects a stat. They stay on this PC.'),
        ...list(state.item?.observed).filter(row=>row.id&&!row.hidden&&!row.mark).slice(0,6).map(row=>{
          let v='';
          return commandRow(field(row.label,'number',state.localWeights?.[row.id],x=>{v=x;},{min:.0001,step:'any'}),
            button('Save',async()=>{
              const weight=checkedPrice(v);
              if(!number(weight)||weight<=0){notify('Enter a number above zero.');return;}
              const res=await craftApi.weightsSet?.({id:row.id,weight,manualAction:true});
              if(!res?.ok){notify(WORDS.UNAVAILABLE);return;}
              state.localWeights={...(state.localWeights||{}),[row.id]:weight};
              await cancel();notify('Saved on this PC. Find a new plan to use it.');show('limits');
            }));
        }),
        button('Load saved numbers',async()=>{
          const r=await craftApi.weightsGet?.();
          if(r?.ok){state.localWeights=r.weights;state.detailsOpen=true;render(false);}else notify(WORDS.UNAVAILABLE);
        }),
      ]);
      return el('details',null,{class:'craft-v2-details',id:'craft-v2-details',open:state.detailsOpen===true},[
        el('summary','Details'),
        note(number(p.chance?.kept)?'Kept chance: '+fmt(p.chance.kept*100)+'%.':'No measured chance.'),
        note('Basis: '+text(p.chance?.basis||'unknown')),
        note('Start over: '+(p.stop?'now':number(p.worth)?'not yet':'not priced')),
        note('Sell it: '+(number(p.sell_above)?'if someone pays more than '+cost(p.sell_above):'no checked price')),
        note('Buy finished: '+(number(p.buy_below)?'if it costs less than '+cost(p.buy_below):'no checked price')),
        ...list(p.flags).slice(0,8).map(x=>note(String(x).startsWith('U')?'Unverified rule: '+x:x)),
        ...(state.market?[note('Price hour: '+new Date(state.market.hour*1000).toISOString())]:[]),
        ...[p.click?.use,...list(p.click?.omens)].filter(Boolean).map(name=>{
          const quote=payload().prices[name];
          const v=number(quote)?quote:quote?.buy;
          return note(name+': '+cost(v)+(number(quote?.units)?' - '+fmt(quote.units)+' units per hour':''));
        }),
        ...list(p.if_miss).slice(0,3).map(m=>note((number(m.share)?fmt(m.share*100)+'% - ':'')+text(m.next)+(number(m.worth)?' - '+cost(m.worth):''))),
        ...list(state.plans).filter(r=>r.kind!=='overall').map(r=>note(r.title+' - '+text(r.step?.click?.use))),
        weight,
        commandRow(state.raw&&craftApi?.openCraftOfExile?button('Open item in Craft of Exile',async()=>{
          const r=await craftApi.openCraftOfExile(state.raw);
          if(!r?.ok)notify(WORDS.UNAVAILABLE);
        }):null,state.itemClass&&craftApi?.modifiersLinkV2?button('Open base in poe2db',async()=>{
          const r=await craftApi.modifiersLinkV2(state.itemClass);
          if(!r?.ok)notify(WORDS.UNAVAILABLE);
        }):null),
        state.raw?note('Opening the item in Craft of Exile sends this pasted item text in your browser. Nothing is sent until you click.'):null,
      ]);
    }
    function stepScreen(){
      const p=state.step;
      if(!p)return [header('Your next step',()=>show('plans')),note(WORDS.REPLAN_REQUIRED),button('Find a new plan',()=>show('limits'),{primary:true})];
      const rawName=text(p.click?.use);
      const n=rawName==='Finish the marked modifier'?'Finish the marked stat':rawName==='Reveal the hidden modifier'?'Reveal the hidden stat':rawName;
      const where=text(p.click?.where), omens=list(p.click?.omens);
      const chance=p.chance?.basis==='unknown'?WORDS.NO_ODDS:wordsFor(p.chance?.kept);
      const kind=p.stop||/^(?:Buy|Start over|Finished)/i.test(n)?'Ways out':
        /Clearfell/i.test(where)?'Bench visit':/Well of Souls/i.test(where)?'Pick one of three':
          p.chance?.kept>=1?'Guaranteed':/Chaos Orb|Orb of Annulment/i.test(n)?'Clear a stat':
            p.chance?.kind==='setup'?'Prepare the next click':'Next click';
      const miss=list(p.if_miss).slice(0,3);
      const prompt=number(state.budget)&&state.budget>0&&state.spent>=.8*state.budget&&!state.bestAsked;
      if(prompt)state.bestAsked=true;
      const focus=state.item?.observed?.some(m=>m.hidden)&&!(/reveal/i.test(n))?'Reveal the hidden stat before using an action that needs to know what it is.':null;
      const stepLine=el('p',n+(number(p.click?.cost)?' ('+cost(p.click.cost)+')':''),{class:'craft-v2-step-line'});
      const oddsLine=el('p',chance+(miss[0]?' - If it misses: '+text(miss[0].next):''),{class:'craft-v2-step-line'});
      const pasteButtons=commandRow(button('Paste result',readOnce,{primary:true,id:'craft-v2-paste-result'}),
        button('I got it',()=>outcome('ok')),button('It missed',()=>outcome('miss')),
        button('Details',()=>{state.detailsOpen=!state.detailsOpen;render(false);$('craft-v2-details')?.querySelector?.('summary')?.focus?.();}));
      pasteButtons.setAttribute('class','craft-v2-actions craft-v2-step-line');
      return [header(kind,()=>show('plans')), el('div',null,{class:'craft-v2-cardlines',id:'craft-v2-compact-card'},[stepLine,oddsLine,pasteButtons]),
        el('div',null,{class:'craft-v2-after-lines'},[
          where&&where!=='inventory'?note(where):null,
          omens.length?note('Switch off every other Omen. Right-click these in your inventory first:'):null,
          omens.length?el('ol',null,{},omens.map(name=>el('li',name))):null,
          focus?note(focus):null,
          p.stop?note('Starting over with a new base costs less than fixing this one.'):
            kind==='Pick one of three'?note('Compare the three options at the Well of Souls before picking.'):note('This step had the lowest estimated remaining cost among the choices checked.'),
          miss.length>1?el('ul',null,{},miss.slice(1).map(r=>el('li','If it misses: '+text(r.next)))):null,
          state.score==='miss'?commandRow(button('It added a prefix',()=>{state.score=null;notify('Prefix reported. Paste the copy to confirm the new stat.');render(false);}),
            button('It added a suffix',()=>{state.score=null;notify('Suffix reported. Paste the copy to confirm the new stat.');render(false);})):null,
          prompt?note('Only 20% of the budget is left. You could stop and keep the best item you made.'):null,
          number(state.spent)&&state.spent>0?note('Spent on confirmed changes: '+cost(state.spent)+'.'):null,
          ...riskLines(state.risk),
          el('ul',null,{class:'craft-v2-exits'},[
            el('li','Start over: '+(p.stop?'now':number(p.worth)?'not yet':'not priced')),
            el('li','Sell it: '+(number(p.sell_above)?'if someone pays more than '+cost(p.sell_above):'no checked price')),
            el('li','Buy finished: '+(number(p.buy_below)?'if it costs less than '+cost(p.buy_below):'no checked price')),
          ]),
          commandRow(button('Edit limits',()=>show('limits')),state.risk?button('Shopping list',openShopping):null),
        ]),
        detailPanel(p)];
    }
    function practice(){
      const run=state.risk?.practiceRun;
      return [header('Practice run',()=>show('plans')),
        ...[['Average',run?.average],['Unlucky',run?.unlucky]].map(([name,r])=>el('section',null,{class:'craft-v2-panel'},[
          el('h4',name),note(number(r?.cost)?'Cost in this sample: '+cost(r.cost):'No complete trace.'),
          el('ol',null,{},list(r?.steps).slice(0,120).map(s=>el('li',text(s.click)+' - '+cost(s.total)))),
          r?.truncated?note('This trace is shortened.'):null,
        ]))];
    }
    function safeCopy(s){
      if(typeof copyClipboard!=='function'){notify('Select and copy the text manually.');return;}
      return copyClipboard(s);
    }
    async function openShopping(){
      state.gold=null;
      const token=state.pending;
      const items=Object.entries(state.risk?.materialCounts||{}).filter(([,r])=>r.usePct>=50&&Number.isSafeInteger(r.median)&&r.median>0)
        .map(([name,r])=>({name,quantity:r.median}));
      if(items.length&&craftApi?.goldV2){const quote=await craftApi.goldV2(items);if(token===state.pending&&quote?.ok)state.gold=quote;}
      if(token===state.pending&&state.active)show('shopping');
    }
    function shopping(){
      const risk=state.risk;
      const rows=Object.entries(risk?.materialCounts||{}).filter(([name])=>name.length<=110).slice(0,100);
      const regex=list(state.ranking?.stashRegex).filter(x=>typeof x==='string'&&x.length>0&&x.length<=250);
      return [header('What to buy',()=>show(state.choice?'step':'plans')),
        ...(rows.length?rows.map(([material,v])=>el('section',null,{class:'craft-v2-panel'},[
          el('h4',material),note('Buy first (enough half the time): '+(number(v.usePct)&&v.usePct>=50?fmt(v.median):'buy only when needed')),
          note('1 in 10 needs more than: '+(number(v.p90)?fmt(v.p90):'not measured')),
          button('Copy name',()=>safeCopy(material)),
        ])):[note('There is no checked shopping list yet.')]),
        number(state.gold?.knownGold)?note((state.gold.complete?'Needs about ':'Known fees are at least ')+fmt(state.gold.knownGold)+' Gold. This is separate from Exalted Orbs.'):
          note('Gold fees are separate. A total is not available for this list.'),
        button('Shorter list',async()=>{
          const r=await craftApi.variantV2?.({kind:'shorter',manualAction:true});
          if(!r?.ok){notify(WORDS[r?.code]||WORDS.UNAVAILABLE);return;}
          notify(number(r.result?.average)?'A shorter list averages '+cost(r.result.average)+'.':'No shorter list was verified.');
          state.shortList=r.result;render(false);
        }),
        state.shortList?note('Left out: '+list(state.shortList.bans).join(', ')):null,
        risk?.expectedBases>10?el('details',null,{},[el('summary','Do these in rounds'),
          note('Group the first step across items of the same base. Check each item before using another currency.'),
          ...regex.map(s=>commandRow(el('code',s),button('Copy search text',()=>safeCopy(s)))),
          regex.length?note('This finds base names only. It does not decide which rolls to keep.'):note('No checked search text is available yet.')]):null];
    }
    function levelScreen(){
      let level='',basePrice='',craftCost='';
      const comparison=el('details',null,{},[el('summary','Compare known prices'),
        note('Enter prices you already know. This does not look up any listings.'),
        commandRow(field('Item level','number','',v=>{level=v;},{min:1,max:100}),
          field('Base price in Exalted Orbs','number','',v=>{basePrice=v;},{min:0,step:'any'}),
          field('Finishing estimate in Exalted Orbs','number','',v=>{craftCost=v;},{min:0,step:'any'}),
          button('Use these prices',async()=>{
            const l=Number(level),b=checkedPrice(basePrice),c=checkedPrice(craftCost);
            if(!Number.isInteger(l)||l<state.base.itemLevel||l>100||b===null||c===null){notify('Enter a usable level and both prices.');return;}
            state.manualLevels=[...list(state.manualLevels).filter(r=>r.itemLevel!==l),{itemLevel:l,basePrice:b,craftCost:c}].slice(-8);
            state.levels=await verifiedLevels();render(false);
          })),
      ]);
      return [header('Which item level?',()=>show('kind')),note(state.base.name),comparison,
        ...list(state.levels).slice(0,3).map(r=>button(r.title+' - '+r.itemLevel+
          (number(r.worthPayingUpToForBase)?' - up to '+cost(r.worthPayingUpToForBase)+' for the base':''),
          async()=>{state.level=r.itemLevel;await findStats('');show('goals');})),
        !state.levels.some(r=>number(r.worthPayingUpToForBase))?note('A price comparison for these levels is not available yet.'):null,
        button('Other bases',()=>otherBases())];
    }
    function render(focus=true){
      const target=$('craft-v2-screen');
      if(!target)return;
      switch(state.screen){
        case 'start':target.replaceChildren(...startScreen().filter(Boolean));break;
        case 'class':target.replaceChildren(header(state.group,()=>show('start')),
          ...list(state.classes).slice(state.classPage.page*8,state.classPage.page*8+8).map(c=>button(c,()=>chooseClass(c))),
          ...[paging(state.classPage,page=>chooseGroup(state.group,page))].filter(Boolean),
          ...(!state.classes?.length?[note('No bases available for this group.')]:[]));break;
        case 'kind':target.replaceChildren(...[header('What kind of base?',()=>show('class')),
          ...list(state.modes?.rows).map((r,i)=>el('div',null,{class:'craft-v2-panel'},[
            button(r.name,()=>chooseBase(r)), i===0&&state.modes?.page===0?
              note('Suggested first: '+r.name+' needs the lowest item level in this set.'):null,
          ])),paging(state.modes||{},page=>chooseClass(state.itemClass,page))].filter(Boolean));break;
        case 'base':target.replaceChildren(...[header('Other bases',()=>show('level')),
          ...list(state.more?.rows).map(r=>button(r.name,()=>chooseBase(r))),paging(state.more||{},otherBases)].filter(Boolean));break;
        case 'level':target.replaceChildren(...levelScreen().filter(Boolean));break;
        case 'goals':target.replaceChildren(...goalScreen().filter(Boolean));break;
        case 'limits':target.replaceChildren(...limitsScreen().filter(Boolean));break;
        case 'plans':target.replaceChildren(...plansScreen().filter(Boolean));break;
        case 'step':target.replaceChildren(...stepScreen().filter(Boolean));break;
        case 'practice':target.replaceChildren(...practice().filter(Boolean));break;
        case 'shopping':target.replaceChildren(...shopping().filter(Boolean));break;
      }
      if(state.confirming)target.append(el('section',null,{role:'alertdialog','aria-label':'Confirm a different item',class:'craft-v2-panel'},[
        note('This looks like a different item. Track it instead?'),
        button('Yes, track this item',()=>acceptPaste(state.confirming.item,state.confirming.raw)),
        button('No, go back',()=>{state.confirming=null;notify('Kept the previous item.');render(false);})]));
      if(focus&&state.active)target.querySelector?.('.craft-v2-title')?.focus?.({preventScroll:true});
      priceStatus();
    }
    function init(){
      const shell=$('tab-craft');
      $('craft-v2-reset')?.addEventListener('click',async()=>{
        await cancel();state.base=null;state.item=null;state.raw='';state.goals=[];state.pending=null;state.budget=null;state.spent=0;
        state.bestAsked=false;state.choice=null;state.confirming=null;state.editor=false;notify('');show('start');
      });
      $('craft-v2-price-status')?.addEventListener('click',()=>refreshPrices().catch(()=>notify(WORDS.OFFLINE)));
      shell?.addEventListener('paste',async event=>{
        if(!state.active||shell.classList.contains('hidden'))return;
        const raw=event.clipboardData?.getData('text/plain');
        if(typeof raw!=='string'||!/(?:Item Class|Rarity):/.test(raw))return;
        event.preventDefault();
        try{await loadPaste(raw);}catch{notify(WORDS.SHORT_TEXT);}
      });
      shell?.addEventListener('keydown',event=>{
        if(event.key!=='Enter'||event.ctrlKey||event.altKey||event.shiftKey||event.metaKey||
            ['BUTTON','A','TEXTAREA','SUMMARY','SELECT'].includes(event.target?.tagName))return;
        const primary=$('craft-v2-screen')?.querySelector?.('.craft-v2-primary');
        if(primary){event.preventDefault();primary.click();}
      });
      state.progressOff=craftApi?.onProgressV2?.(acceptProgress);
      render(false);
    }
    async function onHotkeyCapture(payload){
      state.active=true;
      const raw=typeof payload?.itemText==='string'?payload.itemText:'';
      if(!raw.trim()){
        notify(payload?.copyStatus==='not-focused'?'Focus Path of Exile 2, hover an item, and press F3.':WORDS.NO_ITEM);
        render(false);
        return;
      }
      await loadPaste(raw);
    }
    function onTabOpened(){
      state.active=true;
      const cached=acceptSnapshot(getStored(SNAPSHOT));
      if(state.market?.league!==sourceKey())state.market=cached;
      if(state.market&&Date.now()/1000-state.market.hour>3*3600)notify(WORDS.OLD_PRICE);
      if(state.market?.patchChanged)notify(WORDS.PATCH);
      render();
      if(!state.market&&typeof getCraftPriceSnapshot==='function')void refreshPrices({manualAction:false}).catch(()=>{});
    }
    function onHidden(){
      if(!state.active)return;
      state.active=false;state.pasteRev++;state.raw='';state.item=null;state.confirming=null;
      void cancel();state.screen='start';
    }
    return {init,onTabOpened,onHidden,onHotkeyCapture};
  }
  window.createGuidedCraftHelper=createGuidedCraftHelper;
  window.CRAFT_GUIDED_COPY=Object.freeze({words:WORDS,disclosure:DISCLOSURE,footer:FOOT,wordsFor});
})();
