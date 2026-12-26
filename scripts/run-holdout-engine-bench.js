#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {scoreHoldout}=require('../hub/coach-core/holdout-harness');
const {solveBreakEven}=require('../hub/coach-core/breakeven-solver');
const {evaluateDefense}=require('../hub/coach-core/defense-comparator');
const {checkHoldoutLeakage}=require('./check-holdout-leakage');
const expectedCategories={stacks:5,pairs:4,states:6,wording:3,defense:4,minions:3,other:4};
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const list=v=>Array.isArray(v)?v:[];
function parseArgs(args){
  const out=Object.create(null);
  for(let i=0;i<args.length;i+=2){
    const key=args[i];
    if(!['--old-repo','--new-repo','--pob2','--evidence-kit','--sealed','--mode','--out','--isolated-worker'].includes(key)||!args[i+1]||key in out)
      throw Error('Invalid or repeated benchmark argument.');
    out[key]=args[i+1];
  }
  for(const key of ['--old-repo','--new-repo','--pob2','--evidence-kit','--sealed','--out'])if(!out[key])throw Error('Missing argument: '+key);
  if(!['standard','slim'].includes(out['--mode']) || out['--isolated-worker']!=='yes') throw Error('Run only in an explicitly approved isolated Windows worker.');
  return out;
}
function checkedXml(root,spec){
  if(typeof spec?.path!=='string'||!/^[a-zA-Z0-9][-_\/a-zA-Z0-9.]*\.xml$/.test(spec.path)||spec.path.split(/[\\/]/).includes('..')||!/^[a-f0-9]{64}$/.test(spec.sha256||''))
    throw Error('Invalid sealed XML reference.');
  const actual=fs.realpathSync(path.resolve(root,spec.path));
  const rel=path.relative(root,actual);
  if(rel.startsWith('..')||path.isAbsolute(rel))throw Error('Fixture is outside the evidence root.');
  const file=fs.statSync(actual);
  if(!file.isFile()||file.size>2*1024*1024)throw Error('Invalid sealed fixture size.');
  const bytes=fs.readFileSync(actual);
  if(hash(bytes)!==spec.sha256)throw Error('Sealed fixture did not match its digest.');
  const xml=bytes.toString('utf8');
  if(!/^\s*(?:<\?xml[^>]*>\s*)?<PathOfBuilding2\b/i.test(xml)||/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error('The evidence is not a local Path of Building 2 fixture.');
  return xml;
}
function validateManifest(seal) {
  const cases=list(seal?.cases), builds=list(seal?.builds);
  if(seal?.evidenceClass!=='independent-sealed' || builds.length!==37 || cases.length!==29)
    throw Error('An independent 37-build, 29-case seal is required. Synthetic fixtures cannot produce a release verdict.');
  const ids=new Set(builds.map(build=>build.id));
  if(ids.size!==37 || ids.has(undefined) || new Set(cases.map(row=>row.id)).size!==29 || cases.some(row=>!row.id||!ids.has(row.buildId)))
    throw Error('The sealed manifest contains an ambiguous case or build ID.');
  for(const [category,count] of Object.entries(expectedCategories)){
    if(cases.filter(row=>row.category===category).length!==count)throw Error('Unexpected holdout category count.');
  }
  if(builds.some(row=>!Array.isArray(row.mustKeep)||!row.mustKeep.length)) throw Error('Every original fixture must declare which choices may not be marked weak.');
  const originalHashes=new Map(builds.map(row=>[row.id,row.xml?.sha256]));
  if(cases.some(row=>!row.ablated||row.originalSha256!==originalHashes.get(row.buildId)||
      row.ablated.sha256===row.originalSha256||!Array.isArray(row.answerEntities)||!row.answerEntities.length||!row.checks))
    throw Error('The seal is missing the ablated evidence or answer key.');
  return {builds,cases};
}
function percentile95(values){return values.length?values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1]:null;}
function names(rows){return list(rows).map(row=>typeof row==='string'?row:row?.name||row?.node).filter(Boolean);}
function labResult(lab){
  const respecs=lab?.respecCandidates ?? lab?.respecWins;
  if(lab?.ok!==true||!Array.isArray(respecs)||!Array.isArray(lab.nextPassives))throw Error('Lab did not return the expected measured rows.');
  return {weakEntities:names(respecs),rankedEntities:names(lab.nextPassives)};
}
function newResults(lab,scan){
  const recorded=labResult(lab);
  if(scan?.ok!==true||scan.stateRestored!==true||!Number.isFinite(scan.budgetMsUsed))throw Error('Synergy checks did not finish and restore safely.');
  const scannedNames=[
    ...names(scan.wokeUp), ...list(scan.synergyPairs).flatMap(row=>[row?.a,row?.b]).filter(Boolean), ...names(scan.nextPieces),
  ];
  return {...recorded,rankedEntities:[...new Set([...scannedNames,...recorded.rankedEntities])]};
}
async function openEngine(repo,pob){
  const mod=require(path.resolve(repo,'overlay/pob-engine.js'));
  if(!mod.isValidPob2Dir?.(pob))throw Error('The requested standalone Path of Building folder is not ready.');
  const engine=new mod.Pob2HeadlessEngine({liveWrapperEnabled:false});
  await engine.setCustomDir(pob);
  return engine;
}
async function stopEngine(engine){
  if(!engine)return;
  const outcome=typeof engine.stopAndWait==='function'?await engine.stopAndWait():await engine.stop();
  if(outcome?.ok===false || typeof engine.workersExited==='function' && !engine.workersExited())throw Error('Could not confirm benchmark worker shutdown.');
}
async function run(options){
  if(process.platform!=='win32')throw Error('Real Path of Building checks need the approved Windows fixture host.');
  const root=fs.realpathSync(options['--evidence-kit']);
  const oldRepo=fs.realpathSync(options['--old-repo']), newRepo=fs.realpathSync(options['--new-repo']);
  if(oldRepo===newRepo)throw Error('Use distinct baseline and candidate checkouts.');
  const seal=JSON.parse(fs.readFileSync(options['--sealed'],'utf8'));
  const {builds,cases}=validateManifest(seal);
  const rawCards=require(path.join(newRepo,'kb/packs/poe2-1.0/cards_poe2_1_0.json'));
  const leak=checkHoldoutLeakage(cases,rawCards.cards);
  const buildXml=new Map(builds.map(row=>[row.id,checkedXml(root,row.xml)]));
  const caseXml=cases.map(row=>checkedXml(root,row.ablated));
  const slimMode=options['--mode']==='slim';
  const report={evidenceClass:seal.evidenceClass, mode:options['--mode'], builds:[],cases:[],maskedCards:leak.maskedCards};
  let oldEngine, newEngine;
  try {
    oldEngine=await openEngine(oldRepo,options['--pob2']);
    for(const [i,row] of cases.entries()){
      const old=labResult(await oldEngine.runLabReport(caseXml[i],{characterName:'Fixture',includeAnoints:false}));
      report.cases[i]={caseIndex:i,old:scoreHoldout(row,old).recallAt5};
    }
    await stopEngine(oldEngine);oldEngine=null;
    newEngine=await openEngine(newRepo,options['--pob2']);
    if(typeof newEngine.runSynergyScan!=='function')throw Error('The candidate does not expose the synergy check.');
    for(const [i,row] of builds.entries()){
      const xml=buildXml.get(row.id);
      const lab=labResult(await newEngine.runLabReport(xml,{characterName:'Fixture',includeAnoints:false}));
      report.builds[i]={fixtureIndex:i,falseWeak:scoreHoldout(row,lab).falseWeak};
    }
    for(const [i,row] of cases.entries()){
      const xml=caseXml[i];
      const lab=await newEngine.runLabReport(xml,{characterName:'Fixture',includeAnoints:false});
      const start=performance.now();
      const scan=await newEngine.runSynergyScan(xml,{characterName:'Fixture',slimMode});
      const wallMs=performance.now()-start;
      const grade=scoreHoldout(row,newResults(lab,scan));
      const weakest=evaluateDefense({maxHit:scan.baseline?.maxHit}).weakestHit?.type;
      const evidence=row.checks?.breakEven;
      const candidate=list(scan.wokeUp).find(pick=>pick.node===evidence?.candidate && pick.active!==true);
      const alternative=list(lab.nextPassives).find(pick=>pick.name===evidence?.alternative && pick.unconditional===true);
      const gain=Number.isFinite(alternative?.rawDpsDeltaPct) ? alternative.rawDpsDeltaPct : alternative?.dpsDeltaPct;
      const measured=candidate && alternative ? {gA:gain,gCOn:candidate.deltaOn?.dps,
        gCOff:candidate.deltaOff?.dps,benchmarkCost:alternative.points,candidateCost:candidate.points} : null;
      const analytical=measured && solveBreakEven(measured).breakEvenUptimePct;
      report.cases[i]={...report.cases[i],new:grade.recallAt5,falseWeak:grade.falseWeak,budgetMsUsed:scan.budgetMsUsed,wallMs,
        stateRestored:scan.stateRestored,
        defense:row.checks.weakest ? weakest===row.checks.weakest : null,
        breakEven:row.checks.breakEven ? (Number.isFinite(analytical) && Math.abs(analytical-row.checks.breakEven.expectedPct)<=.2) : null};
    }
  } finally {
    if(oldEngine)await stopEngine(oldEngine);
    if(newEngine)await stopEngine(newEngine);
  }
  const mean=key=>report.cases.reduce((sum,row)=>sum+row[key],0)/report.cases.length;
  const p95CpuMs=percentile95(report.cases.map(row=>row.budgetMsUsed));
  const p95WallMs=percentile95(report.cases.map(row=>row.wallMs));
  const requiredDefense=report.cases.filter(row=>row.defense!==null);
  const requiredDefenseCount=expectedCategories.defense;
  const requiredBreakEven=report.cases.filter(row=>row.breakEven!==null);
  const cpuWithinBudget = Number.isFinite(p95CpuMs) && p95CpuMs<=(slimMode?3000:6000);
  const wallWithinBudget = Number.isFinite(p95WallMs) && p95WallMs<=(slimMode?3000:6000);
  const pass={
    falseWeak:report.builds.every(row=>row.falseWeak===0),
    recall:mean('new')>=.8 && mean('new')-mean('old')>=.5,
    analytical:requiredBreakEven.length>0 && requiredBreakEven.every(row=>row.breakEven),
    defense:requiredDefense.length>=requiredDefenseCount && requiredDefense.every(row=>row.defense),
    latency:report.cases.every(row=>row.stateRestored===true) && cpuWithinBudget && wallWithinBudget,
  };
  return {...report,summary:{oldRecallAt5:mean('old'),newRecallAt5:mean('new'),p95CpuMs,p95WallMs,cpuWithinBudget,wallWithinBudget,pass},passed:Object.values(pass).every(Boolean)};
}
if(require.main===module){
  (async()=>{
    const options=parseArgs(process.argv.slice(2));
    const file=path.resolve(options['--out']);
    if(fs.existsSync(file))throw Error('Choose a new benchmark report file.');
    const report=await run(options);
    fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    process.exitCode=report.passed?0:1;
  })().catch(error=>{ console.error(error.message);process.exitCode=1; });
}
module.exports={parseArgs,validateManifest,checkedXml,percentile95,run};
