'use strict';

const entries = [
  ['needs_state', 'What must be active for this to work?'],
  ['lasts_longer', 'What does this keep active for longer?'],
  ['comes_back_sooner', 'What can be used again sooner?'],
  ['reaches_further', 'What reaches more targets or covers more ground?'],
  ['adds_body', 'Does it add an ally, instance, or extra use?'],
  ['pays_bill', 'Does this pay for a skill or solve a resource shortage?'],
  ['feeds_another', 'What other choice does this enable?'],
  ['feeds_two_purposes', 'Does this help two parts of the build?'],
  ['multiplies_with_another', 'What is the limiting part of the combination?'],
  ['depends_on_exact_words', 'Does the exact wording include this use?'],
  ['depends_on_location', 'Is the value from the location rather than the choice itself?'],
  ['prevents_failure', 'What failure does this prevent?'],
  ['keeps_you_alive', 'What dangerous hit or recovery problem does it cover?'],
  ['weakens_enemy', 'What does this take away from the enemy?'],
  ['changes_rule', 'Does this change how a rule works?'],
  ['hidden_cost', 'What do you lose or spend to get this benefit?'],
  ['suits_player', 'Why does the player keep this in this build?'],
];
const VALUE_QUESTIONS = Object.freeze(entries.map(([id, question]) => Object.freeze({ id, question })));
const byId = new Map(VALUE_QUESTIONS.map(row => [row.id, row]));
const knownDiagnostics = new Map(Object.entries({
  REWARD_WITHOUT_SOURCE: 'needs_state', SOURCE_WITHOUT_REWARD: 'feeds_another', HONEST_ZERO_STACK: 'feeds_two_purposes',
  HONEST_ZERO_UNREAD: 'depends_on_exact_words', PATCH_CHANGED_PASSIVE: 'depends_on_exact_words',
  SITUATIONAL_DEFENSE: 'keeps_you_alive', EHP_MAX_HIT_DIVERGENCE: 'keeps_you_alive',
  MULTIPLICATIVE_BOTTLENECK: 'multiplies_with_another', PLAYER_HABIT: 'suits_player',
}));
function mapDiagnostic(finding = {}) {
  const code = String(finding.code || 'NO_EFFECT_FOUND');
  const id = byId.has(finding.questionRow) ? finding.questionRow
    : knownDiagnostics.get(code) || (code.startsWith('WEAK_') && code.endsWith('_MAX_HIT') ? 'keeps_you_alive' : 'suits_player');
  return { ...finding, code, questionRow: id, question: byId.get(id).question };
}

module.exports = { VALUE_QUESTIONS, mapDiagnostic };
