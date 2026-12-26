'use strict';

const { validateGamePack,rows }=require('./pack-contract');
const { classifyStates,unusedSources,matchPatchDiffs,norm }=require('./state-unused-engine');
const { createCardRetriever }=require('./card-retriever');
const { habitDecision }=require('./habit-memory-bridge');
const { runSynergySearch }=require('./synergy-search');
const { solveBreakEven }=require('./breakeven-solver');
const { compareBossBenchmarks }=require('./defense-comparator');

function createLocalIndex(pack,{ entities=[],pinnedLessons=[] }={}) {
  validateGamePack(pack);
  const exact=new Map(), mechanic=new Map();
  function add(row,kind) {
    if(!row || typeof row!=='object')return;
    for(const name of [row.name,row.id,row.label,...(row.aliases||[])]){
      const key=norm(name); if(!key)continue;
      const found=exact.get(key)||[];
      if(!found.some(old=>old.name===row.name&&old.id===row.id&&old.kind===(row.kind||kind))) found.push({...row,kind:row.kind||kind});
      exact.set(key,found);
    }
  }
  for(const row of entities) add(row,'entity');
  for(const row of rows(pack.patchDiffs,'entries')) add(row,'patch_changed');
  for(const row of rows(pack.bossBenchmarks,'benchmarks')) add(row,'boss_hit');
  for(const row of rows(pack.states,'mechanics')){
    mechanic.set(norm(row.id),row);mechanic.set(norm(row.name),row);add(row,'mechanic');
    for(const entry of [...(row.appliers||[]),...(row.rewards||[]),...(row.consumers||[]),
      ...(row.ascendancies||[]).map(name=>({name,kind:'ascendancy'}))]) add(entry,'source');
  }
  for(const family of Object.values(pack.sources?.families||{})) for(const row of family.sourcesBySlot||[])add(row,'source');
  const cards=createCardRetriever(pack,{pinnedLessons});
  function query(phase,input={}) {
    switch(phase){
      case 1:return [...(exact.get(norm(input.name))||[])];
      case 2:{
        const row=mechanic.get(norm(input.mechanic));
        return {record:row||null, switches:row?(row.pob2Switches||[]):[],
          states:classifyStates(pack,input.build), unused:unusedSources(pack,input.build,input.families),
          cautions:row?.patchCautions||[], patches:matchPatchDiffs(pack,input.build?.activeSources,input.question)};
      }
      case 3:return { ...cards(input,{council:input.council}),habit:input.entity ? habitDecision(input.characterMemory,input.entity,input):null };
      case 4:
        if(input.kind==='break_even')return solveBreakEven(input);
        if(input.kind==='boss_hit')return compareBossBenchmarks(pack,input.defense,input.encounter);
        if(input.kind==='synergy')return runSynergySearch(pack,input.build||{},input);
        return null;
      default:return null;
    }
  }
  return Object.freeze({query});
}
module.exports={createLocalIndex};
