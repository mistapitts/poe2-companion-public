'use strict';
const { normalizeHabitNotes: normalizeLegacyHabitRows } = require('./coach-core/habit-memory-bridge');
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
  const rawGoal = profile.targetContent === 'all-rounder' ? 'balanced' : profile.targetContent === 'campaign' ? 'leveling' : profile.targetContent;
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

function normalizeCharacterMemory(raw, characterName, { includeLocalMechanicNotes=false }={}) {
  const { mechanicNotes, ...saved } = isRecord(raw) ? raw : {};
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
    habitNotes: normalizeHabitNotes(saved.habitNotes),
    ...(includeLocalMechanicNotes===true?{mechanicNotes:normalizeLocalMechanicNotes(mechanicNotes)}:{}),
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

/** `isGoalEdit` is for the player's own change of the goals. Without it, saved goals cannot be changed, retired or invented. */
function applyMemoryOps(memory, ops = [], { source = 'dream', now, isGoalEdit = false } = {}) {
  const result = normalizeCharacterMemory(memory);
  const timestamp = date(now, result.updatedAt);
  const decisionSource = choice(source, SOURCES, 'dream');
  const appliedOps = [];
  for (const operation of Array.isArray(ops) ? ops : []) {
    if (!isRecord(operation)) continue;
    const current = result.decisions.find(decision => decision.id === operation.id && decision.status === 'active');
    if (!isGoalEdit && current && isGoalRecord(current)) continue;
    const topic = choice(operation.topic, TOPICS, current?.topic || 'general');
    if (operation.topic !== undefined && !TOPICS.includes(operation.topic)) continue;
    const statement = text(operation.op === 'supersede' ? operation.replacementStatement : operation.statement);
    if (!isGoalEdit && isGoalRecord({ statement })) continue;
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

const CONTENT_WORDS_RE = /\b(?:map|boss|level|clear|farm|tank|balanced|all[- ]?round)/i;
const OTHER_BUILD_RE = /\b(?:play|switch|swap|reroll|re-roll|respec|become|pivot|convert|instead)\w*|\bmain(?:ing)?\b|\bgo(?:ing)? (?!for\b|deep|to\b)/i;
// "Play tier 15 maps with a better main hand weapon" says what to do, not which build to do it with.
const NO_BUILD_WORDS = new Set(`a an the my me it this that these some any all every each and or but of on in at to for from with without by as is be so
  up out off into until till then than after before while when once now again still also just only not no never do get got keep stay go going want
  need can could will would am buy buying sell save saving enough same old
  play playing switch switching swap swapping reroll respec become pivot convert main instead
  more most less much many few faster fast slower safely safe better best good higher high highest lower easy easier hard harder fun new next last first few
  map maps mapping waystone waystones tier tiers level levels lvl act acts campaign endgame league leagues content game day days weekend evening friend friends group party solo
  hc hardcore softcore ssf trade boss bosses bossing pinnacle uber arbiter breach breaches delirium expedition ritual rituals abyss abysses citadel citadels tower towers
  farm farming clear clearing kill killing run running level leveling reach finish complete die dying death deaths
  gear item items weapon weapons offhand hand ring rings amulet belt boots gloves helmet armour armor jewel jewels flask flasks charm charms unique uniques upgrade upgrades
  currency divine divines div exalted ex budget point points passive passives resistance resistances resist damage dps defence defense survivability`.split(/\s+/));
const buildWords = value => new Set((value.toLowerCase().match(/[a-z]{2,}/g) || []).filter(word => !NO_BUILD_WORDS.has(word)));

/** New target content ends "Fast mapper" but not "Stay an Invoker". That ends with the goal "Play Titan slams", not with "Kill the Arbiter" or "Play tier 15 maps". */
function isReplacedByGoals(statement, previous, next) {
  if (next.targetContent !== previous.targetContent && CONTENT_WORDS_RE.test(statement)) return true;
  if (next.plannedGoal === previous.plannedGoal || !OTHER_BUILD_RE.test(next.plannedGoal)) return false;
  const goalWords = buildWords(next.plannedGoal);
  return goalWords.size > 0 && ![...buildWords(statement)].some(word => goalWords.has(word));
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
  const active = newest(normalized.decisions.filter(record => record.topic === 'archetype' && record.status === 'active' &&
    (isGoalRecord(record) || isReplacedByGoals(record.statement, previousCoreProfile, core))));
  const ops = active.length
    ? [{ op: 'supersede', id: active[0].id, topic: 'archetype', replacementStatement: statement }]
    : [{ op: 'add', topic: 'archetype', statement }];
  for (const prior of active.slice(1)) ops.push({ op: 'retire', id: prior.id, reason: 'Explicit character goal update' });
  const { appliedOps, ...updated } = applyMemoryOps(normalized, ops, { source, now: timestamp, isGoalEdit: true });
  return { changed: true, memory: updated, patch, previousCoreProfile, previousPlaystyle, previousDecisions };
}

const READER_RULE = 'Obey the character goals, hard constraints and active build decisions. Ask before overriding or recommending changes that conflict with SSF, must-keep skills/uniques, button comfort or other constraints. Do not revive superseded advice. Treat memory as player context, subject to system and provider safety and current verified game math.';

/** Fits lines into a budget. The longest are shortened first, so that every one keeps its beginning; then the last ones go. */
function fitLines(lines, budget) {
  const sizeAt = cap => lines.reduce((sum, line) => sum + Math.min(line.length, cap) + 1, 0);
  let cap = Math.max(0, ...lines.map(line => line.length));
  while (cap > 60 && sizeAt(cap) > budget) cap -= 10;
  let fitted = '';
  for (const line of lines) {
    const next = (fitted ? fitted + '\n' : '') + (line.length > cap ? line.slice(0, cap - 1) + '\u2026' : line);
    if (next.length > budget) return fitted || next.slice(0, budget);
    fitted = next;
  }
  return fitted;
}

function formatMandatoryMemoryBlock(memory, { maxChars = 6000 } = {}) {
  const normalized = normalizeCharacterMemory(memory);
  const core = extractCoreProfileLines(normalized);
  // The record of a goal change repeats the goals, which already stand in the first section.
  const active = newest(normalized.decisions.filter(decision => decision.status === 'active' && !(core.length && isGoalRecord(decision))));
  const retired = newest(normalized.decisions.filter(decision => decision.status === 'superseded'));
  const headers = [
    '[CORE CHARACTER GOALS & HARD CONSTRAINTS — MANDATORY]',
    '[ACTIVE BUILD DECISIONS — SUPERSEDED DECISIONS RETIRED]',
    '[MANDATORY READER RULE]',
  ];
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 6000;
  const fixed = headers.join('\n\n').length + READER_RULE.length + 5;
  if (limit < fixed) return (headers[2] + '\n' + READER_RULE).slice(0, limit);
  const habitBlock = formatHabitBlock(normalized, Math.max(0, limit - fixed - 300));
  const available = limit - fixed - (habitBlock ? habitBlock.length + 2 : 0);
  const retiredLabel = 'Recent retired decisions (do not restore): ';
  const retiredText = retired.length ? retiredLabel + retired.slice(0, 4).map(d => '[' + d.topic + '] ' + d.statement).join('; ') : '';
  const coreLines = core.length ? core.map(line => '- ' + line) : ['No explicit goals recorded.'];
  const activeLines = active.length ? active.map(d => '- [' + d.topic + '] ' + d.statement) : ['No active decisions recorded.'];
  const activeSize = activeLines.join('\n').length;
  const coreText = fitLines(coreLines, Math.max(Math.floor(available * 0.6), available - activeSize));
  const activeText = fitLines(activeLines, available - coreText.length);
  // What the player gave up is worth less than what still holds, so it gets the space that is left.
  const retiredSpace = available - coreText.length - activeText.length - 1;
  return [
    headers[0] + '\n' + coreText,
    headers[1] + '\n' + activeText + (retiredText && retiredSpace > retiredLabel.length ? '\n' + retiredText.slice(0, retiredSpace) : ''),
    ...(habitBlock ? [habitBlock] : []),
    headers[2] + '\n' + READER_RULE,
  ].join('\n\n').slice(0, limit);
}

function buildCompactCouncilMemorySummary(memory, { maxChars = 1400 } = {}) {
  const normalized = normalizeCharacterMemory(memory);
  if (!extractCoreProfileLines(normalized).length && !normalized.decisions.length && !normalized.habitNotes.some(row => row.status === 'active')) return '';
  return formatMandatoryMemoryBlock(normalized, { maxChars });
}


const HABIT_LIMIT = 100;
const MECHANIC_LIMIT = 40;
const HABIT_TAGS = ['skill','notable','condition'];
const noteKey = value => text(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const noteAge = row => (row.updatedAt || row.createdAt || '');
const newerNote = (row, older) => !older || noteAge(row) >= noteAge(older);

function normalizeHabitTags(raw) {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(HABIT_TAGS.flatMap(key => {
    const values = Array.isArray(raw[key]) ? raw[key] : [raw[key]];
    const seen = new Set();
    const tags = values.slice(0,12).map(value => text(value).slice(0,90)).filter(value => {
      const id = noteKey(value);
      if (!id || seen.has(id) || /[\r\n<>]|:\/\/|[\\/]/.test(value)) return false;
      seen.add(id);
      return true;
    }).slice(0,8);
    return tags.length ? [[key,tags]] : [];
  }));
}

function mergeCoachHabitRows(...sources) {
  const notes = new Map(), ids = new Map();
  for (const source of sources) for (const raw of (Array.isArray(source) ? source : []).slice(0,HABIT_LIMIT)) {
    const [row] = normalizeLegacyHabitRows([raw]);
    if (!row) continue;
    const entity = row.entityKind+':'+noteKey(row.entityName);
    const oldEntity = ids.get(row.id);
    const prior = notes.get(oldEntity || entity);
    const sameEntity = notes.get(entity);
    if (!newerNote(row,prior) || !newerNote(row,sameEntity)) continue;
    if (oldEntity && oldEntity!==entity) notes.delete(oldEntity);
    const tags=normalizeHabitTags(raw.tags);
    const next = {...row,...(Object.keys(tags).length?{tags}:{})};
    if (sameEntity?.id && sameEntity.id!==row.id) ids.delete(sameEntity.id);
    ids.set(row.id,entity);
    notes.set(entity,next);
  }
  const rows=[...notes.values()];
  return rows.length>HABIT_LIMIT ? rows.sort((a,b)=>noteAge(b).localeCompare(noteAge(a))).slice(0,HABIT_LIMIT) : rows;
}

const normalizeHabitNotes = raw => mergeCoachHabitRows(raw);
const mergeHabitNotes = (older,newer) => mergeCoachHabitRows(older,newer);

function formatHabitBlock(memory, limit=1200) {
  const rows=normalizeHabitNotes(memory?.habitNotes).map((row,index)=>({row,index}))
    .filter(({row})=>row.status==='active')
    .sort((a,b)=>noteAge(b.row).localeCompare(noteAge(a.row)) || b.index-a.index)
    .map(({row})=>row);
  const max=Math.max(0,Math.min(1200,limit));
  if (!rows.length||max<2) return '';
  const heading='[PLAYER HABITS & KEPT PICKS — THIS CHARACTER ONLY]';
  if (max<=heading.length) return '';
  const lines=[heading];
  let remaining=max-heading.length;
  const seen=new Set();
  for (const row of rows) {
    // Generated labels repeat the prose. Explicit kept picks carry a separate reason.
    const name=row.entityName.replace(/ #[0-9a-z]{8,16}$/,'').trim();
    const label=row.entityKind!=='playstyle' ? row.entityName+': ' :
      noteKey(row.rationale).startsWith(noteKey(name)) ? '' : name+' because ';
    const body=label+row.rationale;
    if (seen.has(body)) continue;
    seen.add(body);
    const tags=HABIT_TAGS.flatMap(kind=>(row.tags?.[kind] || []).slice(0,3));
    const line='- '+body+(tags.length?' (Related: '+tags.join(', ')+')':'');
    const budget=Math.min(260,remaining-1);
    // Prefer the full newest note over beginning a misleading, unusably short older one.
    if (budget<Math.min(line.length,label.length+12)) break;
    const fitted=line.length<=budget ? line : line.slice(0,budget-1).replace(/[\ud800-\udbff]$/,'')+'…';
    lines.push(fitted);
    remaining-=fitted.length+1;
  }
  return lines.join('\n');
}

/** Pure edit helper. The caller must prove the player confirmed for this character, then save locally. */
function applyCoachHabitCorrection(memory, action, { playerConfirmed=false, characterId, now }={}) {
  const owner=memory?.memoryId || memory?.characterName;
  if (playerConfirmed!==true || !owner || owner!==characterId || !['add','update','remove','retire'].includes(action?.op)) return memory;
  const current=normalizeHabitNotes(memory.habitNotes);
  const prior=action.id
    ? current.find(row=>row.id===action.id)
    : current.find(row=>row.entityKind===action.entityKind && noteKey(row.entityName)===noteKey(action.entityName));
  const ts=date(now,null) || new Date().toISOString();
  if (prior && noteAge(prior)>ts) return memory;
  if (action.op==='remove'||action.op==='retire') {
    if (!prior || prior.status==='retired') return memory;
    return {...memory,habitNotes:current.map(row=>row===prior?{...row,status:'retired',updatedAt:ts}:row)};
  }
  if ((action.op==='update'&&!prior) || (!prior&&current.length>=HABIT_LIMIT)) return memory;
  const candidate={
    entityKind:action.entityKind ?? prior?.entityKind,entityName:action.entityName ?? prior?.entityName,
    rationale:action.rationale ?? prior?.rationale,tags:action.tags ?? prior?.tags,
    id:prior?.id,scope:'character_only',status:'active',createdAt:prior?.createdAt || ts,updatedAt:ts,
  };
  const [validated]=normalizeHabitNotes([candidate]);
  if (!validated) return memory;
  return {...memory,habitNotes:mergeHabitNotes(current,[validated])};
}

// These observations belong to a PC-local store. They are deliberately excluded
// from ordinary memory normalization and all connected/prompt summaries.
function normalizeLocalMechanicNotes(input) {
  const byTopic=new Map();
  const ids=new Map();
  for (const raw of (Array.isArray(input)?input:[]).slice(0,MECHANIC_LIMIT)) {
    if (!isRecord(raw)||raw.verifiedScope!=='local_player_note') continue;
    const topic=text(raw.topic).slice(0,90), observation=text(raw.observation).slice(0,360);
    if (!topic || !observation) continue;
    const topicKey=noteKey(topic);
    const id=typeof raw.id==='string'&&/^mechanic_[0-9a-f]{16}$/.test(raw.id)?raw.id:
      'mechanic_'+createHash('sha256').update(topicKey).digest('hex').slice(0,16);
    const createdAt=date(raw.createdAt,null);
    const entry={id,topic,observation,verifiedScope:'local_player_note',createdAt,updatedAt:date(raw.updatedAt,createdAt),
      status:raw.status==='retired'?'retired':'active'};
    const oldKey=ids.get(id);
    if (!newerNote(entry,byTopic.get(oldKey))||!newerNote(entry,byTopic.get(topicKey))) continue;
    if (oldKey&&oldKey!==topicKey) byTopic.delete(oldKey);
    const duplicate=byTopic.get(topicKey);
    if (duplicate?.id&&duplicate.id!==id) ids.delete(duplicate.id);
    byTopic.set(topicKey,entry);
    ids.set(id,topicKey);
  }
  return [...byTopic.values()];
}

function applyLocalMechanicCorrection(mechanicNotes, action, { playerConfirmed=false, localOnly=false, now }={}) {
  if (localOnly!==true || playerConfirmed!==true || !['add','update','remove','retire'].includes(action?.op)) return mechanicNotes;
  const rows=normalizeLocalMechanicNotes(mechanicNotes);
  const prior=action.id?rows.find(r=>r.id===action.id):rows.find(r=>noteKey(r.topic)===noteKey(action.topic));
  const ts=date(now,null) || new Date().toISOString();
  if (prior && noteAge(prior)>ts) return mechanicNotes;
  if (action.op==='remove'||action.op==='retire') return prior?rows.map(r=>r===prior?{...r,status:'retired',updatedAt:ts}:r):mechanicNotes;
  if ((action.op==='update'&&!prior) || (!prior&&rows.length>=MECHANIC_LIMIT)) return mechanicNotes;
  const [next]=normalizeLocalMechanicNotes([{id:prior?.id,topic:action.topic ?? prior?.topic,observation:action.observation ?? prior?.observation,
    verifiedScope:'local_player_note',status:'active',createdAt:prior?.createdAt || ts,updatedAt:ts}]);
  return next?normalizeLocalMechanicNotes([...rows.filter(r=>r!==prior),next]):mechanicNotes;
}

function formatLocalMechanicNotes(mechanicNotes, { localOnly=false, maxChars=900 }={}) {
  if (localOnly!==true) return '';
  const max=Number.isSafeInteger(maxChars)?Math.min(900,Math.max(0,maxChars)):900;
  const header='[PLAYER OBSERVATIONS — THIS PC ONLY; NOT GLOBAL GAME RULES]';
  const active=normalizeLocalMechanicNotes(mechanicNotes).filter(row=>row.status==='active');
  if (!active.length||max<header.length+4) return '';
  return [header,...active.map(row=>'- '+row.topic+': '+row.observation)].join('\n').slice(0,max);
}

function detectStaleCharacterGoal(coreProfile, build) {
  const level=build?.level ?? build?.character?.level;
  const goal=noteKey(coreProfile?.targetContent ?? coreProfile?.goal);
  if (!Number.isSafeInteger(level)||level<70||level>100||!['campaign','leveling'].includes(goal)) return null;
  return {code:'STALE_CHARACTER_GOAL',level,currentGoal:goal,
    message:'This level '+level+' character still has a leveling goal. What should the Coach plan for now?',
    options:[{value:'balanced',label:'Endgame in general'},{value:'mapping',label:'Maps'},{value:'bossing',label:'Bosses'}]};
}

const REPORT_MODES = new Set(['direct_simple','moderate_build','nuanced_council','solo','council']);
const REPORT_CHECKS = new Set(require('./coach-action-verifier').COACH_VERIFICATION_CODES);
const REPORT_TOOLS = new Set(['get_character_stats','get_equipped_gear','get_skills_and_spirit','get_allocated_passives',
  'get_saved_build_section','run_pob_query','run_pob_whatif','run_synergy_scan']);
const REPORT_CHANGE_KINDS = new Set(['gem_level','gear_swap','passive_add','passive_remove']);
const reportNum=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max?v:undefined;

// In the order they were found, unless they do not all fit: then the proven problems come first.
const reportWarnings=rows=>!Array.isArray(rows)?[]:rows.length<=16?rows:require('./coach-action-verifier').byImportance(rows);

/** Allowlist only small enums and bounded numbers. No names, supplied prose, IDs, paths, or raw records. */
function buildRedactedCoachBugBundle({ build, verification, lookups, changes, actualExecutionMode }={}) {
  // Use the trusted baseline resolved for verification, never raw Lab
  // metadata or projected post-change numbers. Missing values stay absent.
  const baseline=verification?.characterBaseline;
  const rawStats=baseline ?? build?.stats?.stats ?? build?.stats;
  const level=reportNum(baseline ? baseline.level : build?.level ?? build?.character?.level,1,100);
  const character=Object.fromEntries([['level',level],...['str','dex','int'].map(k=>[k,reportNum(rawStats?.[k],0,10000)])]
    .filter(([,value])=>value!==undefined));
  const checks=reportWarnings(verification?.warnings).slice(0,16).flatMap(w=>{
    if (!REPORT_CHECKS.has(w?.code)) return [];
    const warning={code:w.code};
    if (['str','dex','int'].includes(w.attribute)) warning.attribute=w.attribute;
    for (const [field,min,max] of [['targetLevel',1,40],['required',0,10000],['available',0,10000]]) {
      const v=reportNum(w[field],min,max);
      if (v!==undefined) warning[field]=v;
    }
    return [warning];
  });
  const lookupSummary=(Array.isArray(lookups)?lookups:[]).slice(0,12).flatMap(row=>REPORT_TOOLS.has(row?.tool)
    ?[{tool:row.tool,status:row.ok===true?'returned':row.ok===false?'unavailable':'unknown'}]:[]);
  const changeSummary=(Array.isArray(changes)?changes:[]).slice(0,24).flatMap(row=>{
    if (!REPORT_CHANGE_KINDS.has(row?.kind)) return [];
    const level=reportNum(row.targetLevel ?? row.level,1,40);
    return [{kind:row.kind,...(row.kind==='gem_level'&&level!==undefined?{level}:{})}];
  });
  return {schemaVersion:1,kind:'build_coach_bug_report',character,checks,lookups:lookupSummary,changes:changeSummary,
    ...(REPORT_MODES.has(actualExecutionMode)?{actualExecutionMode}:{})};
}

module.exports = {
  applyCoachHabitCorrection, normalizeLocalMechanicNotes, applyLocalMechanicCorrection,
  formatLocalMechanicNotes, buildRedactedCoachBugBundle, detectStaleCharacterGoal,
  normalizeCharacterMemory, mergeHabitNotes, applyMemoryOps, isGoalRecord, formatMandatoryMemoryBlock,
  buildCompactCouncilMemorySummary, extractCoreProfileLines, projectDreamNotes,
  sanitizeCoreProfilePatch, applyCoreProfilePatch, upsertFeatureAnswer,
};
