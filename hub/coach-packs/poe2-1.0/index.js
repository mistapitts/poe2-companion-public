'use strict';
const path = require('node:path');
const data = name => require(path.resolve(__dirname,'../../../kb/packs/poe2-1.0',name+'.json'));
const { validateGamePack } = require('../../coach-core/pack-contract');
const { createLocalIndex } = require('../../coach-core/local-index');
const states=data('state_map'), sources=data('sources_by_mechanic'), switches=data('pob2_switches'), patchDiffs=data('patch_diff_1_0');
const bossBenchmarks={ ...data('boss_benchmarks'), damageGroups:{ elemental:['fire','cold','lightning'] } };
const cards=data('cards_poe2_1_0'), rules=data('rules_1_0_1');
function cardStateSignals(id, label) {
  const phrase = String(id || '').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/_/g,' ').toLowerCase()
    .replace(/^(?:(?:condition|multiplier|override|use)\s+)+/,'').replace(/\s+stack count$/,'').trim();
  return [phrase, phrase.replace(/^(?:enemy|minions?)\s+/,''), label].filter(Boolean);
}
const key=s=>String(s||'').trim().toLowerCase().replace(/\u2019/g,"'");
const registry = new Map(switches.switches.map(row => [row.var,row]));
const badKey = /^(?:__proto__|constructor|prototype)$/i;
function permitsSwitch(name, value) {
  if (typeof name!=='string' || badKey.test(name)) return false;
  const rule=registry.get(name);
  if(!rule) return false;
  if(rule.type==='bool'||rule.type==='check')return typeof value==='boolean';
  if(rule.type==='list')return typeof value==='string'&&rule.allowedValues?.includes(value)===true;
  return ['number','integer','float'].includes(rule.type) && typeof value==='number' && Number.isFinite(value) &&
    (rule.type !== 'integer' && rule.pobType !== 'integer' || Number.isInteger(value)) &&
    Number.isFinite(rule.min)&&Number.isFinite(rule.max)&&value>=rule.min&&value<=rule.max;
}
function validateConfigOverrides(input) {
  if (!input || typeof input!=='object' || Array.isArray(input) ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(input))) throw new TypeError('Combat settings must be a plain object.');
  const out=Object.create(null), entries=Object.entries(input);
  if(entries.length>32)throw new RangeError('Too many combat settings.');
  for(const [name,value] of entries){
    if(!permitsSwitch(name,value))throw new TypeError('That combat setting or value is not supported.');
    out[name]=value;
  }
  for(const [name,value] of entries) {
    if (!(value === true || typeof value === 'number' && value !== 0)) continue;
    if ((registry.get(name).mutuallyExclusiveWith || []).some(other =>
      out[other] === true || typeof out[other] === 'number' && out[other] !== 0)) {
      throw new TypeError('Those combat settings cannot be active together.');
    }
  }
  return out;
}
const wordingRules={
  flaskScope(line) {
    if(/\b(?:a |any )?mana flasks?\b/i.test(line))return 'mana_flask';
    if(/\b(?:a |any )?life flasks?\b/i.test(line))return 'life_flask';
    return /\b(?:a |any )?flasks?\b/i.test(line)?'any_flask':null;
  },
  flaskEvidence(flask={},scope) {
    const constant=key(flask.name)==="lavianga's spirits";
    const reported=[flask.flaskType,flask.type].map(key).find(value=>['life','mana','utility'].includes(value));
    const label=key(flask.baseType)+' '+key(flask.name);
    const kind=constant?'mana':reported || (/\blife flask\b/.test(label)?'life':/\bmana flask\b/.test(label)?'mana':/\bflask\b/.test(label)?'utility':'');
    const relevant=scope==='any_flask'||['mana','life','utility'].includes(kind)&&scope===(kind+'_flask');
    return { relevant, appliesInCalculator:relevant&&flask.active===true&&(flask.used===true||constant),
      requiresLiveCheck:constant&&relevant, untickedActive:relevant&&flask.active===false,
      activeUnknown:relevant&&flask.active!==true&&flask.active!==false,
      selfUsed:relevant&&flask.used===true&&!constant };
  },
  matchingChecks(entities) {
    const words = value => ' ' + key(value).replace(/[^a-z0-9]+/g,' ').trim() + ' ';
    const known = Array.isArray(entities) ? entities.map(words) : [];
    return Object.entries(rules.checks).filter(([,rule]) =>
      [...(rule.itemNames || []), ...(rule.keywords || [])].some(label => known.some(value => value.includes(words(label)))))
      .map(([id,rule]) => ({ id,...rule }));
  },
  isSelfUsed(skill={}) { return skill.triggered!==true && skill.mirage!==true && skill.selfUsed!==false; },
  sourceEligible(source,build={}) {
    return !(build.metaSkill && (source.excludesMeta===true||/atziri.s impatience/i.test(source.name||'')));
  },
  selfBuffOnly(line) { return /\bbuffs on you expire (?:slower|faster)\b/i.test(line); },
};
const stackRules={
  buff_expiry_slower:{applies:(piece,context)=>!wordingRules.selfBuffOnly(piece.line||'')||context.scope==='self_buff'},
  skill_duration:{multiplicativeWith:'cooldown_recovery',mode:'ratio'},
};
const calculatorAdapter={
  exposure(rarity) { return rules.exposure.defaultPct * (1 - (rules.exposure.lessEffectPct[key(rarity)] || 0) / 100); },
  withered(stacks) {return Math.min(10,Math.max(0,Math.floor(Number(stacks)||0)))*5;},
  curseCanApply(gemLevel,enemyLevel){return Number.isFinite(gemLevel)&&Number.isFinite(enemyLevel)?gemLevel>=18 || (gemLevel===17?enemyLevel<=78:null):null;},
  spiritCost(cost,efficiencyPct){return Number.isFinite(cost)&&cost>=0&&Number.isFinite(efficiencyPct)&&efficiencyPct>-100?cost/(1+efficiencyPct/100):null;},
};
const pack=validateGamePack({id:'poe2-1.0',game:'PoE 2',patchFamily:'1.0',states,sources,switches,patchDiffs,bossBenchmarks,cards,rules,
  wordingRules,stackRules,calculatorAdapter});
function freeze(value){
  if(value && typeof value==='object'&&!Object.isFrozen(value)){
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}
freeze(pack);
const localIndex=createLocalIndex(pack,{pinnedLessons:dataLessons()});
function dataLessons(){
  const rows=require('../../../kb/coach_lessons.json');
  return (Array.isArray(rows) ? rows : rows.lessons || []).map(row => row.lesson || row.text).filter(Boolean);
}
function getSharedPoe2LocalIndex() { return localIndex; }
module.exports={cardStateSignals,pack,localIndex,getSharedPoe2LocalIndex,permitsSwitch,validateConfigOverrides};
