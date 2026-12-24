'use strict';

// The installed Electron's API, read from its own type file (node_modules/electron/electron.d.ts).
//   checkElectronUsage()  finds calls in the app's code that this Electron does not have
//   strictElectron()      wraps a test's fake Electron so that it cannot offer more than the real one

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ELECTRON_DIR = path.join(__dirname, '..', '..', 'node_modules', 'electron');
const TYPES = fs.readFileSync(path.join(ELECTRON_DIR, 'electron.d.ts'), 'utf8').split(/\r?\n/);
const ELECTRON_VERSION = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'package.json'), 'utf8')).version;

// type name -> { parent, statics, members }, each a Map of member name -> { method, returnsPromise }
const types = new Map();
// process -> Map of what require('electron') offers there -> { type, isClass }
const modules = { Common: new Map(), Main: new Map(), Renderer: new Map() };

let openType = null;
let openNamespace = null;
for (const line of TYPES) {
  const typeStart = line.match(/^ {2}(?:class|interface) (\w+)(?:<[^{]*>)?(?: extends ([\w.]+))?.*\{$/);
  if (typeStart) {
    if (!types.has(typeStart[1])) types.set(typeStart[1], { parent: typeStart[2] || '', statics: new Map(), members: new Map() });
    openType = types.get(typeStart[1]);
    continue;
  }
  const namespaceStart = line.match(/^ {2}namespace (\w+) \{$/);
  if (namespaceStart) { openNamespace = modules[namespaceStart[1]] || null; continue; }
  if (/^ {2}\}/.test(line)) { openType = null; openNamespace = null; continue; }
  if (openType) {
    const member = line.match(/^ {4}(static )?(?:readonly )?(\w+)\??(?:<.*?>)?([(:])/);
    if (!member) continue;
    const table = member[1] ? openType.statics : openType.members;
    const returnsPromise = member[3] === '(' && /\): Promise</.test(line);
    if (!table.has(member[2])) table.set(member[2], { method: member[3] === '(', returnsPromise });
  } else if (openNamespace) {
    const value = line.match(/^ {4}const (\w+): (typeof )?(\w+);/);
    const cls = line.match(/^ {4}class (\w+) extends Electron\.(\w+)/);
    if (value) openNamespace.set(value[1], { type: value[3], isClass: Boolean(value[2]) });
    if (cls) openNamespace.set(cls[1], { type: cls[2], isClass: true });
  }
}

function findMember(typeName, member, { isStatic = false } = {}) {
  for (let name = typeName; name; name = types.get(name)?.parent) {
    if (/EventEmitter$/.test(name)) return member in EventEmitter.prototype ? { method: true, returnsPromise: false } : null;
    const type = types.get(name);
    const found = (isStatic ? type?.statics : type?.members)?.get(member);
    if (found) return found;
  }
  return null;
}

function electronModule(name, processType = 'Main') {
  return modules[processType].get(name) || modules.Common.get(name) || null;
}

// Blanks out comments, strings and regular expressions (keeping line breaks), so only code is searched.
function codeOnly(source) {
  const out = [...source];
  const blank = (from, to) => { for (let i = from; i < to; i += 1) if (out[i] !== '\n') out[i] = ' '; };
  const templateDepth = [];
  let braces = 0;
  let i = 0;
  const skipTemplateText = (start) => {
    let j = start;
    while (j < source.length && source[j] !== '`' && !(source[j] === '$' && source[j + 1] === '{')) j += source[j] === '\\' ? 2 : 1;
    blank(start, j);
    if (source[j] === '`') return j + 1;
    templateDepth.push(braces);
    return j + 2;
  };
  while (i < source.length) {
    const c = source[i];
    const two = source.slice(i, i + 2);
    if (two === '//') {
      const end = source.indexOf('\n', i);
      blank(i, end < 0 ? source.length : end);
      i = end < 0 ? source.length : end;
    } else if (two === '/*') {
      const end = source.indexOf('*/', i) + 2;
      blank(i, end);
      i = end;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (source[j] !== c) j += source[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
    } else if (c === '`') {
      i = skipTemplateText(i + 1);
    } else if (c === '}' && templateDepth.at(-1) === braces) {
      templateDepth.pop();
      i = skipTemplateText(i + 1);
    } else if (c === '/' && /(?:^|[=(,:;!&|?{}[\n+]|\breturn|\btypeof)\s*$/.test(out.slice(Math.max(0, i - 20), i).join(''))) {
      let j = i + 1;
      let inClass = false;
      while (inClass || source[j] !== '/') {
        if (source[j] === '[') inClass = true;
        if (source[j] === ']') inClass = false;
        j += source[j] === '\\' ? 2 : 1;
      }
      blank(i + 1, j);
      i = j + 1;
    } else {
      if (c === '{') braces += 1;
      if (c === '}') braces -= 1;
      i += 1;
    }
  }
  return out.join('');
}

// The names the app's own code uses for objects Electron hands it.
const INSTANCE_NAMES = {
  mainWindow: 'BrowserWindow', guideWindow: 'BrowserWindow', win: 'BrowserWindow',
  webContents: 'WebContents', session: 'Session', tray: 'Tray', img: 'NativeImage', outImg: 'NativeImage', croppedPng: 'Buffer',
};

/**
 * Returns a list of problems in one source file: Electron modules or members that do not exist in this
 * Electron, and module calls whose Promise is dropped or used as if it were the value.
 */
function checkElectronUsage(source, { processType = 'Main' } = {}) {
  const code = codeOnly(source);
  const problems = [];
  const at = (index) => `line ${code.slice(0, index).split('\n').length}`;
  const aliases = new Map();
  for (const [, names] of source.matchAll(/const \{([^}]*)\} = require\('electron'\)/g)) {
    for (const part of names.split(',').map((s) => s.trim()).filter(Boolean)) {
      const [name, alias = name] = part.split(/\s*:\s*/);
      if (!electronModule(name, processType)) problems.push(`'electron' has no ${name}`);
      aliases.set(alias, name);
    }
  }
  // A module that is passed in (clipboard, nativeImage, ...) keeps its Electron name, so names count without an import too.
  for (const name of [...modules.Common.keys(), ...modules[processType].keys()]) {
    if (/^[a-z]/.test(name) || ['BrowserWindow', 'Menu', 'Tray'].includes(name)) if (!aliases.has(name)) aliases.set(name, name);
  }
  if (aliases.get('electronIpcMain')) aliases.delete('ipcMain'); // main.js wraps it under the same name

  // `nameEnd` is where the called name ends, with its opening bracket next.
  const isPromiseHandled = (start, nameEnd) => {
    let depth = 0;
    let end = nameEnd;
    do { if (code[end] === '(') depth += 1; if (code[end] === ')') depth -= 1; end += 1; } while (depth > 0 && end < code.length);
    return /(?:\bawait|\breturn|=>)\s*$/.test(code.slice(0, start)) || /^\s*\.(?:then|catch|finally)\(/.test(code.slice(end));
  };

  for (const [alias, name] of aliases) {
    const { type, isClass } = electronModule(name, processType) || {};
    if (!type) continue;
    for (const use of code.matchAll(new RegExp(`(?<![.\\w$])${alias}\\??\\.(\\w+)(\\s*\\()?`, 'g'))) {
      const member = findMember(type, use[1], { isStatic: isClass });
      const label = `${at(use.index)}: ${name}.${use[1]}`;
      if (!member) { problems.push(`${label} does not exist`); continue; }
      if (use[2] && !member.method) problems.push(`${label} is not a function`);
      if (!use[2] || !member.returnsPromise) continue;
      if (!isPromiseHandled(use.index, use.index + use[0].length - 1)) problems.push(`${label}() returns a Promise that is not awaited`);
    }
  }
  for (const [name, type] of Object.entries(INSTANCE_NAMES)) {
    if (!types.has(type)) continue;
    // The match starts where the whole expression does, as in this.activePopup.win.loadURL(url).
    for (const use of code.matchAll(new RegExp(`(?:[\\w$]+\\??\\.)*\\b${name}\\??\\.(\\w+)(\\s*\\()?`, 'g'))) {
      const member = findMember(type, use[1]);
      const label = `${at(use.index)}: ${type}.${use[1]}`;
      if (!member) problems.push(`${label} does not exist`);
      else if (use[2] && member.returnsPromise && !isPromiseHandled(use.index, use.index + use[0].length - 1)) {
        problems.push(`${label}() returns a Promise that is not awaited`);
      }
    }
  }
  return problems;
}

/** Wraps one fake object: reading anything the real type does not have, or the fake forgot, throws. */
function strict(typeName, fake, { isStatic = false, label = typeName } = {}) {
  return new Proxy(fake, {
    get(target, prop) {
      if (typeof prop === 'symbol' || prop === 'constructor') return target[prop];
      if (!findMember(typeName, prop, { isStatic })) throw new TypeError(`${label}.${prop} does not exist in Electron ${ELECTRON_VERSION}`);
      if (!(prop in target)) throw new TypeError(`The test's fake ${label} does not implement ${prop}`);
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function strictElectron(fakes, processType = 'Main') {
  const wrapped = {};
  for (const [name, fake] of Object.entries(fakes)) {
    const entry = electronModule(name, processType);
    if (!entry) throw new TypeError(`Electron ${ELECTRON_VERSION} has no ${name}`);
    wrapped[name] = typeof fake === 'function' ? fake : strict(entry.type, fake, { isStatic: entry.isClass, label: name });
  }
  return new Proxy(wrapped, {
    get(target, prop) {
      if (typeof prop === 'symbol' || prop in target) return target[prop];
      throw new TypeError(electronModule(prop, processType) ? `The test's fake electron does not implement ${prop}` : `Electron ${ELECTRON_VERSION} has no ${prop}`);
    },
  });
}

module.exports = { ELECTRON_VERSION, checkElectronUsage, codeOnly, electronModule, findMember, strict, strictElectron };
