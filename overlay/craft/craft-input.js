'use strict';

const { createHash }=require('node:crypto');
const { key, own, fail }=require('./craft-rules');
const { parsePoe2Item,isLikelyPoeItem,normalizeModTemplate }=require('../../hub/item-parser');

const normalForm=x=>String(x||'').normalize('NFKC').replace(/\[([^\]]+)\]/g,'$1')
  .replace(/(\d),(?=\d{3}\b)/g,'$1')
  .replace(/[+-]?\(?[-+?]?\d+(?:\.\d+)?(?:\s*[-\u2013]\s*[-+?]?\d+(?:\.\d+)?)?\)?/g,'#')
  .replace(/\+\s*#/g,'#').trim().replace(/\s+/g,' ').toLowerCase();
// The pack stores internal units. Item text and tier ranges use display units.
const displayLine = x => String(x ?? '').normalize('NFKC').replace(/\[([^\]]+)\]/g,'$1');
function displayedBounds(line) {
  const tokens = displayLine(line).replace(/(\d),(?=\d{3}\b)/g,'$1')
    .matchAll(/([+-]?)\(\s*([+-]?\d+(?:\.\d+)?)\s*[-\u2013]\s*([+-]?\d+(?:\.\d+)?)\s*\)|([+-]?\d+(?:\.\d+)?)/g);
  return [...tokens].map(([,prefix,low,high,single])=>{
    const sign = prefix === '-' ? -1 : 1;
    const a = low != null ? sign * Number(low) : Number(single);
    const b = high != null ? sign * Number(high) : Number(single);
    return [Math.min(a,b),Math.max(a,b)];
  });
}
const shownLine = row => row.craftRollText ? normalizeModTemplate(row.craftRollText).text : row.text;
function matchesDisplayedLines(observed, templates) {
  const used = new Set();
  function match(i){
    if(i===observed.length)return true;
    const row=observed[i], copied=shownLine(row);
    const nums=row.baseNumbers??row.numbers??displayedBounds(copied).map(([n])=>n);
    for(const [j,line] of templates.entries()){
      if(used.has(j)||normalForm(line)!==normalForm(copied))continue;
      const ranges=displayedBounds(line);
      if(nums.length!==ranges.length||!nums.every((n,k)=>Number.isFinite(n)&&
          n>=ranges[k][0]-1e-6&&n<=ranges[k][1]+1e-6))continue;
      used.add(j);if(match(i+1))return true;used.delete(j);
    }
    return false;
  }
  return observed.length===templates.length&&observed.length<=8&&match(0);
}
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sortObject=source=>Object.fromEntries(Object.entries(source).sort(([a],[b])=>a<b?-1:a>b?1:0));
const text=(x,n=200)=>typeof x==='string'&&x.length<=n&&x.trim()?x.trim():null;

function pastedItem(raw,baseId,pool,pack){
  if(!text(raw,16000)||!isLikelyPoeItem(raw)) fail('INPUT','Hover the item in game and press Ctrl+Alt+C, then paste the full item.');
  const item=parsePoe2Item(raw,{craftDetails:true});
  const base=own(pack.bases,baseId);
  if(!item||!base||key(item.baseType)!==key(base.name)||base.pool!==pool||key(item.itemClass)!==key(base.cls)) {
    fail('INPUT','The pasted item is not the selected base. Start a new plan for this item.');
  }
  if(item.unmodifiable===true)fail('LOCKED_ITEM','This item cannot be changed.');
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
      const supported={normal:'normal',greater:'greater',perfect:'perfect',upgrading:'upgrading',bloodmark:'blood'};
      if(!Object.hasOwn(supported,m.forgemarkGrade))fail('UNVERIFIED_ITEM','This mark needs a verified original modifier or material before it can be priced.');
      mods.push({side,mark:supported[m.forgemarkGrade],...(m.bloodmarkLord?{bloodmarkLord:m.bloodmarkLord}:{})});continue;
    }
    const got=lines.map(l=>normalForm(shownLine(l))).sort().join('|');
    const candidateIds=new Set(pack.pools[pool]||[]);
    for(const entry of (own(pack.revealResults,pool)||[]))if(entry?.id)candidateIds.add(entry.id);
    for(const ids of Object.values(own(pack.bloodforgedResults,pool)||{}))for(const id of ids||[])candidateIds.add(id);
    for(const [id,row] of Object.entries(pack.mods||{}))if(row?.from==='essence')candidateIds.add(id);
    const shortlist=[...candidateIds].filter(id=>{
      const row=own(pack.mods,id);
      return row?.side===side&&key(row.name)===key(m.modName)&&
        row.lines.flatMap(l=>l.split('\n')).map(normalForm).sort().join('|')===got;
    });
    const exact=shortlist.filter(id=>{
      const row=pack.mods[id];
      if(Number.isInteger(m.modIlvlHint)&&row.level!==m.modIlvlHint)return false;
      return matchesDisplayedLines(lines,row.lines.flatMap(l=>l.split('\n')));
    });
    let chosen=exact[0];
    if(exact.length>1){
      const fp=id=>{const r=pack.mods[id];return JSON.stringify([r.side,r.family,r.level,r.lines]);};
      const firstFp=fp(exact[0]);
      if(exact.every(id=>fp(id)===firstFp)) chosen=[...exact].sort()[0];
      else fail('UNVERIFIED_ITEM','One of the real modifier tiers has not been identified. Review the paste before using a currency.');
    } else if(exact.length!==1) {
      fail('UNVERIFIED_ITEM','One of the real modifier tiers has not been identified. Review the paste before using a currency.');
    }
    mods.push({ id:chosen, side, fractured:m.fractured===true,crafted:m.crafted===true,desecrated:m.desecrated===true });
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
    ...(Array.isArray(g?.modIds)&&g.modIds.length?{modIds:g.modIds.slice(0,12).map(f=>text(f,240)).filter(Boolean)}:{}),
    label:text(g?.label,85)||undefined,minLevel:g?.minLevel??0,count:g?.count??1,
  }));
  const outPrices=[];
  const inputPrices=input.prices&&typeof input.prices==='object'&&!Array.isArray(input.prices)?input.prices:{};
  for(const [name,q] of Object.entries(inputPrices).slice(0,384)){
    if(!text(name,110))continue;
    if(Number.isFinite(q)&&q>=0&&q<=1e9){outPrices.push([name,q]);continue;}
    const v=q?.buy??q?.buyPrice??q?.exalted??q?.price;
    if(typeof v!=='number'||v<0||!Number.isFinite(v)||v>1e9||q.unavailable===true)continue;
    if(Number.isSafeInteger(q.hour)&&Math.floor(Date.now()/1000)-q.hour>48*3600)continue;
    outPrices.push([name,{ buy:v,thin:q.thin===true,
      units:Number.isFinite(q.units)&&q.units>=0?q.units:null,
      high:Number.isFinite(q.high??q.highEnd)&&(q.high??q.highEnd)>=0?q.high??q.highEnd:null,
      ...(Number.isSafeInteger(q.hour)?{hour:q.hour}:{}),
      stale:q.stale===true }]);
  }
  let item=input.rawText!=null?pastedItem(input.rawText,baseId,pool,pack):null;
  const lordHint = input.lordHint && typeof input.lordHint === 'object' &&
      ['ulaman','amanamu','kurgal'].includes(input.lordHint.lord)
      ? { side: input.lordHint.side === 0 ? 0 : input.lordHint.side === 1 ? 1 : -1, lord: input.lordHint.lord }
      : null;
  if (item && lordHint && item.mods?.some(m => m.unrevealed && !m.lord)) {
    const wantSide = lordHint.side === 0 ? 'prefix' : lordHint.side === 1 ? 'suffix' : null;
    item = { ...item, mods: item.mods.map(m => m.unrevealed && !m.lord && (!wantSide || m.side === wantSide) ? { ...m, lord: lordHint.lord } : m) };
  }
  const upgradeHint = input.upgradeHint && typeof input.upgradeHint === 'object' && text(input.upgradeHint.id, 240)
      ? { side: input.upgradeHint.side === 'prefix' || input.upgradeHint.side === 'suffix' ? input.upgradeHint.side : null, id: text(input.upgradeHint.id, 240) }
      : null;
  if (item && upgradeHint && item.mods?.some(m => m.mark === 'upgrading' && !m.upgradedFromId)) {
    item = { ...item, mods: item.mods.map(m => m.mark === 'upgrading' && !m.upgradedFromId && (!upgradeHint.side || m.side === upgradeHint.side) ? { ...m, upgradedFromId: upgradeHint.id } : m) };
  }
  const itemLevel=item?.itemLevel??input.itemLevel;
  if(!Number.isInteger(itemLevel)||itemLevel<base.level||itemLevel>100)fail('INPUT','Check the item level.');
  if(item&&item.itemLevel!==input.itemLevel&&input.itemLevel!=null)fail('INPUT','The item level no longer matches the plan.');
  if(input.ssf===true)fail('INPUT','A no-trade plan needs verified local supply limits. Market prices were not used.');
  const priceHour=input.priceHour;
  const nowSec=Math.floor(Date.now()/1000);
  if(priceHour!=null&&(!Number.isSafeInteger(priceHour)||priceHour<=0||priceHour%3600!==0||
    priceHour>=Math.floor(nowSec/3600)*3600||nowSec-priceHour>48*3600))fail('INPUT','That is not a valid completed exchange hour.');
  const bans=[...new Set(Array.isArray(input.bans)?input.bans.slice(0,400).map(x=>text(x,110)).filter(Boolean):[])].sort();
  const saleValues=(Array.isArray(input.saleValues)?input.saleValues.slice(0,64):[]).filter(x=>
    x&&Number.isFinite(x.fastSell)&&Number.isInteger(x.mask))
    .map(x=>({fastSell:x.fastSell,mask:x.mask,confidence:x.confidence==='red'?'red':'known'}));
  const halfDone=(Array.isArray(input.halfDone)?input.halfDone.slice(0,12):[]).filter(x=>
    x&&Number.isFinite(x.price)&&x.price>=0&&x.price<=1e9&&x.item&&typeof x.item==='object')
    .map(x=>({title:text(x.title,85)||undefined,price:x.price,item:x.item}));
  const request={ pool,baseId,itemLevel,goals,basePrice:input.basePrice,finishedPrice:input.finishedPrice,budget:input.budget,
    item,bans,limits:item?.limits,prices:sortObject(Object.fromEntries(outPrices)),saleValues,
    ...(lordHint?{lordHint}:{}),
    ...(upgradeHint?{upgradeHint}:{}),
    ...(halfDone.length?{halfDone}:{}),preferFewerClicks:input.preferFewerClicks===true,
    priceHour:priceHour??null };
  request.planShape=hash({ pool,baseId,itemLevel,goals,bans,item,limits:request.limits });
  return request;
}
module.exports={hash,sortObject,pastedItem,normalizePlan,displayedBounds};
