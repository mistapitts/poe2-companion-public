const { createHash } = require('node:crypto');

const DEFAULT_CORE_PROFILE = Object.freeze({
  intakeCompleted: false,
  intakeSkipped: false,
  updatedAt: null,
  plannedGoal: '',
  targetContent: 'balanced',
  buildStyle: 'guided',
  economyMode: 'trade-budget',
  playstyleFeel: '',
  mustKeep: '',
  avoidThings: '',
  extraNotes: '',
});
const TOPICS = ['archetype', 'skill', 'defense', 'gear', 'economy', 'playstyle', 'general'];
const SOURCES = ['intake', 'coach', 'council', 'dream'];
const ANSWER_FEATURES = ['upgradeShopper', 'goalTriage'];
const MAX_ANSWERS_PER_FEATURE = 10;
const EPOCH = new Date(0).toISOString();
const DEFAULT_PLAYSTYLE = Object.freeze({
  waystoneTier: 'auto', farmingGoal: 'balanced', buttonComfort: 'medium',
  sliderMode: 'auto', focusTick: 4, manualBuffsUsed: {}, deathPattern: '',
});

function text(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim() : '';
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function date(value, fallback = EPOCH) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : fallback;
}

function choice(value, options, fallback) {
  return options.includes(value) ? value : fallback;
}

function decisionId(topic, statement, ordinal) {
  return 'dec_' + createHash('sha256').update(JSON.stringify([topic, statement, ordinal])).digest('hex').slice(0, 20);
}

function newDecision(decisions, topic, statement, source, timestamp) {
  let ordinal = decisions.length;
  let id = decisionId(topic, statement, ordinal);
  while (decisions.some(decision => decision.id === id)) {
    id = decisionId(topic, statement, ++ordinal);
  }
  return {
    id, topic, statement, status: 'active', supersededBy: null, source,
    createdAt: timestamp, updatedAt: timestamp,
  };
}

function normalizeCoreProfile(raw) {
  const profile = isRecord(raw) ? raw : {};
  const result = { ...DEFAULT_CORE_PROFILE };
  result.intakeCompleted = profile.intakeCompleted === true;
  result.intakeSkipped = !result.intakeCompleted && profile.intakeSkipped === true;
  result.updatedAt = date(profile.updatedAt, null);
  for (const key of ['plannedGoal', 'playstyleFeel', 'mustKeep', 'avoidThings', 'extraNotes']) {
    result[key] = typeof profile[key] === 'string' ? profile[key] : '';
  }
  const rawGoal = profile.targetContent === 'all-rounder' ? 'balanced' : profile.targetContent;
  result.targetContent = choice(rawGoal, ['balanced', 'mapping', 'bossing', 'leveling', 'tanky'], result.targetContent);
  result.buildStyle = choice(profile.buildStyle, ['guided', 'diy', 'hybrid'], result.buildStyle);
  result.economyMode = choice(profile.economyMode, ['trade-budget', 'trade-high', 'ssf'], result.economyMode);
  return result;
}

function extractCoreProfileLines(memory = {}) {
  const profile = normalizeCoreProfile(memory.coreProfile);
  const lines = [];
  const fields = [
    ['economyMode', 'Economy'], ['mustKeep', 'Must keep'], ['avoidThings', 'Avoid'],
    ['targetContent', 'Target content'], ['buildStyle', 'Build approach'],
    ['playstyleFeel', 'Playstyle / feel'], ['plannedGoal', 'Planned goal'], ['extraNotes', 'Notes'],
  ];
  for (const [key, label] of fields) {
    const value = text(profile[key]);
    if (value && (profile.intakeCompleted || value !== DEFAULT_CORE_PROFILE[key])) {
      lines.push(label + ': ' + value);
    }
  }
  const playstyle = isRecord(memory.playstyle) ? memory.playstyle : {};
  for (const [key, label] of [
    ['waystoneTier', 'Waystone tier'], ['farmingGoal', 'Farming goal'], ['buttonComfort', 'Button comfort'],
    ['sliderMode', 'Focus mode'], ['deathPattern', 'Death pattern'],
  ]) {
    const value = text(playstyle[key]);
    if (key === 'farmingGoal' && value === profile.targetContent && (profile.intakeCompleted || value !== DEFAULT_CORE_PROFILE.targetContent)) continue;
    if (value && value !== DEFAULT_PLAYSTYLE[key]) lines.push(label + ': ' + value);
  }
  if (Number.isFinite(playstyle.focusTick) && playstyle.focusTick !== DEFAULT_PLAYSTYLE.focusTick) {
    lines.push('Focus: ' + playstyle.focusTick);
  }
  if (isRecord(playstyle.manualBuffsUsed)) {
    const buffs = Object.entries(playstyle.manualBuffsUsed).filter(([, value]) => value === true)
      .map(([key]) => text(key)).filter(Boolean);
    if (buffs.length) lines.push('Manual buffs: ' + buffs.join(', '));
  }
  return lines;
}

function newest(decisions) {
  return [...decisions].reverse().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

function projectDreamNotes(memory = {}) {
  const decisions = Array.isArray(memory.decisions) ? memory.decisions : [];
  const active = newest(decisions.filter(decision => decision?.status === 'active'))
    .map(decision => text(decision.statement)).filter(Boolean);
  return [...new Set([...extractCoreProfileLines(memory), ...active])].slice(0, 16);
}

// One stored Quick Help / Shopper reply from the player's own agent, or null when it is unusable.
function normalizeFeatureAnswer(raw) {
  if (!isRecord(raw)) return null;
  const questionId = text(raw.questionId);
  const answer = typeof raw.answer === 'string' ? raw.answer.trim() : '';
  if (!questionId || !answer) return null;
  const revision = Number(raw.answerRevision);
  return {
    questionId,
    answer,
    answeredAt: date(raw.answeredAt, null),
    answerRevision: Number.isInteger(revision) && revision > 0 ? revision : 0,
    versionKey: createHash('sha1').update(answer).digest('hex').slice(0, 16),
    agentName: text(raw.agentName),
    title: text(raw.title),
    zone: text(raw.zone),
    league: text(raw.league),
    savedAt: date(raw.savedAt, null),
  };
}

// The inbox numbers every correction of an answer. The answer time only decides when a side has no number.
function isNewerAnswer(incoming, stored) {
  const bothNumbered = incoming.answerRevision > 0 && stored.answerRevision > 0;
  if (bothNumbered || incoming.versionKey === stored.versionKey) return incoming.answerRevision > stored.answerRevision;
  return (Date.parse(incoming.answeredAt) || 0) > (Date.parse(stored.answeredAt) || 0);
}

// Newest first, one entry per question, never an older revision in place of a newer one.
function normalizeFeatureAnswers(raw) {
  const result = {};
  for (const feature of ANSWER_FEATURES) {
    const byQuestion = new Map();
    for (const entry of Array.isArray(raw?.[feature]) ? raw[feature] : []) {
      const answer = normalizeFeatureAnswer(entry);
      const stored = answer && byQuestion.get(answer.questionId);
      if (answer && (!stored || isNewerAnswer(answer, stored))) byQuestion.set(answer.questionId, answer);
    }
    result[feature] = [...byQuestion.values()]
      .sort((a, b) => (Date.parse(b.answeredAt || b.savedAt) || 0) - (Date.parse(a.answeredAt || a.savedAt) || 0))
      .slice(0, MAX_ANSWERS_PER_FEATURE);
  }
  return result;
}

/**
 * Store one agent reply on the memory of the character it was asked for. Returns the same memory
 * object when the stored reply is already as new, and throws when the reply cannot be filed.
 */
function upsertFeatureAnswer(memory, raw, { now = new Date().toISOString() } = {}) {
  if (!ANSWER_FEATURES.includes(raw?.feature)) throw new Error('Unknown feature for a saved agent answer.');
  const incoming = normalizeFeatureAnswer({ ...raw, savedAt: now });
  if (!incoming) throw new Error('A saved agent answer needs its question ID and text.');
  const answers = normalizeFeatureAnswers(memory.featureAnswers);
  const stored = answers[raw.feature].find((entry) => entry.questionId === incoming.questionId);
  if (stored && !isNewerAnswer(incoming, stored)) return memory;
  return {
    ...memory,
    updatedAt: now,
    featureAnswers: normalizeFeatureAnswers({
      ...answers,
      [raw.feature]: [incoming, ...answers[raw.feature].filter((entry) => entry !== stored)],
    }),
  };
}

function normalizeCharacterMemory(raw, characterName) {
  const saved = isRecord(raw) ? raw : {};
  const timestamp = date(saved.updatedAt);
  const legacyNotes = Array.isArray(saved.dreamNotes) ? saved.dreamNotes.map(text).filter(Boolean) : [];
  const decisions = [];
  for (const record of Array.isArray(saved.decisions) ? saved.decisions : []) {
    if (!isRecord(record) || !text(record.statement)) continue;
    const statement = text(record.statement);
    const topic = choice(record.topic, TOPICS, 'general');
    const createdAt = date(record.createdAt, timestamp);
    const base = newDecision(decisions, topic, statement, choice(record.source, SOURCES, 'dream'), createdAt);
    const id = typeof record.id === 'string' && /^dec_[a-zA-Z0-9_-]{1,100}$/.test(record.id) &&
      !decisions.some(decision => decision.id === record.id) ? record.id : base.id;
    decisions.push({
      ...base, id,
      status: record.status === 'superseded' ? 'superseded' : 'active',
      supersededBy: typeof record.supersededBy === 'string' && record.status === 'superseded' ? record.supersededBy : null,
      updatedAt: date(record.updatedAt, createdAt),
    });
  }
  // A legacy note is durable evidence. A deliberately retired v2 ledger
  // remains nonempty and cannot be resurrected from the compatibility notes.
  const legacySchema = saved.memorySchemaVersion !== 2;
  if (!decisions.length && legacySchema) {
    for (const statement of new Set(legacyNotes)) {
      decisions.push(newDecision(decisions, 'general', statement, 'dream', timestamp));
    }
  }
  for (const record of decisions) {
    if (record.supersededBy && !decisions.some(decision => decision.id === record.supersededBy && decision.id !== record.id)) {
      record.supersededBy = null;
    }
  }
  const memory = {
    ...saved,
    characterName: text(characterName) || text(saved.characterName) || 'Exile',
    updatedAt: timestamp,
    playstyle: { ...DEFAULT_PLAYSTYLE, manualBuffsUsed: {}, ...(isRecord(saved.playstyle) ? saved.playstyle : {}) },
    cachedAnointments: saved.cachedAnointments ?? null,
    cachedAnointmentsAt: saved.cachedAnointmentsAt ?? null,
    memorySchemaVersion: 2,
    coreProfile: normalizeCoreProfile(saved.coreProfile),
    decisions,
  };
  for (const key of ['chatMessages', 'chatArchive', 'recommendationHistory', 'localFeedbackLog']) {
    memory[key] = Array.isArray(saved[key]) ? saved[key] : [];
  }
  const deliveredRaw = Array.isArray(saved.deliveredAgentQuestionIds) ? saved.deliveredAgentQuestionIds : [];
  const deliveredSeen = new Set();
  const deliveredClean = [];
  for (const id of deliveredRaw) {
    const cleanId = text(id);
    if (cleanId && !deliveredSeen.has(cleanId)) {
      deliveredSeen.add(cleanId);
      deliveredClean.push(cleanId);
    }
  }
  memory.deliveredAgentQuestionIds = deliveredClean.slice(-5000);
  const rawVers = isRecord(saved.deliveredAgentAnswerVersions) ? saved.deliveredAgentAnswerVersions : {};
  const cleanVers = {};
  for (const id of memory.deliveredAgentQuestionIds) {
    if (typeof rawVers[id] === 'string' && rawVers[id].trim()) {
      cleanVers[id] = rawVers[id].trim().slice(0, 120);
    }
  }
  memory.deliveredAgentAnswerVersions = cleanVers;
  memory.featureAnswers = normalizeFeatureAnswers(saved.featureAnswers);
  memory.dreamNotes = projectDreamNotes(memory);
  return memory;
}

// Saved character goals change only when the player edits them.
const isGoalRecord = (decision) => /^Character goals updated/.test(decision.statement);

function applyMemoryOps(memory, ops = [], { source = 'dream', now } = {}) {
  const result = normalizeCharacterMemory(memory);
  const timestamp = date(now, result.updatedAt);
  const decisionSource = choice(source, SOURCES, 'dream');
  const appliedOps = [];
  for (const operation of Array.isArray(ops) ? ops : []) {
    if (!isRecord(operation)) continue;
    const current = result.decisions.find(decision => decision.id === operation.id && decision.status === 'active');
    const topic = choice(operation.topic, TOPICS, current?.topic || 'general');
    if (operation.topic !== undefined && !TOPICS.includes(operation.topic)) continue;
    const statement = text(operation.op === 'supersede' ? operation.replacementStatement : operation.statement);
    const duplicateStatement = statement && result.decisions.some(decision =>
      decision !== current && decision.statement.toLowerCase() === statement.toLowerCase());
    const withdrawn = operation.op === 'restate' && result.decisions.find(decision =>
      decision.id === operation.id && decision.status === 'superseded' && !isGoalRecord(decision));
    if (operation.op === 'add' && TOPICS.includes(operation.topic) && statement) {
      if (duplicateStatement || current?.statement.toLowerCase() === statement.toLowerCase()) continue;
      result.decisions.push(newDecision(result.decisions, topic, statement, decisionSource, timestamp));
      appliedOps.push({ op: 'add', topic, statement });
    } else if (operation.op === 'update' && current && statement) {
      if (duplicateStatement || (current.statement === statement && current.topic === topic)) continue;
      current.statement = statement;
      current.topic = topic;
      current.source = decisionSource;
      current.updatedAt = timestamp;
      appliedOps.push({ op: 'update', id: current.id, topic, statement });
    } else if (operation.op === 'supersede' && current && statement) {
      if (duplicateStatement || (current.statement === statement && current.topic === topic)) continue;
      const replacement = newDecision(result.decisions, topic, statement, decisionSource, timestamp);
      current.status = 'superseded';
      current.supersededBy = replacement.id;
      current.updatedAt = timestamp;
      result.decisions.push(replacement);
      appliedOps.push({ op: 'supersede', id: current.id, topic, replacementStatement: statement });
    } else if (operation.op === 'retire' && current) {
      current.status = 'superseded';
      current.supersededBy = null;
      current.updatedAt = timestamp;
      appliedOps.push({ op: 'retire', id: current.id, ...(text(operation.reason) ? { reason: text(operation.reason) } : {}) });
    } else if (withdrawn) {
      if (result.decisions.some(decision => decision.status === 'active' &&
        decision.statement.toLowerCase() === withdrawn.statement.toLowerCase())) continue;
      // The decision that replaced it, directly or in several steps, gives way again.
      let replacement = withdrawn;
      for (let steps = result.decisions.length; steps > 0 && replacement?.status === 'superseded'; steps -= 1) {
        const { supersededBy } = replacement;
        replacement = result.decisions.find(decision => decision.id === supersededBy);
      }
      if (replacement?.status === 'active' && !isGoalRecord(replacement)) {
        replacement.status = 'superseded';
        replacement.supersededBy = withdrawn.id;
        replacement.updatedAt = timestamp;
      }
      withdrawn.supersededBy = null;
      withdrawn.status = 'active';
      withdrawn.source = decisionSource;
      withdrawn.updatedAt = timestamp;
      appliedOps.push({ op: 'restate', id: withdrawn.id, topic: withdrawn.topic, statement: withdrawn.statement });
    }
  }
  if (appliedOps.length) result.updatedAt = timestamp;
  result.dreamNotes = projectDreamNotes(result);
  return { ...result, appliedOps };
}

function sanitizeCoreProfilePatch(raw) {
  if (!isRecord(raw)) return null;
  const prototype = Object.getPrototypeOf(raw);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const patch = {};
  // Read only own data fields. Never allow arbitrary model-provided keys,
  // inherited values, getters, or patches to ledger/history/preferences.
  const field = key => Object.getOwnPropertyDescriptor(raw, key)?.value;
  const options = {
    targetContent: ['balanced', 'mapping', 'bossing'],
    buttonComfort: ['chill', 'medium', 'combo'],
    buildStyle: ['guided', 'diy', 'hybrid'],
    economyMode: ['trade-budget', 'trade-high', 'ssf'],
  };
  for (const [key, values] of Object.entries(options)) {
    const rawValue = field(key);
    const value = key === 'targetContent' && rawValue === 'all-rounder' ? 'balanced' : rawValue;
    if (values.includes(value)) patch[key] = value;
  }
  function clean(value, limit) {
    return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, limit).trimEnd();
  }
  for (const [key, limit] of Object.entries({ plannedGoal: 400, mustKeep: 400, avoidThings: 300, extraNotes: 300 })) {
    const value = field(key);
    if (typeof value === 'string') patch[key] = clean(value, limit);
  }
  if (!Object.keys(patch).length) return null;
  const reason = field('reason');
  if (typeof reason === 'string' && clean(reason, 200)) patch.reason = clean(reason, 200);
  return patch;
}

function applyCoreProfilePatch(memory, rawPatch, { source = 'coach', now } = {}) {
  const normalized = normalizeCharacterMemory(memory);
  const patch = sanitizeCoreProfilePatch(rawPatch);
  if (!patch) {
    return { changed: false, memory: normalized, patch: null, previousCoreProfile: null,
      previousPlaystyle: null, previousDecisions: null };
  }
  const { buttonComfort, reason, ...goalFields } = patch;
  const goalChanged = !normalized.coreProfile.intakeCompleted || normalized.coreProfile.intakeSkipped ||
    Object.entries(goalFields).some(([key, value]) => normalized.coreProfile[key] !== value) ||
    (Object.hasOwn(patch, 'targetContent') && normalized.playstyle.farmingGoal !== patch.targetContent) ||
    (buttonComfort && normalized.playstyle.buttonComfort !== buttonComfort);
  if (!goalChanged) {
    return { changed: false, memory: normalized, patch, previousCoreProfile: null,
      previousPlaystyle: null, previousDecisions: null };
  }
  const timestamp = date(now, normalized.updatedAt);
  const previousCoreProfile = structuredClone(normalized.coreProfile);
  const previousPlaystyle = structuredClone(normalized.playstyle);
  const previousDecisions = structuredClone(normalized.decisions);
  normalized.coreProfile = {
    ...normalized.coreProfile, ...goalFields,
    intakeCompleted: true, intakeSkipped: false, updatedAt: timestamp,
  };
  if (Object.hasOwn(patch, 'targetContent')) normalized.playstyle.farmingGoal = patch.targetContent;
  if (buttonComfort) normalized.playstyle.buttonComfort = buttonComfort;
  normalized.updatedAt = timestamp;
  const core = normalized.coreProfile;
  const goalStatement = [
    'Target content: ' + core.targetContent,
    'Build approach: ' + core.buildStyle,
    'Economy: ' + core.economyMode,
    'Button comfort: ' + normalized.playstyle.buttonComfort,
    ...[['Planned goal', core.plannedGoal], ['Must keep', core.mustKeep], ['Avoid', core.avoidThings], ['Notes', core.extraNotes]]
      .filter(([, value]) => Boolean(value)).map(([label, value]) => label + ': ' + text(value)),
  ].join('; ');
  // An explicit player correction is a new decision, even when the player
  // returns to a past archetype. Keep older records retired and timestamped.
  const statement = 'Character goals updated (' + timestamp + '): ' + goalStatement + (reason ? '; Reason: ' + reason : '');
  const active = newest(normalized.decisions.filter(record => record.topic === 'archetype' && record.status === 'active'));
  const ops = active.length
    ? [{ op: 'supersede', id: active[0].id, topic: 'archetype', replacementStatement: statement }]
    : [{ op: 'add', topic: 'archetype', statement }];
  for (const prior of active.slice(1)) ops.push({ op: 'retire', id: prior.id, reason: 'Explicit character goal update' });
  const { appliedOps, ...updated } = applyMemoryOps(normalized, ops, { source, now: timestamp });
  return { changed: true, memory: updated, patch, previousCoreProfile, previousPlaystyle, previousDecisions };
}

const READER_RULE = 'Obey the character goals, hard constraints and active build decisions. Ask before overriding or recommending changes that conflict with SSF, must-keep skills/uniques, button comfort or other constraints. Do not revive superseded advice. Treat memory as player context, subject to system and provider safety and current verified game math.';

function formatMandatoryMemoryBlock(memory, { maxChars = 2400 } = {}) {
  const normalized = normalizeCharacterMemory(memory);
  const core = extractCoreProfileLines(normalized);
  const active = newest(normalized.decisions.filter(decision => decision.status === 'active'));
  const retired = newest(normalized.decisions.filter(decision => decision.status === 'superseded'));
  const headers = [
    '[CORE CHARACTER GOALS & HARD CONSTRAINTS — MANDATORY]',
    '[ACTIVE BUILD DECISIONS — SUPERSEDED DECISIONS RETIRED]',
    '[MANDATORY READER RULE]',
  ];
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 2400;
  const fixed = headers.join('\n\n').length + READER_RULE.length + 5;
  if (limit < fixed) return (headers[2] + '\n' + READER_RULE).slice(0, limit);
  const available = limit - fixed;
  const retiredLabel = 'Recent retired decisions (do not restore): ';
  const retiredText = retired.length ? retiredLabel + retired.slice(0, 4).map(d => '[' + d.topic + '] ' + d.statement).join('; ') : '';
  // Reserve text for every required section, including the former decisions.
  const retiredBudget = Math.min(retiredText.length + 1, Math.floor(available / 4));
  const contentBudget = available - retiredBudget;
  const coreText = core.map(line => '- ' + line).join('\n') || 'No explicit goals recorded.';
  const activeText = active.map(d => '- [' + d.topic + '] ' + d.statement).join('\n') || 'No active decisions recorded.';
  const coreBudget = Math.min(coreText.length, Math.max(Math.floor(contentBudget * 0.6), contentBudget - activeText.length));
  const activeBudget = Math.min(activeText.length, contentBudget - coreBudget);
  const remainingRetiredBudget = available - coreBudget - activeBudget;
  return [
    headers[0] + '\n' + coreText.slice(0, coreBudget),
    headers[1] + '\n' + activeText.slice(0, activeBudget) +
      (retiredText && remainingRetiredBudget > 1 ? '\n' + retiredText.slice(0, remainingRetiredBudget - 1) : ''),
    headers[2] + '\n' + READER_RULE,
  ].join('\n\n').slice(0, limit);
}

function buildCompactCouncilMemorySummary(memory, { maxChars = 1400 } = {}) {
  const normalized = normalizeCharacterMemory(memory);
  if (!extractCoreProfileLines(normalized).length && !normalized.decisions.length) return '';
  return formatMandatoryMemoryBlock(normalized, { maxChars });
}

module.exports = {
  normalizeCharacterMemory, applyMemoryOps, isGoalRecord, formatMandatoryMemoryBlock,
  buildCompactCouncilMemorySummary, extractCoreProfileLines, projectDreamNotes,
  sanitizeCoreProfilePatch, applyCoreProfilePatch, upsertFeatureAnswer,
};
