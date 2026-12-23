const fs = require('fs');
const os = require('os');
const path = require('path');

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

  // 2. Merge selected support gems into EACH support's exact target active skill (supports 1–4 skill rotations & duplicate skill IDs!)
  let skippedSupports = 0;
  const newSupports = Array.isArray(added.supports) ? added.supports.filter((s) => s && s.id) : [];
  if (newSupports.length && out.skills.length) {
    for (const s of newSupports) {
      const desiredSkillId = String(s.target_skill_id || mainSkillId || '');
      const desiredGroupIdx = Number.isInteger(Number(s.target_skill_group_index)) && Number(s.target_skill_group_index) > 0
        ? Number(s.target_skill_group_index)
        : null;
      const desiredOccurrence = Number.isInteger(Number(s.target_skill_occurrence)) && Number(s.target_skill_occurrence) > 0
        ? Number(s.target_skill_occurrence)
        : null;
      const getSkillId = (sk) => (typeof sk === 'string' ? sk : String(sk?.id || ''));
      let byGroupIdx = -1;
      if (desiredGroupIdx !== null) {
        byGroupIdx = out.skills.findIndex((sk) =>
          sk && typeof sk === 'object' &&
          Number(sk.group_index || sk.socket_group_index || 0) === desiredGroupIdx &&
          (!desiredSkillId || getSkillId(sk) === desiredSkillId)
        );
        // Positional 1-based fallback ONLY when no metadata group_index exists on entries and no explicit occurrence disagrees
        if (byGroupIdx < 0 && desiredOccurrence === null && desiredGroupIdx <= out.skills.length) {
          const hasAnyGroupMeta = out.skills.some((sk) => sk && typeof sk === 'object' && Number(sk.group_index || sk.socket_group_index || 0) > 0);
          const candidate = out.skills[desiredGroupIdx - 1];
          if (!hasAnyGroupMeta && (!desiredSkillId || getSkillId(candidate) === desiredSkillId)) {
            byGroupIdx = desiredGroupIdx - 1;
          }
        }
      }
      let byOccurrence = -1;
      if (desiredOccurrence !== null && desiredSkillId) {
        let occ = 0;
        for (let i = 0; i < out.skills.length; i += 1) {
          if (getSkillId(out.skills[i]) === desiredSkillId) {
            occ += 1;
            if (occ === desiredOccurrence) {
              byOccurrence = i;
              break;
            }
          }
        }
      }
      let targetIdx = -1;
      if (desiredGroupIdx !== null && desiredOccurrence !== null) {
        // Both explicit group index and explicit occurrence supplied: require exact agreement; reject contradictions!
        if (byGroupIdx >= 0 && byOccurrence >= 0 && byGroupIdx === byOccurrence) {
          targetIdx = byGroupIdx;
        }
      } else if (desiredGroupIdx !== null) {
        targetIdx = byGroupIdx;
      } else if (desiredOccurrence !== null) {
        targetIdx = byOccurrence;
      } else {
        targetIdx = desiredSkillId
          ? out.skills.findIndex((sk) => getSkillId(sk) === desiredSkillId)
          : 0;
      }
      if (targetIdx < 0) {
        skippedSupports += 1;
        continue;
      }
      if (typeof out.skills[targetIdx] === 'string') {
        out.skills[targetIdx] = { id: out.skills[targetIdx], support_skills: [] };
      }
      const targetSkill = out.skills[targetIdx];
      if (!targetSkill || typeof targetSkill !== 'object') {
        skippedSupports += 1;
        continue;
      }
      if (!Array.isArray(targetSkill.support_skills)) targetSkill.support_skills = [];
      const existingSupIds = new Set(targetSkill.support_skills.map(normalizeSupportId));
      const sid = String(s.id);
      if (existingSupIds.has(sid)) continue;
      const note = s.additional_text ? stripPoE2MarkupBraces(s.additional_text) : '';
      targetSkill.support_skills.push(note ? { id: sid, additional_text: note } : sid);
      addedSupports += 1;
    }
  } else if (newSupports.length) {
    skippedSupports = newSupports.length;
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

  return { merged: out, counts: { addedPassives, addedSupports, addedItems, skippedSupports } };
}

function writeOrMergeBuildFile({
  mode = 'new',
  targetFileName = '',
  buildName = 'PoE2 Companion Build',
  treeVersion = '1.0',
  fullBuildObj = null,
  addedEntries = {},
  mainSkillId = '',
  customDir = '',
} = {}) {
  const dir = getBuildPlannerDir(customDir);
  fs.mkdirSync(dir, { recursive: true });
  const uniqueTmp = (p) => `${p}.${process.pid}.${Date.now()}.tmp`;

  if (mode === 'merge') {
    const safeName = path.basename(String(targetFileName || '').trim());
    if (!safeName || !safeName.toLowerCase().endsWith('.build')) {
      return { ok: false, error: 'Select an existing .build file to update.' };
    }
    const targetPath = path.resolve(dir, safeName);
    if (path.dirname(targetPath) !== path.resolve(dir) || !fs.existsSync(targetPath)) {
      return { ok: false, error: 'Selected .build file was not found in your BuildPlanner folder.' };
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

    const { merged, counts } = mergeAdditionsIntoBuildJson(existing, addedEntries, mainSkillId);
    const tmp = uniqueTmp(targetPath);
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8');
    fs.renameSync(tmp, targetPath);
    return {
      ok: true,
      mode: 'merge',
      filePath: targetPath,
      fileName: safeName,
      backupPath,
      counts,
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

  const { merged, counts } = mergeAdditionsIntoBuildJson(seed, addedEntries, mainSkillId);
  const tmp = uniqueTmp(targetPath);
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8');
  fs.renameSync(tmp, targetPath);
  return {
    ok: true,
    mode: 'new',
    filePath: targetPath,
    fileName,
    counts,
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
