'use strict';

// The overlay page. The real index.html, preload.js and renderer scripts run against the real main process and
// hub from main-app.js. Only the browser is replaced by the small page model below, and each test names the
// answers it needs from outside the app: the AI, Path of Building 2, the Trade site and the microphone.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
require('./isolated-env');
const { startMainApp } = require('./main-app');
const { parsePobXml } = require('../../hub/pob-parser');

const OVERLAY = path.join(__dirname, '..', '..', 'overlay');
const RENDERER = path.join(OVERLAY, 'renderer');

// ------------------------------------------------------------------------------------------------------------
// The page model: only what the renderer uses. An unknown selector is an error, never "no match".
// ------------------------------------------------------------------------------------------------------------
const VOID_TAGS = new Set(['BR', 'HR', 'IMG', 'INPUT', 'LINK', 'META', 'SOURCE', 'WBR']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' };
const unescapeHtml = (text) => text.replace(/&(?:#(\d+)|([a-z]+));/g, (all, code, name) => (code ? String.fromCodePoint(Number(code)) : ENTITIES[name] ?? all));
const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const toKebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const toCamel = (name) => name.replace(/-([a-z])/g, (_all, c) => c.toUpperCase());

class PageTarget {
  handlers = [];

  addEventListener(type, fn, options = false) {
    this.handlers.push({ type, fn, capture: options === true || Boolean(options.capture), once: Boolean(options.once) });
  }

  removeEventListener(type, fn) {
    this.handlers = this.handlers.filter((h) => h.type !== type || h.fn !== fn);
  }

  dispatch(type, init = {}) {
    const event = {
      type, target: this, button: 0, bubbles: true, defaultPrevented: false, ...init,
      preventDefault() { event.defaultPrevented = true; },
      stopPropagation() { event.stopped = true; },
      stopImmediatePropagation() { event.stopped = event.stoppedNow = true; },
    };
    const route = [this];
    for (let next = this.parentNode || this.defaultView; next; next = next.parentNode || next.defaultView) route.push(next);
    const visit = (node, capture) => {
      if (event.stopped) return;
      event.currentTarget = node;
      for (const handler of [...node.handlers]) {
        if (handler.type !== type || handler.capture !== capture || event.stoppedNow) continue;
        if (handler.once) node.handlers = node.handlers.filter((h) => h !== handler);
        handler.fn.call(node, event);
      }
      if (!capture && !event.stoppedNow) node[`on${type}`]?.(event);
    };
    for (const node of [...route].reverse()) visit(node, true);
    for (const node of event.bubbles ? route : [this]) visit(node, false);
    return event;
  }
}

const compiledSelectors = new Map();
/** 'a.b #c, [d="e"]' -> alternatives, each a list of tests from the outermost ancestor to the element itself. */
function compileSelector(text) {
  if (compiledSelectors.has(text)) return compiledSelectors.get(text);
  const compound = (source) => {
    const token = /([a-z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:not\(((?:[^()]|\([^()]*\))+)\)|:(checked|disabled)/giy;
    const tests = [];
    while (token.lastIndex < source.length) {
      const m = token.exec(source);
      if (!m) throw new Error(`The page model does not know the selector ${text}`);
      const [, tag, id, cls, attr, value, not, state] = m;
      if (tag) tests.push((el) => el.tagName === tag.toUpperCase());
      else if (id) tests.push((el) => el.id === id);
      else if (cls) tests.push((el) => el.classList.contains(cls));
      else if (attr) tests.push((el) => el.hasAttribute(attr) && (value === undefined || el.getAttribute(attr) === value));
      else if (not) tests.push((el) => !el.matches(not));
      else tests.push((el) => el[state] === true);
    }
    return (el) => tests.every((check) => check(el));
  };
  const compiled = text.split(',').map((part) => part.trim().split(/\s+/).map(compound));
  compiledSelectors.set(text, compiled);
  return compiled;
}

function createStyle() {
  const style = {};
  const read = () => Object.entries(style).map(([name, value]) => `${toKebab(name)}: ${value}`).join('; ');
  const write = (css) => {
    for (const name of Object.keys(style)) delete style[name];
    for (const rule of css.split(';')) if (rule.includes(':')) style[toCamel(rule.slice(0, rule.indexOf(':')).trim())] = rule.slice(rule.indexOf(':') + 1).trim();
  };
  return Object.defineProperty(style, 'cssText', { get: read, set: write });
}

class PageElement extends PageTarget {
  nodeType = 1;
  parentNode = null;
  childNodes = [];
  attributes = new Map();
  style = createStyle();
  scrollTop = 0;
  scrollHeight = 0;
  scrollWidth = 0;
  offsetWidth = 0;

  constructor(document, tag) {
    super();
    this.ownerDocument = document;
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy({}, {
      get: (_t, name) => this.getAttribute(`data-${toKebab(String(name))}`) ?? undefined,
      set: (_t, name, value) => { this.setAttribute(`data-${toKebab(name)}`, value); return true; },
      deleteProperty: (_t, name) => this.attributes.delete(`data-${toKebab(name)}`) || true,
    });
  }

  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'style') this.style.cssText = String(value);
    if (name === 'id') this.ownerDocument.changes += 1;
  }

  get classList() {
    const names = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    const write = (list) => this.setAttribute('class', [...new Set(list)].join(' '));
    const list = {
      contains: (name) => names().includes(name),
      add: (...added) => write([...names(), ...added]),
      remove: (...gone) => write(names().filter((name) => !gone.includes(name))),
      toggle: (name, on = !list.contains(name)) => { (on ? list.add : list.remove)(name); return Boolean(on); },
    };
    return list;
  }

  // Tree
  get children() { return this.childNodes.filter((node) => node.nodeType === 1); }
  get childElementCount() { return this.children.length; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get isConnected() { return this.nodeType === 9 || Boolean(this.parentNode?.isConnected); }
  drop(node) {
    this.childNodes = this.childNodes.filter((n) => n !== node);
    node.parentNode = null;
    this.childrenChanged();
  }

  place(nodes, before = undefined) {
    for (const item of nodes) {
      const node = item instanceof PageElement || item?.nodeType === 3 ? item : { nodeType: 3, data: String(item) };
      node.parentNode?.drop(node);
      this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
      node.parentNode = this;
    }
    this.childrenChanged();
  }

  append(...nodes) { this.place(nodes); }
  appendChild(node) { this.place([node]); return node; }
  prepend(...nodes) { this.place(nodes, this.childNodes[0]); }
  before(...nodes) { this.parentNode.place(nodes, this); }
  after(...nodes) { this.parentNode.place(nodes, this.parentNode.childNodes[this.parentNode.childNodes.indexOf(this) + 1]); }
  remove() { this.parentNode?.drop(this); }
  contains(node) { return node === this || Boolean(node?.parentNode && this.contains(node.parentNode)); }
  insertAdjacentHTML(where, html) {
    const holder = new PageElement(this.ownerDocument, 'div');
    holder.innerHTML = html;
    if (where === 'beforeend') this.append(...holder.childNodes);
    else if (where === 'afterbegin') this.prepend(...holder.childNodes);
    else if (where === 'afterend') this.after(...holder.childNodes);
    else this.before(...holder.childNodes);
  }

  get textContent() { return this.childNodes.map((node) => (node.nodeType === 3 ? node.data : node.textContent)).join(''); }
  set textContent(text) {
    for (const node of this.childNodes) node.parentNode = null;
    this.childNodes = [];
    this.childrenChanged();
    if (text !== null && String(text)) this.place([String(text)]);
  }

  get innerHTML() { return this.childNodes.map((node) => (node.nodeType === 3 ? escapeHtml(node.data) : node.outerHTML)).join(''); }
  set innerHTML(html) {
    this.textContent = '';
    const token = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-z][\w-]*)\s*>|<([a-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+|<)/gi;
    const attribute = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    const open = [this];
    for (const [, closing, tag, attrs, text] of String(html).matchAll(token)) {
      const parent = open.at(-1);
      if (text !== undefined) parent.place([unescapeHtml(text)]);
      else if (closing) {
        const at = open.findLastIndex((el) => el.tagName === closing.toUpperCase());
        if (at > 0) open.length = at;
      } else if (tag) {
        const el = new PageElement(this.ownerDocument, tag);
        for (const [, name, a, b, c] of attrs.matchAll(attribute)) el.setAttribute(name, unescapeHtml(a ?? b ?? c ?? ''));
        parent.place([el]);
        const isClosed = VOID_TAGS.has(el.tagName) || (attrs.endsWith('/') && Boolean(el.closest('svg')));
        if (!isClosed) open.push(el);
      }
    }
  }

  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = [...this.attributes].map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join('');
    return `<${tag}${attrs}>${VOID_TAGS.has(this.tagName) ? '' : `${this.innerHTML}</${tag}>`}`;
  }

  // Search
  matches(selector) {
    return compileSelector(selector).some((steps) => {
      if (!steps.at(-1)(this)) return false;
      let left = steps.length - 2;
      for (let el = this.parentNode; el?.nodeType === 1 && left >= 0; el = el.parentNode) if (steps[left](el)) left -= 1;
      return left < 0;
    });
  }

  closest(selector) { return this.matches(selector) ? this : (this.parentNode?.nodeType === 1 ? this.parentNode.closest(selector) : null); }
  descendants(found = []) {
    for (const node of this.childNodes) if (node.nodeType === 1) { found.push(node); node.descendants(found); }
    return found;
  }

  querySelectorAll(selector) { return this.descendants().filter((el) => el.matches(selector)); }
  querySelector(selector) { return this.descendants().find((el) => el.matches(selector)) ?? null; }

  // Controls
  get type() { return this.getAttribute('type') || { INPUT: 'text', BUTTON: 'submit' }[this.tagName] || ''; }
  set type(value) { this.setAttribute('type', value); }
  get checked() { return this.isChecked ?? this.hasAttribute('checked'); }
  set checked(on) {
    this.isChecked = Boolean(on);
    if (!on || this.type !== 'radio' || !this.name) return;
    for (const other of this.ownerDocument.querySelectorAll('input[type="radio"]')) if (other !== this && other.name === this.name) other.isChecked = false;
  }

  get options() { return this.querySelectorAll('option'); }
  get selected() { return this.isSelected ?? this.hasAttribute('selected'); }
  set selected(on) {
    if (on) for (const other of this.closest('select')?.options || []) other.isSelected = false;
    this.isSelected = Boolean(on);
  }

  // A select without a chosen option shows its first one, unless a script asked for a value it does not have.
  get selectedIndex() {
    const chosen = this.options.findLastIndex((option) => option.selected);
    return chosen >= 0 || this.hasNoChoice ? chosen : this.options.findIndex((option) => !option.disabled);
  }

  childrenChanged() {
    this.ownerDocument.changes += 1;
    const select = this.closest('select');
    if (select) select.hasNoChoice = false;
  }

  get value() {
    if (this.tagName === 'SELECT') return this.options[this.selectedIndex]?.value ?? '';
    if (this.tagName === 'OPTION') return this.getAttribute('value') ?? this.textContent.trim();
    if (this.tagName === 'TEXTAREA') return this.typed ?? this.textContent;
    return this.typed ?? this.getAttribute('value') ?? (/^(?:checkbox|radio)$/.test(this.type) ? 'on' : '');
  }

  set value(next) {
    const text = next === null ? '' : String(next);
    if (this.tagName === 'SELECT') {
      for (const option of this.options) option.isSelected = false;
      const match = this.options.find((option) => option.value === text);
      if (match) match.isSelected = true;
      this.hasNoChoice = !match;
    } else if (this.tagName === 'OPTION' || this.tagName === 'BUTTON') this.setAttribute('value', text);
    else this.typed = this.type === 'number' && (!text.trim() || Number.isNaN(Number(text))) ? '' : text;
  }

  click() {
    if (this.disabled) return;
    const isBox = this.tagName === 'INPUT' && /^(?:checkbox|radio)$/.test(this.type);
    const wasChecked = this.checked;
    if (isBox) this.checked = this.type === 'radio' || !wasChecked;
    if (this.dispatch('click').defaultPrevented) {
      if (isBox) this.checked = wasChecked;
      return;
    }
    if (isBox) {
      if (this.checked !== wasChecked) { this.dispatch('input'); this.dispatch('change'); }
      return;
    }
    const inner = this.closest('button, input, select, textarea, label, summary');
    if (inner?.tagName === 'LABEL') (inner.hasAttribute('for') ? this.ownerDocument.getElementById(inner.getAttribute('for')) : inner.querySelector('input, select, textarea'))?.click();
    if (inner?.tagName === 'SUMMARY') { inner.parentNode.open = !inner.parentNode.open; inner.parentNode.dispatch('toggle', { bubbles: false }); }
  }

  focus() { this.ownerDocument.focused = this; }
  blur() { this.ownerDocument.focused = null; }
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  // A canvas keeps the picture that was drawn on it, so a test can tell which one was used.
  getContext() { return { drawImage: (image) => { this.picture = image.src; } }; }
  toDataURL() { return this.picture; }
}
for (const [property, attribute] of Object.entries({ id: 'id', className: 'class', name: 'name', title: 'title', href: 'href', src: 'src', placeholder: 'placeholder', alt: 'alt', rel: 'rel', target: 'target', min: 'min', max: 'max', step: 'step' })) {
  Object.defineProperty(PageElement.prototype, property, { get() { return this.getAttribute(attribute) ?? ''; }, set(value) { this.setAttribute(attribute, value); } });
}
for (const attribute of ['disabled', 'hidden', 'open']) {
  Object.defineProperty(PageElement.prototype, attribute, { get() { return this.hasAttribute(attribute); }, set(on) { if (on) this.setAttribute(attribute, ''); else this.removeAttribute(attribute); } });
}

class PageDocument extends PageElement {
  nodeType = 9;
  focused = null;
  changes = 0;
  byId = new Map();

  constructor(html) {
    super(null, '#document');
    this.ownerDocument = this;
    this.innerHTML = html;
    this.body = this.querySelector('body');
  }

  createElement(tag) { return new PageElement(this, tag); }
  getElementById(id) {
    const known = this.byId.get(id);
    if (known?.id === id && known.isConnected) return known;
    if (this.indexed === this.changes) return null;
    this.indexed = this.changes;
    this.byId = new Map(this.descendants().filter((el) => el.id).reverse().map((el) => [el.id, el]));
    return this.byId.get(id) ?? null;
  }

  elementFromPoint() { return null; }
  get activeElement() { return this.focused?.isConnected ? this.focused : this.body; }
}

/** What keeps the player from seeing this element, or null. */
function findCover(el) {
  for (let node = el; node.nodeType === 1; node = node.parentNode) {
    if (!node.parentNode) return node;
    if (node.classList.contains('hidden') || node.hidden || node.style.display === 'none') return node;
    if (node.parentNode.tagName === 'DETAILS' && !node.parentNode.open && node.tagName !== 'SUMMARY') return node.parentNode;
  }
  return null;
}

/** The page's own clock: a timer runs only when the test moves the time on. */
class PageClock {
  now = 0;
  timers = new Map();
  lastId = 0;

  add(fn, ms = 0, every = null) {
    this.lastId += 1;
    this.timers.set(this.lastId, { at: this.now + Math.max(0, ms), fn, every });
    return this.lastId;
  }

  next(until = this.now) {
    return [...this.timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0] ?? null;
  }

  runDue() {
    const due = this.next();
    if (!due) return false;
    const [id, timer] = due;
    if (timer.every === null) this.timers.delete(id); else timer.at = this.now + Math.max(1, timer.every);
    timer.fn();
    return true;
  }
}

// ------------------------------------------------------------------------------------------------------------
// The running app
// ------------------------------------------------------------------------------------------------------------
const compiledScripts = new Map();
const compileScript = (file) => {
  if (!compiledScripts.has(file)) compiledScripts.set(file, new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }));
  return compiledScripts.get(file);
};
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
/** An answer of the hub that is not a plain 200. */
const httpStatus = (status, body) => ({ httpStatus: status, body });

/**
 * Starts the app and opens the overlay page in it.
 * - `answers` replaces answers by name: an IPC channel ('pob:engine-status'), a request to the hub
 *   ('POST /api/ask') or to another site ('GET https://...').
 * - `ai` are the replies of the AI provider, in order. The last one is given to every further question.
 * - `settings` are saved in AI Setup before the page opens, `builds` are characters the player saved earlier,
 *   and `storage` is the page's localStorage.
 */
async function openPage(t, { answers = {}, ai = [], settings = null, storage = new Map(), builds = [], beforeOpen = null, ...appOptions } = {}) {
  const prompts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (address, init) => {
    if (!String(address).startsWith('https://openrouter.ai/')) return realFetch(address, init);
    prompts.push(JSON.parse(init.body).messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'));
    const reply = ai.length > 1 ? ai.shift() : ai[0];
    return new Response(JSON.stringify({ choices: [{ message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) }, finish_reason: 'stop' }] }));
  };
  t.after(() => { globalThis.fetch = realFetch; });

  const app = await startMainApp(t, { ...appOptions, rendererReady: false });
  const hubAddress = `http://127.0.0.1:${app.hubServer.address().port}`;
  const token = await app.invoke('overlay:get-local-api-token');
  if (settings) {
    const saved = await fetch(`${hubAddress}/api/settings`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-poe2-local-token': token }, body: JSON.stringify(settings) });
    assert.equal(saved.status, 200, await saved.text());
  }
  for (const build of builds) app.pobBridge.saveBuild(build);
  await beforeOpen?.(app);

  const document = new PageDocument(fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8'));
  const windowTarget = new PageTarget();
  const clock = new PageClock();
  const replaced = new Map(Object.entries(answers));
  const running = new Map();
  const listeners = new Map();
  const streams = [];
  const page = {
    app, document, clock, storage, prompts, log: [], events: [], toasts: [], recorders: [], calls: [], storageFull: false,
  };

  // Everything the page asks for passes here, so that a test can replace, hold back and count it.
  const ask = async (entry, real) => {
    page.log.push(entry);
    running.set(entry, entry.name);
    try {
      const answer = replaced.has(entry.name) ? replaced.get(entry.name) : real;
      return await (answer === real ? real() : typeof answer === 'function' ? answer(entry.body, real, entry) : answer);
    } finally {
      running.delete(entry);
    }
  };

  const ipcRenderer = {
    invoke: (channel, payload) => ask({ name: channel, body: structuredClone(payload) }, () => app.invoke(channel, structuredClone(payload)))
      .then((value) => structuredClone(value), (error) => { throw new Error(`Error invoking remote method '${channel}': ${error}`); }),
    send: (channel, payload, ...args) => { page.log.push({ name: channel, body: structuredClone(payload) }); app.send(channel, structuredClone(payload), ...structuredClone(args)); },
    on: (channel, fn) => { listeners.set(channel, [...(listeners.get(channel) || []), fn]); },
  };
  const deliver = ({ channel, payload }) => {
    const token = {};
    running.set(token, channel);
    setImmediate(() => { running.delete(token); for (const fn of listeners.get(channel) || []) fn({}, structuredClone(payload)); });
  };
  app.messages.push = (...items) => { Array.prototype.push.apply(app.messages, items); items.forEach(deliver); return app.messages.length; };

  const hubOrigin = new URL(await app.invoke('overlay:get-local-api-url')).origin;
  const pageFetch = (address, options = {}) => {
    const url = new URL(address);
    const isHub = url.origin === hubOrigin;
    const entry = {
      name: `${options.method || 'GET'} ${isHub ? '' : url.origin}${url.pathname}`,
      query: Object.fromEntries(url.searchParams),
      body: /^\s*[{[]/.test(options.body || '') ? JSON.parse(options.body) : options.body,
      aborted: false,
    };
    const { signal } = options;
    const stopped = new Promise((_resolve, reject) => {
      const stop = () => { entry.aborted = true; reject(new DOMException('The user aborted a request.', 'AbortError')); };
      if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    });
    const answer = ask(entry, async () => {
      if (!isHub) throw new TypeError('Failed to fetch');
      const res = await fetch(`${hubAddress}${url.pathname}${url.search}`, options);
      return httpStatus(res.status, await res.text());
    });
    return Promise.race([answer, stopped]).then((value) => {
      const status = value?.httpStatus ?? 200;
      const body = value?.httpStatus ? value.body : value;
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text) };
    });
  };

  class EventSource extends PageTarget {
    connection = new AbortController();

    constructor(address) {
      super();
      streams.push(this);
      this.listen(`${hubAddress}${new URL(address).pathname}${new URL(address).search}`).catch(() => { /* closed */ });
    }

    async listen(address) {
      const res = await fetch(address, { signal: this.connection.signal });
      this.isOpen = true;
      this.dispatch('open');
      let text = '';
      for await (const chunk of res.body) {
        text += Buffer.from(chunk).toString('utf8');
        for (let end = text.indexOf('\n\n'); end >= 0; end = text.indexOf('\n\n')) {
          const block = text.slice(0, end);
          text = text.slice(end + 2);
          const data = /^data: ?(.*)$/m.exec(block)?.[1];
          if (data === undefined) continue;
          const type = /^event: ?(.*)$/m.exec(block)?.[1] || 'message';
          page.events.push(type);
          this.dispatch(type, { data });
        }
      }
    }

    close() { this.connection.abort(); }
  }

  // The microphone: what the player says is the recording itself, so each transcription can only return its own words.
  class MediaRecorder {
    static isTypeSupported() { return true; }
    state = 'inactive';
    words = '';

    constructor(stream, { mimeType }) { Object.assign(this, { stream, mimeType }); page.recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      setImmediate(() => { this.ondataavailable?.({ data: new Blob([this.words]) }); this.onstop?.(); });
    }
  }
  class FileReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((bytes) => {
        this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`;
        this.onload?.();
        this.onloadend?.();
      });
    }
  }
  class RTCPeerConnection {
    constructor() { page.calls.push(this); }
    addTrack() {}
    createDataChannel() {
      this.channel = { readyState: 'connecting', sent: [], send: (text) => this.channel.sent.push(JSON.parse(text).type), close: () => { this.channel.readyState = 'closed'; } };
      return this.channel;
    }
    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async setLocalDescription() {}
    async setRemoteDescription() { this.channel.readyState = 'open'; this.channel.onopen?.(); }
    close() {}
    hear(event) { this.channel.onmessage?.({ data: JSON.stringify(event) }); }
  }
  const mediaDevices = {
    async getUserMedia() {
      const track = { enabled: true, stopped: false, stop() { track.stopped = true; } };
      page.track = track;
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    },
  };
  class Image {
    width = 100;
    height = 50;
    get src() { return this.address; }
    set src(address) { this.address = address; setImmediate(() => this.onload?.()); }
  }

  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => {
      if (page.storageFull) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      storage.set(key, String(value));
    },
    removeItem: (key) => storage.delete(key),
  };
  const context = vm.createContext({
    document, localStorage, console, URL, Blob, AbortController, EventSource, MediaRecorder, FileReader, RTCPeerConnection, Image,
    navigator: { mediaDevices },
    fetch: pageFetch,
    innerWidth: 1920,
    innerHeight: 1080,
    addEventListener: windowTarget.addEventListener.bind(windowTarget),
    removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
    setTimeout: (fn, ms, ...args) => clock.add(() => fn(...args), ms),
    setInterval: (fn, ms, ...args) => clock.add(() => fn(...args), ms, ms),
    clearTimeout: (id) => clock.timers.delete(id),
    clearInterval: (id) => clock.timers.delete(id),
    requestAnimationFrame: (fn) => clock.add(() => fn(clock.now), 16),
    cancelAnimationFrame: (id) => clock.timers.delete(id),
  });
  context.window = context;
  document.defaultView = windowTarget;
  const stack = document.getElementById('toast-stack');
  const showToast = stack.prepend.bind(stack);
  stack.prepend = (el) => { page.toasts.push(el.children.map((part) => oneLine(part.textContent))); showToast(el); };

  const electron = { ipcRenderer, contextBridge: { exposeInMainWorld: (name, api) => { context[name] = api; } } };
  new Function('require', fs.readFileSync(path.join(OVERLAY, 'preload.js'), 'utf8'))(() => electron);

  const el = (target) => (typeof target !== 'string' ? target : document.getElementById(target) || document.querySelector(/^[\w-]+$/.test(target) ? `#${target}` : target));
  const visible = (target) => { const found = el(target); return Boolean(found) && !findCover(found); };
  const usable = (target) => {
    const found = el(target);
    assert.ok(found, `${target} is not on the page`);
    const hiddenBy = findCover(found);
    assert.equal(hiddenBy && (hiddenBy.id || hiddenBy.className || hiddenBy.tagName), null, `${target} is hidden`);
    assert.equal(found.disabled, false, `${target} is disabled`);
    return found;
  };
  Object.assign(page, {
    el,
    visible,
    all: (selector) => document.querySelectorAll(selector),
    /** What the player reads there; '' when it is not visible. */
    text: (target) => (visible(target) ? oneLine(el(target).textContent) : ''),
    /** Waits until neither the page nor the app has anything left to do, except what the test holds back. */
    async idle() {
      const deadline = Date.now() + 30_000;
      for (let quiet = 0; quiet < 4;) {
        if (Date.now() > deadline) throw new Error(`The page is still waiting for ${[...running.values()].join(', ')}`);
        await new Promise((resolve) => { setImmediate(resolve); });
        quiet = running.size || clock.runDue() ? 0 : quiet + 1;
      }
    },
    async advance(ms) {
      const end = clock.now + ms;
      for (let due = clock.next(end); due; due = clock.next(end)) {
        clock.now = Math.max(clock.now, due[1].at);
        clock.runDue();
        await page.idle();
      }
      clock.now = end;
    },
    async click(target) {
      const found = usable(target);
      found.dispatch('mousedown');
      found.dispatch('mouseup');
      found.click();
      await page.idle();
    },
    async type(target, text) {
      const found = usable(target);
      found.focus();
      found.value = text;
      found.dispatch('input');
      await page.idle();
    },
    async choose(target, value) {
      const found = usable(target);
      assert.ok(found.options.some((option) => option.value === value && !option.disabled), `${target} does not offer ${value}`);
      found.value = value;
      found.dispatch('input');
      found.dispatch('change');
      await page.idle();
    },
    async press(target, key, init = {}) {
      usable(target).dispatch('keydown', { key, ...init });
      await page.idle();
    },
    /** A message from the main process. */
    async receive(channel, payload) {
      deliver({ channel, payload });
      await page.idle();
    },
    /** The bodies of everything the page asked for under this name, oldest first. */
    sent: (name) => page.log.filter((entry) => entry.name === name).map((entry) => entry.body),
    answer(name, value) { replaced.set(name, value); },
    /** Holds back the answers to these requests. Each one waits in the returned list for `go()` or `answer(value)`. */
    hold(name) {
      const waiting = [];
      const hadAnswer = replaced.has(name);
      const before = replaced.get(name);
      replaced.set(name, (body, real, entry) => new Promise((resolve, reject) => {
        running.delete(entry);
        const go = async (make) => {
          running.set(entry, name);
          await Promise.resolve().then(make).then(resolve, reject);
          await page.idle();
        };
        waiting.push({
          body,
          entry,
          answer: (value) => go(() => value),
          fail: (error) => go(() => { throw error; }),
          go: () => go(() => (!hadAnswer ? real() : typeof before === 'function' ? before(body, real, entry) : before)),
        });
      }));
      waiting.stop = () => { if (hadAnswer) replaced.set(name, before); else replaced.delete(name); };
      return waiting;
    },
    evaluate: (code) => vm.runInContext(code, context),
    close() { for (const stream of streams) stream.close(); },
  });
  t.after(() => page.close());

  for (const script of document.querySelectorAll('script')) compileScript(path.join(RENDERER, script.src)).runInContext(context);
  await app.waitFor(() => streams.at(-1)?.isOpen, 'the page to connect to the hub');
  await page.idle();
  return page;
}

// ------------------------------------------------------------------------------------------------------------
// What the player has: a game log, characters and Path of Building 2 codes
// ------------------------------------------------------------------------------------------------------------
const logLine = (message, level = 'INFO') => `2026/12/22 10:00:00 123456 cffb0734 [${level} Client 4242] ${message}`;
const login = () => [logLine('Async connecting to lon01.login.pathofexile2.com:21269'), logLine('Connected to lon01.login.pathofexile2.com in 31ms.'), logLine('[SCENE] Set Source [(null)]')];
const enter = (zone) => [
  logLine('Got Instance Details from login server', 'DEBUG'), logLine('Connecting to instance server at 10.0.0.1:6112'), logLine('Connect time to instance server was 12ms', 'DEBUG'),
  logLine('[SCENE] Set Source [(unknown)]'), logLine(`[SCENE] Set Source [${zone}]`), logLine(`: You have entered ${zone}.`),
];
const levelUp = (name, level) => logLine(`: ${name} (Sorceress) is now level ${level}`);
const logText = (...lines) => lines.flat().map((line) => `${line}\r\n`).join('');

// PoB2 writes no character name, only the hash of the character it imported last.
const pobImportTag = (name) => `<Import lastRealm="PC" lastLeague="Standard" exportParty="false"${name ? ` lastCharacterHash="${crypto.createHash('sha1').update(name).digest('hex')}"` : ''}/>`;
const pobXml = ({ name = '', level = 80, helmet = 'Old Crown', className = 'Sorceress', ascendClassName = 'Stormweaver' } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="${level}" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="1"/>
${pobImportTag(name)}
<Tree activeSpec="1"><Spec title="Default" classId="4" ascendClassId="1" nodes="54447"/></Tree>
<Skills activeSkillSet="1"><SkillSet id="1">
<Skill enabled="true" mainActiveSkill="1" slot="Weapon 1"><Gem nameSpec="Spark" level="16" quality="20" enabled="true"/></Skill>
<Skill enabled="true" mainActiveSkill="1" slot="Helmet"><Gem nameSpec="Orb of Storms" level="14" quality="0" enabled="true"/></Skill>
</SkillSet></Skills>
<Items activeItemSet="1"><Item id="1">Rarity: RARE
${helmet}
Iron Crown
--------
Item Level: 70
+50 to maximum Life</Item><ItemSet id="1"><Slot name="Helmet" itemId="1"/></ItemSet></Items>
<Config/>
</PathOfBuilding2>`;
const pobCode = (options) => zlib.deflateSync(Buffer.from(pobXml(options))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const savedBuild = (name, more = {}) => ({ ...parsePobXml(pobXml({ name, ...more }), { overrideCharacterName: name }), source: 'pob2', importSource: 'pob2', ...more.build });

const WITH_AI = { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'test-key-for-a-fake-provider' };
const POB_READY = { 'pob:engine-status': { available: true } };

/** Hero is playing and has a saved build with Spark as the main damage skill. The player has just opened the Build tab. */
async function openHero(t, { config = {}, answers = {}, builds = [savedBuild('Hero')], subTab = '', ...options } = {}) {
  const page = await openPage(t, {
    clientLog: logText(login(), enter('Clearfell Encampment'), levelUp('Hero', 80)),
    config: { pobLabAutoMode: 'manual', ...config },
    answers: { ...POB_READY, ...answers },
    builds,
    beforeOpen: (app) => { for (const { characterName } of builds) app.pobBridge.saveCharacterMemory(characterName, { playstyle: { primarySkills: ['Spark'] } }); },
    ...options,
  });
  await page.receive('overlay:open-drawer', { tab: 'build' });
  if (subTab) await page.click(`.build-subtab-btn[data-bsub="${subTab}"]`);
  return page;
}

module.exports = { POB_READY, WITH_AI, enter, httpStatus, levelUp, logLine, logText, login, openHero, openPage, pobCode, pobImportTag, pobXml, savedBuild };
