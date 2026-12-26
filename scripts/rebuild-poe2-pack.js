#!/usr/bin/env node
'use strict';
// Compiles checked-in census metadata, not proprietary game files, into a small worker/browser registry.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const folder = path.resolve(__dirname, '../kb/packs/poe2-1.0');
const worker = path.resolve(__dirname, '../overlay/pob-headless/coach_pack_runtime.json');
// A future patch supplies reviewed, normalized census artifacts; it never reads a player profile or installs PoB2.
const imports = new Set(['state_map.json','pob2_switches.json','sources_by_mechanic.json','patch_diff_1_0.json']);
const from = require.main === module && process.argv[2] === '--write' && process.argv[3] === '--from-compiled' && process.argv[4]
  ? path.resolve(process.argv[4]) : null;
const incoming = new Map();
const load = name => {
  const input = from && imports.has(name) ? from : folder;
  const raw = fs.readFileSync(path.join(input, name), 'utf8').replace(/\r\n/g, '\n');
  const result = JSON.parse(raw);
  if (input === from) {
    if (result.game !== 'PoE 2' || result.patchFamily !== '1.0' ||
        typeof result.pob2VersionBuiltAgainst !== 'string') throw Error('Unexpected census artifact '+name);
    incoming.set(name,{ raw:raw.endsWith('\n') ? raw : raw+'\n', revision:result.pob2VersionBuiltAgainst });
  }
  return result;
};
const aliases = {
  conditionEnemyElectrocute: 'conditionEnemyElectrocuted',
  enemyPhysicalDamageReduction: 'enemyPhysicalReduction',
  multiplierFrenzyCharges: 'overrideFrenzyCharges', multiplierPowerCharges: 'overridePowerCharges',
  multiplierEnduranceCharges: 'overrideEnduranceCharges',
};
const switches = {};
for (const row of load('pob2_switches.json').switches) {
  if (!/^[a-zA-Z][\w]*$/.test(row.var) || ['constructor', 'prototype'].includes(row.var) ||
      !['bool', 'number', 'list'].includes(row.type) || Object.hasOwn(switches, row.var)) throw Error('Invalid census switch');
  if (row.type === 'number' && (!Number.isFinite(row.min) || !Number.isFinite(row.max) || row.min > row.max)) continue;
  if (row.type === 'list' && (!Array.isArray(row.allowedValues) || !row.allowedValues.length)) continue;
  switches[row.var] = [row.type, row.min, row.max, row.allowedValues, row.defaultProbeSteps || [], row.mutuallyExclusiveWith || [], row.pobType];
}
for (const [alias, target] of Object.entries(aliases)) {
  if (!Object.hasOwn(switches, target)) delete aliases[alias];
}
const stateGraph = {};
for (const row of load('state_map.json').mechanics) {
  for (const spec of row.pob2Switches || []) {
    if (!Object.hasOwn(switches, spec.var)) continue;
    const result = stateGraph[spec.var] ||= [];
    const simplify = rows => (rows || []).filter(x => Number.isSafeInteger(x.nodeId) && x.name)
      .map(x => [x.nodeId, x.name, x.unread === true]);
    result.push([row.id, spec.condition || spec.var, simplify(row.appliers), simplify(row.rewards),
      simplify(row.consumers), row.triggerRequirements || [], row.isConsumed === true]);
  }
}
const stacks = {};
for (const [id, row] of Object.entries(load('sources_by_mechanic.json').families)) {
  const rows = Object.values(row.bySlot || {}).flat().filter(x =>
    typeof x.line === 'string' && /^\d+(?:\.\d+)?% increased (?:Skill Effect Duration|Cooldown Recovery Rate)$/.test(x.line));
  stacks[id] = [row.label, row.statKeys, row.multipliesWith, rows.map(x => [x.slot, x.name, x.line, x.costClass])];
}
const runtime = { schemaVersion: 1, switches, aliases, stateGraph, stacks };
const stable = object => JSON.stringify(object) + '\n';
const clean = value => Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
const manifest = load('pack_manifest.json');
function compile() {
  return stable({ ...runtime, switches: clean(switches), stateGraph: clean(stateGraph), stacks: clean(stacks) });
}
function refresh() {
  const runtimeText = compile();
  if (from) {
    load('patch_diff_1_0.json');
    const revisions = new Set([...incoming.values()].map(row=>row.revision));
    if (incoming.size !== imports.size || revisions.size !== 1) throw Error('Census artifacts must come from the same Path of Building revision');
    manifest.pob2VersionBuiltAgainst = [...revisions][0];
    for (const [name,row] of incoming) fs.writeFileSync(path.join(folder,name),row.raw);
  }
  fs.writeFileSync(worker, runtimeText);
  const browserFile = path.resolve(__dirname,'../hub/coach-combat-switches.js');
  const source = fs.readFileSync(browserFile,'utf8');
  const contents = 'window.POE2_COMBAT_SWITCHES = factory('+JSON.stringify(clean(switches))+','+JSON.stringify(aliases)+');';
  const replaced = source.replace(/window\.POE2_COMBAT_SWITCHES = factory\([^\r\n]*\);/,()=>contents);
  fs.writeFileSync(browserFile,replaced);
  for (const [name, row] of Object.entries(manifest.artifacts)) {
    const bytes = fs.readFileSync(path.join(folder, name));
    row.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    row.bytes = bytes.length;
  }
  fs.writeFileSync(path.join(folder, 'pack_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}
if (require.main === module) {
  if (process.argv[2] === '--write') refresh();
  else if (stable(JSON.parse(fs.readFileSync(worker, 'utf8'))) !== compile()) throw Error('Worker registry differs from pack');
}
module.exports = { compile };
