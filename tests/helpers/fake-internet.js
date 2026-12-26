'use strict';
const assert=require('node:assert/strict');
const version=require('../../package.json').version;
const UA='PoE2Companion/'+version+' (contact: https://github.com/mistapitts/poe2-companion-public)';
function isOfficialExchangeRequest(input,options){
  const url=new URL(String(input?.url || input));
  if(url.origin!=='https://web.poecdn.com'||!/^\/api\/currency-exchange\/poe2\/\d+$/.test(url.pathname))return false;
  const headers=new Headers(options?.headers || input?.headers);
  assert.equal(headers.get('user-agent'),UA);
  assert.equal(headers.get('authorization'),null);
  const hour=Number(url.pathname.split('/').at(-1));
  assert.ok(Number.isSafeInteger(hour)&&hour%3600===0&&(hour+3600)*1000<=Date.now());
  return true;
}
function historyBody(league, rows){
  return { markets: rows.map(([left,right,nLeft,nRight])=>({
    league, volume_traded:{[left]:nLeft,[right]:nRight},
  })) };
}
// One completed hour contains all leagues. Emulate market identifiers, not the
// retired per-league/per-category search endpoints.
function historyForLeagues(leagues) {
  return { markets:Object.entries(leagues).flatMap(([league, quotes]) =>
    historyBody(league,Object.entries(quotes).filter(([id])=>id!=='exalted').map(([id, price])=>[id,'exalted',1,price])).markets) };
}
module.exports={isOfficialExchangeRequest,historyBody,historyForLeagues};
