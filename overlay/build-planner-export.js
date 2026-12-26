const fs = require('fs');
const os = require('os');
const path = require('path');

const EXPORTS_DIR_NAME = 'PoE2 Companion Exports';
const EXPORTS_DIR_LABEL = `Documents\\${EXPORTS_DIR_NAME}`;
const MAX_SUPPORTS = 5;

/** The player's Documents folder. Windows can keep it in OneDrive or on another drive, and only Electron knows where. */
function getDocumentsDir() {
  try {
    return require('electron').app.getPath('documents');
  } catch {
    return path.join(os.homedir(), 'Documents');
  }
}

function getBuildPlannerDir(customDir = '') {
  if (customDir && String(customDir).trim()) return path.resolve(String(customDir).trim());
  // Default to a Companion exports directory; a chosen destination may differ.
  return path.join(getDocumentsDir(), EXPORTS_DIR_NAME);
}

/** Where a player's .build files can be: the exports folder, and where earlier versions put them when Documents was moved. */
function getBuildFileDirs(customDir = '') {
  const dir = getBuildPlannerDir(customDir);
  const earlier = path.join(os.homedir(), 'Documents', EXPORTS_DIR_NAME);
  return customDir || !path.relative(dir, earlier) ? [dir] : [dir, earlier];
}

function sanitizeBuildFileBase(name = '') {
  const clean = String(name || 'PoE2 Companion Build')
    .replace(/\.\.+/g, '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
  return clean || 'PoE2 Companion Build';
}

function stripPoE2MarkupBraces(text = '') {
  return String(text || '').replace(/[{}]/g, '').replace(/[\r\n]+/g, '\n').trim();
}

function listExistingBuildFiles(customDir = '') {
  const files = [];
  for (const dir of getBuildFileDirs(customDir)) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      // Nothing was exported there yet.
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.build') || files.some((file) => file.fileName === entry.name)) continue;
      const full = path.join(dir, entry.name);
      let displayName = entry.name.replace(/\.build$/i, '');
      let mtimeMs = 0;
      try {
        const st = fs.statSync(full);
        mtimeMs = st.mtimeMs;
        if (st.size <= 4 * 1024 * 1024) {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
          if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) {
            displayName = parsed.name.trim();
          }
        }
      } catch {
        // Use filename fallback
      }
      files.push({ fileName: entry.name, displayName, mtimeMs });
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { dir: getBuildPlannerDir(customDir), files };
}

function normalizeSupportId(s) {
  if (!s) return '';
  return typeof s === 'string' ? s : String(s.id || '');
}

const listOf = (value) => (Array.isArray(value) ? value : []);
const passiveIdOf = (passive) => (typeof passive === 'string' ? passive : String(passive?.id || ''));
const skillIdOf = (skill) => (typeof skill === 'string' ? skill : String(skill?.id || ''));
const groupNumberOf = (skill) => (skill && typeof skill === 'object' ? Number(skill.group_index || skill.socket_group_index) || 0 : 0);
/** Whether the additions fit into what a .build file holds. Anything of another shape would be lost when it is saved. */
function isBuildObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return [value.passives, value.skills, value.inventory_slots, ...listOf(value.skills).map((skill) => skill?.support_skills)]
    .every((list) => list === undefined || list === null || Array.isArray(list));
}
const positiveInt = (value) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0);

/**
 * Finds the skill entry a support belongs to: `{ index }`, or `{ reason }` if this file has no such entry.
 * PoB2's exporter writes no group numbers and leaves disabled groups out, so a group number only means something
 * in a file that has them. Otherwise "the 2nd Spark" decides.
 */
function findTargetSkill(skills, { skillId, childId, label, group, occurrence }) {
  const current = new Set(finalEntries(skills));
  const candidates = skills
    .map((skill, index) => ({ index, id: skillIdOf(skill), group: groupNumberOf(skill) }))
    .filter(({ index }) => current.has(skills[index]));
  let same = candidates.filter((entry) => !skillId || entry.id === skillId);
  if (childId?.[0] === '__no_active_spells__') {
    same = same.filter(({ index }) => !activeSockets(skills[index]).some((socket) =>
      socket?.enabled !== false && /(?:^|\/)SkillGem/.test(normalizeSupportId(socket)))).map(entry => ({ ...entry, exact: true }));
  } else if (childId) {
    // The worker numbers occurrences within a trigger and its complete set of
    // spells. Prefer that set, then a unique closest match in an edited plan.
    // A bare spell has no evidence that it belongs to this trigger.
    const wanted = [childId].flat();
    const matches = same.map((entry) => {
      const ids = activeSockets(skills[entry.index]).filter((s) => s?.enabled !== false).map(normalizeSupportId);
      const remaining = [...wanted];
      let extra = 0;
      for (const id of ids) {
        const at = remaining.indexOf(id);
        if (at >= 0) remaining.splice(at, 1);
        else if (/(?:^|\/)SkillGem/.test(id)) extra++;
      }
      const shared = wanted.length - remaining.length;
      return { ...entry, shared, extra, exact: shared === wanted.length && !extra };
    }).filter((entry) => entry.shared);
    if (matches.length) {
      const best = Math.max(...matches.map((entry) => entry.shared));
      const fewest = Math.min(...matches.filter((entry) => entry.shared === best).map((entry) => entry.extra));
      same = matches.filter((entry) => entry.shared === best && entry.extra === fewest);
      if (same.length > 1 && (best !== wanted.length || fewest) && !same.some((entry) => entry.group && entry.group === group)) {
        return { reason: `It is unclear which ${label} skill in this file is meant.` };
      }
    } else if (!skillId || same.length !== 1) {
      // With no shared spells, only an unambiguous trigger can be retargeted.
      same = same.filter(entry => group && entry.group === group);
    }
  }
  if (!same.length) return { reason: `This file has no ${label} skill.` };
  const nth = skillId && occurrence ? same[occurrence - 1] : null;
  if (group && [...current].some((skill) => groupNumberOf(skill) > 0)) {
    const numbered = same.find((entry) => entry.group === group);
    if (!numbered) return { reason: `This file has no ${label} skill in group ${group}.` };
    if (nth && nth !== numbered) return { reason: `It is unclear which ${label} skill in this file is meant.` };
    return numbered;
  }
  if (skillId && occurrence) {
    return nth || { reason: `It belongs to ${label} number ${occurrence}, but this file has only ${same.length}.` };
  }
  if (group) return same.find((entry) => entry.index === group - 1) || { reason: `It is unclear which ${label} skill in this file is meant.` };
  return same[0];
}

// PoB2's finalEntries keeps open-ended entries and every interval ending at the last specified level.
// A final addition must start after every earlier phase, and after its last prerequisite starts.
function finalPhase(list, parent) {
  const entries = listOf(list);
  const limit = Number(parent?.level_interval?.[1]);
  const finite = entries.reduce((max, p) => Math.max(max, Number(p?.level_interval?.[1]) || 0), 0);
  const open = entries.some((p) => !p?.level_interval?.[1]);
  if (!limit && !finite && !entries.some((p) => p?.level_interval?.[0] > 1)) return null;
  // A separate final interval is an explicit phase, even beside permanent entries.
  // A lone leveling interval beside permanent entries instead expires before the end.
  const staged = entries.some((p) => p?.level_interval?.[1] > 0 && p.level_interval[1] < finite);
  const later = entries.some((p) => p?.level_interval?.[0] > finite);
  const last = limit || (staged && !later ? finite : open || parent ? Math.max(100, finite) : finite);
  let first = Number(parent?.level_interval?.[0]) || 1;
  for (const p of entries) {
    const [start, end] = Array.isArray(p?.level_interval) ? p.level_interval : [];
    first = Math.max(first, end && end < last ? Number(end) + 1 : Number(start) || 1);
  }
  return [first, last];
}

function finalEntries(list, parent) {
  const entries = listOf(list);
  const endLevel = (p) => Number(p?.level_interval?.[1]) || Infinity;
  // Match PoB's import rule for existing entries, independently of the
  // interval used for additions that must last through the end of play.
  const lastLevel = Number(parent?.level_interval?.[1]) || entries.reduce((max, p) =>
    Math.max(max, Number(p?.level_interval?.[1]) || 0), 0);
  return entries.filter((p) => endLevel(p) >= lastLevel);
}

function activeSockets(skill) {
  const sockets = listOf(skill?.support_skills);
  const phase = finalPhase(sockets, skill);
  return sockets.filter((socket) => !phase || !socket?.level_interval?.[1] || socket.level_interval[1] >= phase[0]);
}

// Check each interval boundary. A support is only in use while its parent
// skill is active, and a helmet bonus only applies while it is equipped.
function lineageConflict(build, id, target, phase) {
  const start = (entry) => Number(entry?.level_interval?.[0]) || 1;
  const end = (entry) => Number(entry?.level_interval?.[1]) || Infinity;
  const first = Math.max(start(target), phase?.[0] || 1);
  const last = Math.min(end(target), phase?.[1] || Infinity);
  const changes = new Map([[first, 0]]);
  function interval(from, to, delta) {
    from = Math.max(first, from);
    if (from > Math.min(last, to)) return;
    changes.set(from, (changes.get(from) || 0) + delta);
    if (to < last) changes.set(to + 1, (changes.get(to + 1) || 0) - delta);
  }
  for (const skill of build.skills) {
    if (skill?.enabled === false) continue;
    for (const socket of listOf(skill?.support_skills)) {
      if (socket?.enabled !== false && normalizeSupportId(socket) === id) {
        interval(Math.max(start(skill), start(socket)), Math.min(end(skill), end(socket)), 1);
      }
    }
  }
  for (const slot of build.inventory_slots) {
    if (slot?.inventory_id !== 'Helm1' || slot.enabled === false) continue;
    // PoB2 writes a formatted item header. Player-authored plans may use unique_name.
    const text = String(slot.additional_text || '').replace(/<[^>]*>|[{}]/g, '').trim();
    const name = slot.unique_name || slot.item?.unique_name || slot.item?.name || slot.item_name || slot.name;
    const id = slot.item_id || slot.item?.id || slot.id;
    if (!/^Solus Ipse(?:,|$)/i.test(name || (!id && text.split(/\r?\n/)[0].trim()))
      && !/(?:^|\/)SolusIpse$/i.test(id)) continue;
    // RC25 recorded the equipped roll even when a note replaced the item.
    // In formatted exports the first modifier precedes any appended notes.
    const roll = text.match(/^\s*You can Socket (an additional copy|2 additional copies) of each Lineage Support Gem\b/im);
    const bonus = roll ? (roll[1].startsWith('2') ? 2 : 1) : 1;
    interval(start(slot), end(slot), -bonus);
  }
  let usedMinusBonus = 0;
  for (const level of [...changes.keys()].sort((a, b) => a - b)) {
    usedMinusBonus += changes.get(level);
    if (usedMinusBonus > 1) return level;
  }
  return null;
}

function mergeAdditionsIntoBuildJson(existing, added = {}, mainSkillId = '') {
  const invalidWeaponSet = row => row && typeof row === 'object' && Object.hasOwn(row, 'weapon_set') &&
    (!Number.isInteger(row.weapon_set) || row.weapon_set < 0 || row.weapon_set > 2);
  if ([...listOf(existing?.passives), ...listOf(added?.passives)].some(invalidWeaponSet)) {
    throw new Error('This build uses a weapon set the .build format cannot store.');
  }
  const out = {
    ...(existing && typeof existing === 'object' ? existing : {}),
    passives: Array.isArray(existing?.passives) ? [...existing.passives] : [],
    skills: Array.isArray(existing?.skills) ? existing.skills.map((sk) => {
      if (typeof sk === 'string') return sk;
      if (!sk || typeof sk !== 'object') return sk;
      return {
        ...sk,
        ...(Array.isArray(sk.support_skills) ? { support_skills: [...sk.support_skills] } : {}),
      };
    }) : [],
    inventory_slots: Array.isArray(existing?.inventory_slots) ? existing.inventory_slots.map((s) => (s && typeof s === 'object' ? { ...s } : s)) : [],
  };
  // Migrate the old allowance into a standard Planner field for later merges.
  for (const slot of out.inventory_slots) {
    if (!slot || typeof slot !== 'object' || !Object.hasOwn(slot, 'lineage_bonus')) continue;
    if (slot.inventory_id === 'Helm1' && slot.unique_name === 'Solus Ipse' && [1, 2].includes(slot.lineage_bonus)) {
      const copies = slot.lineage_bonus === 2 ? '2 additional copies' : 'an additional copy';
      const line = 'You can Socket ' + copies + ' of each Lineage Support Gem, in different Skills';
      slot.additional_text = [line, slot.additional_text].filter(Boolean).join('\n');
    }
    delete slot.lineage_bonus;
  }
  const wrongAscendancy = added.treeAscendancy && out.ascendancy && added.treeAscendancy !== out.ascendancy;
  if (added.ascendancy && !out.ascendancy) out.ascendancy = added.ascendancy;

  let removedPassives = 0;
  let addedPassives = 0;
  let addedSupports = 0;
  // What the player ticked but this file did not need or take. What was only added along with it has no name.
  const notAdded = [];
  const alreadyThere = ({ name }) => { if (name) notAdded.push({ name, reason: 'This file already has it.' }); };

  // Match PoB2's finalEntries. Earlier intervals remain in the guide but cannot supply a final prerequisite.
  const phase = finalPhase(out.passives);
  const final = new Set(finalEntries(out.passives));

  // 1. Take out respecced passives, then merge new ones (preserve BOTH string-form and object-form entries without duplicating!)
  for (const { name, ids } of listOf(added.removedPassives)) {
    const previousCount = removedPassives;
    out.passives = out.passives.flatMap((p) => {
      if (!final.has(p) || !ids.includes(passiveIdOf(p))) return [p];
      removedPassives++;
      const start = p?.level_interval?.[0] || 1;
      if (!phase || start >= phase[0]) return [];
      // A refunded node may also be part of the path used while leveling.
      const record = typeof p === 'string' ? { id: p } : p;
      return [{ ...record, level_interval: [start, phase[0] - 1] }];
    });
    if (removedPassives === previousCount) notAdded.push({ name, reason: 'This file does not have this passive.' });
  }
  const passiveIdx = new Map();
  out.passives.forEach((p, idx) => {
    const pid = passiveIdOf(p);
    if (pid && final.has(p)) passiveIdx.set(pid, idx);
  });
  for (const p of listOf(added.passives)) {
    if (!p || !p.id) continue;
    if (wrongAscendancy && added.ascendancyIds?.includes(p.id)) {
      if (p.name) notAdded.push({ name: p.name, reason: 'This file uses a different Ascendancy.' });
      continue;
    }
    if (Object.hasOwn(p, 'weapon_set') && (!Number.isInteger(p.weapon_set) || p.weapon_set < 0 || p.weapon_set > 2)) throw new Error('This build uses a weapon set the .build format cannot store.');
    const key = String(p.id);
    const note = p.additional_text ? stripPoE2MarkupBraces(p.additional_text) : '';
    if (passiveIdx.has(key)) {
      const idx = passiveIdx.get(key);
      const cur = out.passives[idx];
      if (note && typeof cur === 'string') {
        out.passives[idx] = { id: cur, weapon_set: 0, additional_text: note };
      } else if (note && cur && typeof cur === 'object' && !cur.additional_text) {
        out.passives[idx] = { ...cur, additional_text: note };
      }
      alreadyThere(p);
    } else {
      const rec = { id: key, weapon_set: p.weapon_set ?? 0, ...(phase && { level_interval: phase }) };
      if (note) rec.additional_text = note;
      passiveIdx.set(key, out.passives.length);
      out.passives.push(rec);
      addedPassives += 1;
    }
  }

  if (out.passives.some(row => row && typeof row === 'object' && Object.hasOwn(row, 'weapon_set') &&
    (!Number.isInteger(row.weapon_set) || row.weapon_set < 0 || row.weapon_set > 2))) throw new Error('This build uses a weapon set the .build format cannot store.');

  // PoB2 infers the final level from the greatest remaining finite endpoint. A new path
  // carries it already. Otherwise keep an open survivor through the game's level cap.
  if (removedPassives && phase && finalEntries(out.passives).some((p) => p?.level_interval?.[1] < phase[1])) {
    const anchor = out.passives.findIndex((p) => !p?.level_interval?.[1]);
    if (anchor >= 0) {
      const p = out.passives[anchor];
      out.passives[anchor] = { ...(typeof p === 'string' ? { id: p } : p), level_interval: [p?.level_interval?.[0] || 1, Math.max(100, phase[1])] };
    } else {
      // There is no representation for an empty last phase. Leave the original tree intact.
      out.passives = [...existing.passives];
      removedPassives = 0;
      for (const { name } of listOf(added.removedPassives)) {
        if (notAdded.some((entry) => entry.name === name)) continue;
        notAdded.push({ name, reason: 'Refunding the entire final tree would restore an earlier leveling tree. Choose a replacement path too.' });
      }
    }
  }

  // 2. Add each support to the exact skill it was chosen for, or say why that is not possible
  const skippedSupportDetails = [];
  const lineageEdits = [];
  const addedToSkill = new Map(); // skill entry -> the names of the supports added to it here, by id
  // Reserve exact trigger/spell matches before considering a retargeted edit.
  // Resolve against the original file so edit order cannot change ownership.
  const targets = listOf(added.supports).map((s, position) => s && findTargetSkill(out.skills, {
    skillId: String(s.target_skill_id || mainSkillId || ''),
    childId: added.supportChildren?.[position],
    label: String(s.target_skill_name || s.target_skill_id || mainSkillId || 'main'),
    group: positiveInt(s.target_skill_group_index),
    occurrence: positiveInt(s.target_skill_occurrence),
  }));
  const compatibleWith = (position, sockets) => {
    const compatible = added.supportCompatibility?.[position];
    const skillId = String(added.supports[position].target_skill_id || mainSkillId || '');
    return !compatible || compatible[skillId] || sockets.some(socket =>
      socket?.enabled !== false && compatible[normalizeSupportId(socket)]);
  };
  const supportWindow = (targetSkill, s) => {
    const sockets = listOf(targetSkill.support_skills);
    let activeSupports = activeSockets(targetSkill);
    let supportPhase = sockets.some((support) => support?.level_interval) ? finalPhase(sockets, targetSkill) : null;
    // For a named swap, use the last actual support phase even if the skill
    // continues beyond it. A new socket still starts after expired phases.
    const finalSockets = finalEntries(sockets);
    if (!activeSupports.some((socket) => listOf(s.replaces_ids).includes(normalizeSupportId(socket)))
      && finalSockets.some((socket) => listOf(s.replaces_ids).includes(normalizeSupportId(socket)))) {
      const end = Math.max(...finalSockets.map((socket) => socket?.level_interval?.[1] || 0));
      const throughEnd = sockets.filter((socket) => (socket?.level_interval?.[0] || 1) <= end);
      activeSupports = finalSockets.filter((socket) => throughEnd.includes(socket));
      supportPhase = finalPhase(throughEnd, { level_interval: [targetSkill.level_interval?.[0] || 1, end] });
    }
    return { activeSupports, supportPhase };
  };
  const reserved = new Set();
  const claims = new Map();
  targets.forEach((target, position) => {
    const children = added.supportChildren?.[position];
    if (!children || !target || target.reason) return;
    const support = added.supports[position];
    const { activeSupports: sockets, supportPhase } = supportWindow(out.skills[target.index], support);
    const canSwap = sockets.some(socket => listOf(support.replaces_ids).includes(normalizeSupportId(socket)));
    if ((!canSwap && sockets.length >= MAX_SUPPORTS) || (supportPhase && supportPhase[0] > supportPhase[1])
        || !support.id || sockets.some(socket => normalizeSupportId(socket) === String(support.id))
        || !compatibleWith(position, sockets)) return;
    if (target.exact) {
      reserved.add(target.index);
      return;
    }
    const owners = claims.get(target.index) || new Set();
    // Occurrences are numbered within each resolved spell set, even for name-only picks.
    owners.add(JSON.stringify([support.target_skill_occurrence || support.target_skill_group_index, [children].flat().sort()]));
    claims.set(target.index, owners);
  });
  for (const [position, s] of listOf(added.supports).entries()) {
    if (!s || !s.id) continue;
    const sid = String(s.id);
    const skillId = String(s.target_skill_id || mainSkillId || '');
    const label = String(s.target_skill_name || skillId || 'main');
    const skip = (reason) => skippedSupportDetails.push({ name: String(s.name || sid), targetSkill: String(s.target_skill_name || ''), reason });
    const target = targets[position];
    if (!target.exact && added.supportChildren?.[position] && reserved.has(target.index)) {
      skip('Another selected trigger matches the spells in this file exactly.');
      continue;
    }
    if (claims.get(target.index)?.size > 1 && !target.exact) {
      skip('Several selected triggers would use the same skill in this file.');
      continue;
    }
    if (target.reason) {
      skip(target.reason);
      continue;
    }
    if (typeof out.skills[target.index] === 'string') out.skills[target.index] = { id: out.skills[target.index], support_skills: [] };
    const targetSkill = out.skills[target.index];
    if (!targetSkill || typeof targetSkill !== 'object') {
      skip(`The ${label} skill in this file cannot be read.`);
      continue;
    }
    if (!Array.isArray(targetSkill.support_skills)) targetSkill.support_skills = [];
    const sockets = targetSkill.support_skills;
    const { activeSupports, supportPhase } = supportWindow(targetSkill, s);
    if (supportPhase && supportPhase[0] > supportPhase[1]) {
      skip('This support has no active levels in the selected phase.');
      continue;
    }
    if (!compatibleWith(position, activeSupports)) {
      skip('This support does not work with the spells in this file.');
      continue;
    }
    if (activeSupports.some((support) => normalizeSupportId(support) === sid)) {
      skip(`${label} already has it in this file.`);
      continue;
    }
    const note = s.additional_text ? stripPoE2MarkupBraces(s.additional_text) : '';
    const entry = note || supportPhase
      ? { id: sid, ...(note && { additional_text: note }), ...(supportPhase && { level_interval: supportPhase }) } : sid;
    if (!addedToSkill.has(targetSkill)) addedToSkill.set(targetSkill, new Map());
    const addedHere = addedToSkill.get(targetSkill);
    const placeOf = (id) => targetSkill.support_skills.findIndex((support) => activeSupports.includes(support) && normalizeSupportId(support) === id);
    const replacedId = listOf(s.replaces_ids).find((id) => placeOf(id) >= 0);
    if (addedHere.has(replacedId)) {
      skip(`${label} takes only one of these, and ${addedHere.get(replacedId)} was added first.`);
      continue;
    }
    if (!replacedId && activeSupports.length >= MAX_SUPPORTS) {
      skip(`${label} already has ${MAX_SUPPORTS} supports in this file.`);
      continue;
    }
    const index = replacedId ? placeOf(replacedId) : -1;
    const previous = sockets[index];
    if (replacedId) {
      const start = previous?.level_interval?.[0] || targetSkill.level_interval?.[0] || 1;
      if (supportPhase && start < supportPhase[0]) {
        // Keep the original support for leveling. Only the final phase gets the swap.
        targetSkill.support_skills[index] = { ...(typeof previous === 'string' ? { id: previous } : previous), level_interval: [start, supportPhase[0] - 1] };
        targetSkill.support_skills.push(entry);
      } else {
        targetSkill.support_skills[index] = entry;
      }
    } else {
      targetSkill.support_skills.push(entry);
    }
    if (s.lineage_limit) {
      // Defer the cap until every successful replacement has released its
      // original socket. Later picks lose ties, including after a rollback.
      lineageEdits.push({ sid, targetSkill, supportPhase, skip, position });
    }
    addedHere.set(sid, String(s.name || sid));
    addedSupports += 1;
  }

  for (let i = lineageEdits.length - 1; i >= 0; i--) {
    const edit = lineageEdits[i];
    const conflict = lineageConflict(out, edit.sid, edit.targetSkill, edit.supportPhase);
    if (!conflict) continue;
    // A rejected addition may have occupied the last socket or displaced
    // another support. Re-evaluate the remaining picks at their original indices.
    edit.skip('Lineage support limit reached at level ' + conflict + ' in this file.');
    const supports = added.supports.slice();
    supports[edit.position] = null;
    const retry = mergeAdditionsIntoBuildJson(existing, { ...added, supports }, mainSkillId);
    retry.counts.skippedSupports++;
    retry.skippedSupportDetails.unshift(skippedSupportDetails.at(-1));
    return retry;
  }

  // 3. Merge gear upgrade and anointment notes into inventory_slots (preserve existing slot metadata!)
  const mergeSlotNote = (item) => {
    if (!item || !item.inventory_id) return 0;
    const invId = String(item.inventory_id);
    const slotX = Number(item.slot_x || 0);
    const note = stripPoE2MarkupBraces(item.additional_text || '');
    if (!note) return 0;
    const idx = out.inventory_slots.findIndex(
      (s) => s && typeof s === 'object' && String(s.inventory_id || '') === invId && Number(s.slot_x || 0) === slotX
    );
    if (idx >= 0) {
      const prev = out.inventory_slots[idx];
      const rawPrevNote = String(prev.additional_text || '');
      const prevNoteNorm = stripPoE2MarkupBraces(rawPrevNote);
      if (prevNoteNorm === note || prevNoteNorm.includes(note)) {
        // True no-op: do not mutate or strip braces from existing player note when recommendation is already present!
        alreadyThere(item);
        return 0;
      }
      const rawPrevTrimmed = rawPrevNote.trim();
      const combinedNote = !rawPrevTrimmed ? note : `${rawPrevTrimmed}\n---\n${note}`;
      out.inventory_slots[idx] = { ...prev, inventory_id: invId, slot_x: slotX, additional_text: combinedNote };
    } else {
      out.inventory_slots.push({ inventory_id: invId, slot_x: slotX, additional_text: note });
    }
    return 1;
  };
  const mergeSlotNotes = (items) => listOf(items).reduce((count, item) => count + mergeSlotNote(item), 0);
  const addedItems = mergeSlotNotes(added.items);
  const addedAnoints = mergeSlotNotes(added.anoints);

  return {
    merged: out,
    counts: { addedPassives, removedPassives, addedSupports, addedItems, addedAnoints, skippedSupports: skippedSupportDetails.length },
    skippedSupportDetails,
    notAdded,
  };
}

/** Puts the finished file in place in one step, or leaves nothing behind and what was there as it was. */
function saveWhole(tmp, targetPath, content) {
  try {
    fs.writeFileSync(tmp, JSON.stringify(content, null, 2), 'utf8');
    fs.renameSync(tmp, targetPath);
  } catch {
    fs.rmSync(tmp, { force: true });
    throw new Error(`${path.basename(targetPath)} could not be saved. Close other programs that use it, check that it is not read-only and that the disk is not full, then try again.`);
  }
}

function writeOrMergeBuildFile({
  mode = 'new',
  targetFileName = '',
  buildName = 'PoE2 Companion Build',
  treeVersion = '1.0',
  fullBuildObj = null,
  addedEntries = {},
  mainSkillId = '',
  skippedSupports = [],
  notAdded = [],
  customDir = '',
  inspectOnly = false,
  expectedTree,
} = {}) {
  const dir = getBuildPlannerDir(customDir);
  const dirLabel = customDir ? path.basename(dir) : EXPORTS_DIR_LABEL;
  // What the PoB2 engine could not place plus what this file has no room for, in one list for the player.
  const report = (outcome) => {
    const all = [...listOf(skippedSupports), ...outcome.skippedSupportDetails];
    return {
      dir,
      dirLabel,
      counts: { ...outcome.counts, skippedSupports: all.length },
      skippedSupportDetails: all,
      notAdded: [...listOf(notAdded), ...outcome.notAdded],
    };
  };
  fs.mkdirSync(dir, { recursive: true });
  const uniqueTmp = (p) => `${p}.${process.pid}.${Date.now()}.tmp`;

  if (mode === 'merge') {
    const safeName = path.basename(String(targetFileName || '').trim());
    if (!safeName || !safeName.toLowerCase().endsWith('.build')) {
      return { ok: false, error: 'Select an existing .build file to update.' };
    }
    const targetPath = path.resolve(dir, safeName);
    const sourcePath = getBuildFileDirs(customDir).map((folder) => path.resolve(folder, safeName)).find((file) => fs.existsSync(file));
    if (path.dirname(targetPath) !== path.resolve(dir) || !sourcePath) {
      return { ok: false, error: `That .build file is no longer in ${dirLabel}.` };
    }
    try {
      const st = fs.lstatSync(sourcePath);
      if (st.isSymbolicLink() || !st.isFile()) {
        return { ok: false, error: 'Selected .build target must be a regular file.' };
      }
    } catch {
      return { ok: false, error: 'Selected .build file could not be verified.' };
    }
    let existing;
    try {
      existing = JSON.parse(fs.readFileSync(sourcePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return { ok: false, error: 'Could not read that .build JSON file.' };
    }
    if (!isBuildObject(existing)) {
      return { ok: false, error: 'That file is not a PoE 2 .build file this app can add to. It was left as it is.' };
    }

    // Only the destination tree is sent to PoB2. A later edit invalidates its paths and point counts.
    const tree = { ascendancy: existing.ascendancy || '', passives: listOf(existing.passives).map((p) =>
      typeof p === 'string' ? { id: p } : p) };
    if (inspectOnly) return { ok: true, tree };
    if (expectedTree && JSON.stringify(tree) !== JSON.stringify(expectedTree)) {
      return { ok: false, error: 'The passive tree changed during export. Open the updated file and try again.' };
    }

    let mergedResult;
    try { mergedResult = mergeAdditionsIntoBuildJson(existing, addedEntries, mainSkillId); }
    catch (error) { return { ok: false, error: error.message }; }

    // Require a verified backup before modifying an existing user .build file
    const backupPath = `${targetPath}.bak`;
    try {
      fs.copyFileSync(sourcePath, backupPath);
    } catch (err) {
      return { ok: false, error: `Could not back up existing .build file before merging: ${err.message}` };
    }

    const { merged, ...outcome } = mergedResult;
    const tmp = uniqueTmp(targetPath);
    saveWhole(tmp, targetPath, merged);
    return {
      ok: true,
      mode: 'merge',
      filePath: targetPath,
      fileName: safeName,
      backupPath,
      ...report(outcome),
    };
  }

  // mode === 'new': NEVER silently overwrite an existing same-name .build file!
  const baseName = sanitizeBuildFileBase(buildName);
  const verTag = String(treeVersion || '1.0').replace(/_/g, '.').replace(/[^0-9.]/g, '') || '1.0';
  const makeFileName = (suffix = '') =>
    /\[\d+\.\d+\]$/.test(baseName)
      ? `${baseName}${suffix}.build`
      : `${baseName}${suffix} [${verTag}].build`;

  let fileName = makeFileName('');
  let targetPath = path.resolve(dir, fileName);
  for (let n = 2; fs.existsSync(targetPath) && n <= 99; n += 1) {
    fileName = makeFileName(` (${n})`);
    targetPath = path.resolve(dir, fileName);
  }
  if (path.dirname(targetPath) !== path.resolve(dir) || fs.existsSync(targetPath)) {
    return { ok: false, error: 'Could not allocate a unique .build file name.' };
  }

  const seed = fullBuildObj && typeof fullBuildObj === 'object'
    ? fullBuildObj
    : { name: baseName, author: 'PoE2 Companion', passives: [], skills: [], inventory_slots: [] };
  seed.name = String(buildName || seed.name || baseName).trim().slice(0, 80);
  seed.author = seed.author || 'PoE2 Companion';

  let mergedResult;
  try { mergedResult = mergeAdditionsIntoBuildJson(seed, addedEntries, mainSkillId); }
  catch (error) { return { ok: false, error: error.message }; }
  const { merged, ...outcome } = mergedResult;
  const tmp = uniqueTmp(targetPath);
  saveWhole(tmp, targetPath, merged);
  return {
    ok: true,
    mode: 'new',
    filePath: targetPath,
    fileName,
    ...report(outcome),
  };
}

module.exports = {
  getBuildPlannerDir,
  sanitizeBuildFileBase,
  stripPoE2MarkupBraces,
  listExistingBuildFiles,
  finalPassives: finalEntries,
  mergeAdditionsIntoBuildJson,
  writeOrMergeBuildFile,
};
