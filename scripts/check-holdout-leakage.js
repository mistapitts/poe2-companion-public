#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {maskCards,assertNoLeakage}=require('../hub/coach-core/holdout-harness');
const ROOT=path.resolve(__dirname,'..');
function readJson(file){return JSON.parse(fs.readFileSync(file,'utf8'));}
function readEngineSources(root=ROOT){
  const core=path.join(root,'hub','coach-core');
  return [...fs.readdirSync(core,{withFileTypes:true}).filter(f=>f.isFile() && f.name.endsWith('.js')).map(f=>path.join(core,f.name)),
    path.join(root,'overlay','pob-headless','coach_synergy.lua')].map(file=>fs.readFileSync(file,'utf8'));
}
function checkHoldoutLeakage(cases,cards,{sources=readEngineSources()}={}){
  if(!Array.isArray(cases)||!Array.isArray(cards))throw Error('A holdout needs a cases array and a cards array.');
  const masked = maskCards(cases,cards);
  assertNoLeakage(cases,{sources,cards:masked});
  const removed=cards.length-masked.length;
  return {cases:cases.length,cards:cards.length,maskedCards:removed,remaining:masked};
}
if(require.main===module){
  const cli=process.argv.slice(2);
  if(cli.length>2 || (cli.length && cli[0]!=='--sealed')) throw Error('Usage: check-holdout-leakage.js [--sealed <approved local manifest>]');
  const bundle=readJson(cli[1] || path.join(ROOT,'tests/holdout/holdout_poe2_1_0_sealed.json'));
  const raw=readJson(path.join(ROOT,'kb/packs/poe2-1.0/cards_poe2_1_0.json'));
  const result=checkHoldoutLeakage(bundle.cases,raw.cards);
  process.stdout.write(JSON.stringify({status:'checked',evidenceClass:bundle.evidenceClass,cases:result.cases,cards:result.cards,maskedCards:result.maskedCards})+'\n');
}
module.exports={checkHoldoutLeakage};
