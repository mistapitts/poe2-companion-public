'use strict';

const { createHash }=require('node:crypto');
const { key, own, fail }=require('./craft-rules');
const { parsePoe2Item,isLikelyPoeItem }=require('../../hub/item-parser');

const normalForm=x=>String(x||'').normalize('NFKC').replace(/\[([^\]]+)\]/g,'$1')
  .replace(/\(?[-+?]?\d+(?:\.\d+)?(?:\s*[-?]\s*[-+?]?\d+(?:\.\d+)?)?\)?/g,'#')
  .replace(/\+\s*#/g,'#').trim().replace(/\s+/g,' ').toLowerCase();
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sortObject=source=>Object.fromEntries(Object.entries(source).sort(([a],[b])=>a<b?-1:a>b?1:0));
const text=(x,n=200)=>typeof x==='string'&&x.length<=n&&x.trim()?x.trim():null;

function pastedItem(raw,baseId,pool,pack){
  if(!text(raw,16000)||!isLikelyPoeItem(raw)) fail('INPUT','Hover the item in game and press Ctrl+C, then paste the full item.');
  const item=parsePoe2Item(raw,{craftDetails:true});
  const base=own(pack.bases,baseId);
  if(!item||!base||key(item.baseType)!==key(base.name)||base.pool!==pool||key(item.itemClass)!==key(base.cls)) {
    fail('INPUT','The pasted item is not the selected base. Start a new plan for this item.');
  }
  if(item.unidentified||item.isShortFormat||item.unreadLines?.length) fail('UNVERIFIED_ITEM','A line of this item could not be read reliably.');
  const groups=new Map(), mods=[];
  for(const m of item.mods||[]){
    if(m.rune||(!m.affix&&m.type!=='explicit'))continue;
    if(m.unknownHeader||!m.affix||!Number.isInteger(m.craftGroup)) fail('UNVERIFIED_ITEM','A modifier is missing its in-game heading.');
    const rows=groups.get(m.craftGroup)||[]; rows.push(m);groups.set(m.craftGroup,rows);
  }
  for(const lines of groups.values()){
    const m=lines[0],side=m.affix;
    if(m.unrevealed){mods.push({side,unrevealed:true});continue;}
    if(m.forgemark){
      const supported={normal:'normal',greater:'greater',perfect:'perfect'};
      if(!Object.hasOwn(supported,m.forgemarkGrade))fail('UNVERIFIED_ITEM','This mark needs a verified original modifier or material before it can be priced.');
      mods.push({side,mark:supported[m.forgemarkGrade]});continue;
    }
    const got=lines.map(l=>normalForm(l.craftRollText||l.text)).sort().join('|');
    const shortlist=(pack.pools[pool]||[]).filter(id=>{
      const row=own(pack.mods,id);
      return row?.side===side&&key(row.name)===key(m.modName)&&
        row.lines.flatMap(l=>l.split('\n')).map(normalForm).sort().join('|')===got;
    });
    const exact=shortlist.filter(id=>{
      const row=pack.mods[id];
      if(Number.isInteger(m.modIlvlHint)&&row.level!==m.modIlvlHint)return false;
      const nums=lines.flatMap(l=>l.baseNumbers||l.numbers||[]);
      return nums.length===row.rolls.length&&nums.every((n,i)=>Number.isFinite(n)&&n>=Math.min(...row.rolls[i])&&n<=Math.max(...row.rolls[i]));
    });
    if(exact.length!==1)fail('UNVERIFIED_ITEM','One of the real modifier tiers has not been identified. Review the paste before using a currency.');
    mods.push({ id:exact[0], side, fractured:m.fractured===true,crafted:m.crafted===true,desecrated:m.desecrated===true });
  }
  const limits = [item.affixLimits?.maxPrefixes,item.affixLimits?.maxSuffixes];
  return { baseId,itemLevel:item.itemLevel,rarity:item.rarity,corrupted:item.corrupted===true,
    sanctified:item.sanctified===true,mirrored:item.mirrored===true,limits,mods };
}
function normalizePlan(input,pack=require('../../hub/craft-data/craft-pack.json')){
  if(!input||typeof input!=='object'||input.manualAction!==true)fail('INPUT','Start the Craft Helper from its Plan button.');
  const pool=text(input.pool,45),baseId=text(input.baseId,240);
  const base=own(pack.bases,baseId);
  if(!base||base.pool!==pool)fail('INPUT','Select a verified item base first.');
  if(!Array.isArray(input.goals)||input.goals.length<1||input.goals.length>6)fail('INPUT','Choose one to six goals.');
  const goals=input.goals.map(g=>({
    side:text(g?.side,8),families:Array.isArray(g?.families)&&g.families.length<=12 ? g.families.map(f=>text(f,240)):[],
    label:text(g?.label,85)||undefined,minLevel:g?.minLevel??0,count:g?.count??1,
  }));
  const outPrices=[];
  const inputPrices=input.prices&&typeof input.prices==='object'&&!Array.isArray(input.prices)?input.prices:{};
  for(const [name,q] of Object.entries(inputPrices).slice(0,384)){
    if(!text(name,110))continue;
    if(Number.isFinite(q)&&q>=0&&q<=1e9){outPrices.push([name,q]);continue;}
    const v=q?.buy??q?.buyPrice??q?.exalted??q?.price;
    if(typeof v!=='number'||v<0||!Number.isFinite(v)||v>1e9||q.unavailable===true)continue;
    outPrices.push([name,{ buy:v,thin:q.thin===true,
      units:Number.isFinite(q.units)&&q.units>=0?q.units:null,
      high:Number.isFinite(q.high??q.highEnd)&&(q.high??q.highEnd)>=0?q.high??q.highEnd:null,
      stale:q.stale===true }]);
  }
  const item=input.rawText!=null?pastedItem(input.rawText,baseId,pool,pack):null;
  const itemLevel=item?.itemLevel??input.itemLevel;
  if(!Number.isInteger(itemLevel)||itemLevel<base.level||itemLevel>100)fail('INPUT','Check the item level.');
  if(item&&item.itemLevel!==input.itemLevel&&input.itemLevel!=null)fail('INPUT','The item level no longer matches the plan.');
  if(input.ssf===true)fail('INPUT','A no-trade plan needs verified local supply limits. Market prices were not used.');
  const priceHour=input.priceHour;
  if(priceHour!=null&&(!Number.isSafeInteger(priceHour)||priceHour<=0||priceHour%3600!==0||
    priceHour>=Math.floor(Date.now()/3600000)*3600))fail('INPUT','That is not a valid completed exchange hour.');
  const bans=[...new Set(Array.isArray(input.bans)?input.bans.slice(0,160).map(x=>text(x,110)).filter(Boolean):[])].sort();
  const saleValues=(Array.isArray(input.saleValues)?input.saleValues.slice(0,64):[]).filter(x=>
    x&&Number.isFinite(x.fastSell)&&Number.isInteger(x.mask))
    .map(x=>({fastSell:x.fastSell,mask:x.mask,confidence:x.confidence==='red'?'red':'known'}));
  const request={ pool,baseId,itemLevel,goals,basePrice:input.basePrice,finishedPrice:input.finishedPrice,budget:input.budget,
    item,bans,limits:item?.limits,prices:sortObject(Object.fromEntries(outPrices)),saleValues,preferFewerClicks:input.preferFewerClicks===true,
    priceHour:priceHour??null };
  request.planShape=hash({ pool,baseId,itemLevel,goals,bans,item,limits:request.limits });
  return request;
}
module.exports={hash,sortObject,pastedItem,normalizePlan};
