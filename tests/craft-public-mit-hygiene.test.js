'use strict';

require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createCraftWeights}=require('../overlay/craft/craft-weights');
const ROOT=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(ROOT,p),'utf8');

function repositoryPaths(){
  const ignored=new Set(['.git','node_modules','coverage','dist','.cache']);
  const output=[];
  function scan(rel,depth){
    assert.ok(depth<30&&output.length<30000,'Repository hygiene scan exceeded its bounds.');
    const entries=fs.readdirSync(path.join(ROOT,rel),{withFileTypes:true});
    for(const entry of entries){
      if(ignored.has(entry.name)&&!rel)continue;
      const child=rel?rel+'/'+entry.name:entry.name;
      output.push(child);
      if(entry.isDirectory()&&!entry.isSymbolicLink())scan(child,depth+1);
    }
  }
  scan('',0);
  return output;
}

test('Public source distributions contain no disallowed weight-file names',()=>{
  for(const file of repositoryPaths())assert.ok(!/(?:empirical|prohibited|krakenbul)/i.test(path.posix.basename(file)),
    'Disallowed file or directory name: '+file);
});

test('Public production source has no internal paths, private endpoints, addresses, or vendor scraper literals',()=>{
  const patterns=[
    [/empirical[-_ ]weights|prohibited library|krakenbul/i,'private data reference'],
    [/poe2-companion-hub\.onrender\.com|poe2-companion-releases|poe2[-_](?:internal|private|team|squ(?:ad|adron)s?)/i,'private service reference'],
    [/[A-Z][:\\/]+Users[\\/]+[^"'\s\\/]+[\\/]+(?:Documents|AppData)[\\/]+/i,'private Windows profile path'],
    [/\b[A-Za-z\d._%+-]+@[A-Za-z\d.-]+\.[A-Za-z]{2,}\b/,'email address'],
    [/(?:fetch(?:Impl)?|https?\.get|https?\.request|axios\.get)\s*\(\s*['"\x60]https?:\/\/[^'"\x60\s]*(?:craftofexile\.com|poe2db\.tw)/i,
      'vendor fetch'],
  ];
  for(const name of repositoryPaths().filter(s=>/^(?:hub|overlay|scripts)\//.test(s)&&/\.(?:js|json|html)$/.test(s))){
    const st=fs.lstatSync(path.join(ROOT,name));
    assert.ok(!st.isSymbolicLink(),'Do not follow a production source link: '+name);
    if(!st.isFile())continue;
    assert.ok(st.size<=15*1024*1024,'Production source cannot be screened within the fixture bound: '+name);
    const source=read(name);
    for(const [pattern,label] of patterns)assert.ok(!pattern.test(source),label+' in '+name);
  }
});

test('Public weights are equal without a local file and can only be changed by that file',()=>{
  let seen=0;
  const fsImpl={statSync:p=>{assert.ok(p.endsWith('craft-user-weights.json'));return {size:70,isFile:()=>true};},
    readFileSync:p=>{seen++;assert.ok(p.endsWith('craft-user-weights.json'));return '{"schema":1,"weights":{"life":2}}';}};
  const base=createCraftWeights({fsImpl});
  assert.deepEqual(base.resolve('life'),{weight:1,basis:'equal',estimated:true});
  assert.equal(seen,0);
  const selected=createCraftWeights({fsImpl,userData:path.resolve('fixture-profile')});
  assert.deepEqual(selected.resolve('life'),{weight:2,basis:'user',estimated:true});
  assert.deepEqual(selected.resolve('cold'),{weight:1,basis:'equal',estimated:true});
  assert.equal(seen,1);
});

test('craft data attribution is shipped and registered in the notice generator',()=>{
  assert.ok(fs.statSync(path.join(ROOT,'hub/craft-data/LICENSE_RePoE.txt')).isFile());
  const source=read('scripts/generate-third-party-notices.js');
  assert.match(source,/hub\/craft-data\/craft-pack\.json/);
  assert.match(source,/craft-pack\.provenance\.json/);
  assert.match(source,/'craft-data', 'LICENSE_RePoE\.txt'/);
});

test('Public Craft preload exposes only declared typed capabilities',async()=>{
  const exposed={}, invokes=[];
  vm.runInNewContext(read('overlay/preload.js'),{require:name=>{
    assert.equal(name,'electron');
    return {contextBridge:{exposeInMainWorld:(key,value)=>{exposed[key]=value;}},
      ipcRenderer:{invoke:async (...args)=>{invokes.push(args);},send(){},on(){},removeListener(){}}};
  }});
  const craft=exposed.poe2Craft;
  assert.deepEqual(Object.keys(craft).sort(),['cancelV2','catalogV2','goldV2','levelsV2','modifiersLinkV2',
    'onHotkeyCapture','onProgressV2','openCraftOfExile','pasteV2','planV2','ratesV2','stepV2','variantV2','weightsGet','weightsSet']);
  await craft.ratesV2({league:'Fixture',manualAction:false,forceRefresh:true});
  await craft.pasteV2('Fixture not a real user item');
  await craft.modifiersLinkV2('Bows');
  assert.deepEqual(JSON.parse(JSON.stringify(invokes)),[
    ['craft:rates-v2',{league:'Fixture',manualAction:false}],
    ['craft:paste-v2',{rawText:'Fixture not a real user item'}],
    ['craft:modifiers-link-v2',{itemClass:'Bows',manualAction:true}],
  ]);
});
