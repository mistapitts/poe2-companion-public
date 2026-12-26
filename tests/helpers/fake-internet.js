'use strict';
const assert=require('node:assert/strict');
const version=require('../../package.json').version;
const UA='PoE2Companion/'+version+' (contact: https://github.com/mistapitts/poe2-companion-public)';
function isOfficialExchangeRequest(input,options){
  const url=new URL(String(input?.url || input));
  if(url.origin!=='https://api.pathofexile.com'||!/^\/currency-exchange\/poe2\/\d+$/.test(url.pathname))return false;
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
module.exports={isOfficialExchangeRequest,historyBody};
