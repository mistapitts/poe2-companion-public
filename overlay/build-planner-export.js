const fs = require('fs');
const os = require('os');
const path = require('path');

const EXPORTS_DIR_LABEL = 'Documents\\PoE2 Companion Exports';

function getBuildPlannerDir(customDir = '') {
  if (customDir && String(customDir).trim()) return path.resolve(String(customDir).trim());
  // Default to a Companion exports directory; a chosen destination may differ.
  return path.join(os.homedir(), 'Documents', 'PoE2 Companion Exports');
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
  const dir = getBuildPlannerDir(customDir);
  if (!fs.existsSync(dir)) return { dir, files: [] };
  const files = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.build')) continue;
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
  } catch {
    // ignore
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { dir, files };
}

function normalizeSupportId(s) {
  if (!s) return '';
  return typeof s === 'string' ? s : String(s.id || '');
}

const skillIdOf = (skill) => (typeof skill === 'string' ? skill : String(skill?.id || ''));
const groupNumberOf = (skill) => (skill && typeof skill === 'object' ? Number(skill.group_index || skill.socket_group_index) || 0 : 0);
const positiveInt = (value) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0);

/**
 * Finds the skill entry a support belongs to: `{ index }`, or `{ reason }` if this file has no such entry.
 * PoB2's exporter writes no group numbers and leaves disabled groups out, so a group number only means something
 * in a file that has them. Otherwise "the 2nd Spark" decides.
 */
function findTargetSkill(skills, { skillId, label, group, occurrence }) {
  const same = skills
    .map((skill, index) => ({ index, id: skillIdOf(skill), group: groupNumberOf(skill) }))
    .filter((entry) => !skillId || entry.id === skillId);
  if (!same.length) return { reason: `This file has no ${label} skill.` };
  const nth = skillId && occurrence ? same[occurrence - 1] : null;
  if (group && skills.some((skill) => groupNumberOf(skill) > 0)) {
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

function mergeAdditionsIntoBuildJson(existing, added = {}, mainSkillId = '') {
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

  let addedPassives = 0;
  let addedSupports = 0;
  let addedItems = 0;

  // 1. Merge passives (preserve BOTH string-form and object-form entries without duplicating!)
  const passiveIdx = new Map();
  out.passives.forEach((p, idx) => {
    const pid = typeof p === 'string' ? p : (p && p.id ? String(p.id) : '');
    if (pid) passiveIdx.set(pid, idx);
  });
  for (const p of Array.isArray(added.passives) ? added.passives : []) {
    if (!p || !p.id) continue;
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
    } else {
      const rec = { id: key, weapon_set: Number(p.weapon_set || 0) };
      if (note) rec.additional_text = note;
      passiveIdx.set(key, out.passives.length);
      out.passives.push(rec);
      addedPassives += 1;
    }
  }

  // 2. Add each support to the exact skill it was chosen for, or say why that is not possible
  const skippedSupportDetails = [];
  for (const s of Array.isArray(added.supports) ? added.supports : []) {
    if (!s || !s.id) continue;
    const sid = String(s.id);
    const skillId = String(s.target_skill_id || mainSkillId || '');
    const label = String(s.target_skill_name || skillId || 'main');
    const skip = (reason) => skippedSupportDetails.push({ name: String(s.name || sid), targetSkill: String(s.target_skill_name || ''), reason });
    const target = findTargetSkill(out.skills, {
      skillId,
      label,
      group: positiveInt(s.target_skill_group_index),
      occurrence: positiveInt(s.target_skill_occurrence),
    });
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
    if (targetSkill.support_skills.some((support) => normalizeSupportId(support) === sid)) {
      skip(`${label} already has it in this file.`);
      continue;
    }
    const note = s.additional_text ? stripPoE2MarkupBraces(s.additional_text) : '';
    targetSkill.support_skills.push(note ? { id: sid, additional_text: note } : sid);
    addedSupports += 1;
  }

  // 3. Merge selected gear upgrade notes into inventory_slots (preserve existing slot metadata!)
  for (const item of Array.isArray(added.items) ? added.items : []) {
    if (!item || !item.inventory_id) continue;
    const invId = String(item.inventory_id);
    const slotX = Number(item.slot_x || 0);
    const note = stripPoE2MarkupBraces(item.additional_text || '');
    if (!note) continue;
    const idx = out.inventory_slots.findIndex(
      (s) => s && typeof s === 'object' && String(s.inventory_id || '') === invId && Number(s.slot_x || 0) === slotX
    );
    if (idx >= 0) {
      const prev = out.inventory_slots[idx];
      const rawPrevNote = String(prev.additional_text || '');
      const prevNoteNorm = stripPoE2MarkupBraces(rawPrevNote);
      if (prevNoteNorm === note || prevNoteNorm.includes(note)) {
        // True no-op: do not mutate or strip braces from existing player note when recommendation is already present!
        continue;
      }
      const rawPrevTrimmed = rawPrevNote.trim();
      const combinedNote = !rawPrevTrimmed ? note : `${rawPrevTrimmed}\n---\n${note}`;
      out.inventory_slots[idx] = { ...prev, inventory_id: invId, slot_x: slotX, additional_text: combinedNote };
      addedItems += 1;
    } else {
      out.inventory_slots.push({ inventory_id: invId, slot_x: slotX, additional_text: note });
      addedItems += 1;
    }
  }

  return {
    merged: out,
    counts: { addedPassives, addedSupports, addedItems, skippedSupports: skippedSupportDetails.length },
    skippedSupportDetails,
  };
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
  customDir = '',
} = {}) {
  const dir = getBuildPlannerDir(customDir);
  const dirLabel = customDir ? path.basename(dir) : EXPORTS_DIR_LABEL;
  // Supports the PoB2 engine could not place plus those this file has no room for, in one list for the player.
  const report = ({ counts, skippedSupportDetails }) => {
    const all = [...(Array.isArray(skippedSupports) ? skippedSupports : []), ...skippedSupportDetails];
    return { dir, dirLabel, counts: { ...counts, skippedSupports: all.length }, skippedSupportDetails: all };
  };
  fs.mkdirSync(dir, { recursive: true });
  const uniqueTmp = (p) => `${p}.${process.pid}.${Date.now()}.tmp`;

  if (mode === 'merge') {
    const safeName = path.basename(String(targetFileName || '').trim());
    if (!safeName || !safeName.toLowerCase().endsWith('.build')) {
      return { ok: false, error: 'Select an existing .build file to update.' };
    }
    const targetPath = path.resolve(dir, safeName);
    if (path.dirname(targetPath) !== path.resolve(dir) || !fs.existsSync(targetPath)) {
      return { ok: false, error: `That .build file is no longer in ${dirLabel}.` };
    }
    try {
      const st = fs.lstatSync(targetPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        return { ok: false, error: 'Selected .build target must be a regular file.' };
      }
    } catch {
      return { ok: false, error: 'Selected .build file could not be verified.' };
    }
    let existing;
    try {
      existing = JSON.parse(fs.readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return { ok: false, error: 'Could not read that .build JSON file.' };
    }

    // Require a verified backup before modifying an existing user .build file
    const backupPath = `${targetPath}.bak`;
    try {
      fs.copyFileSync(targetPath, backupPath);
    } catch (err) {
      return { ok: false, error: `Could not back up existing .build file before merging: ${err.message}` };
    }

    const { merged, ...outcome } = mergeAdditionsIntoBuildJson(existing, addedEntries, mainSkillId);
    const tmp = uniqueTmp(targetPath);
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8');
    fs.renameSync(tmp, targetPath);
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

  const { merged, ...outcome } = mergeAdditionsIntoBuildJson(seed, addedEntries, mainSkillId);
  const tmp = uniqueTmp(targetPath);
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8');
  fs.renameSync(tmp, targetPath);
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
  mergeAdditionsIntoBuildJson,
  writeOrMergeBuildFile,
};
