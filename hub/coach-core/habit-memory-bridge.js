'use strict';

const KINDS = new Set(['unique','passive','skill','support','playstyle']);
const short = (value,length) => typeof value==='string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]+/g,' ').trim().slice(0,length) : '';
const date = value => typeof value==='string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const key = value => short(value,120).toLowerCase();
function normalizeHabitNotes(values) {
  if (!Array.isArray(values)) return [];
  const notes = new Map();
  for (const row of values.slice(0,100)) {
    const entityName = short(row?.entityName,120), rationale = short(row?.rationale,320);
    if (!entityName || !rationale || !KINDS.has(row.entityKind) || row.scope !== 'character_only') continue;
    const id = short(row.id,90) || 'hab_' + row.entityKind + '_' + key(entityName).replace(/[^\p{L}\p{N}]+/gu,'_');
    notes.set(id,{ id,entityName,rationale,entityKind:row.entityKind,questionRow:'suits_player',scope:'character_only',
      status:row.status==='retired'?'retired':'active',createdAt:date(row.createdAt),updatedAt:date(row.updatedAt) });
  }
  return [...notes.values()];
}
function mergeHabitNotes(older, newer) {
  const notes = new Map();
  const ids = new Map();
  for (const row of [...normalizeHabitNotes(older),...normalizeHabitNotes(newer)]) {
    const entity = row.entityKind + ':' + key(row.entityName);
    const index = ids.get(row.id) || entity;
    ids.set(row.id,index);
    const prior = notes.get(index);
    if (!prior || (row.updatedAt || row.createdAt || '') >= (prior.updatedAt || prior.createdAt || '')) notes.set(index,row);
  }
  const rows = [...notes.values()];
  return rows.length > 100 ? rows.sort((a,b)=>(b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')).slice(0,100) : rows;
}
function applyHabitNote(memory, action, { playerConfirmed = false, characterId, now } = {}) {
  const owner = memory?.memoryId || memory?.characterName;
  if (playerConfirmed !== true || !owner || owner !== characterId || !['add','retire'].includes(action?.op)) return memory;
  const notes = normalizeHabitNotes(memory.habitNotes), ts = date(now) || new Date().toISOString();
  const prior = notes.find(row=>row.entityKind===action.entityKind && key(row.entityName)===key(action.entityName));
  if(action.op==='retire') {
    return prior ? { ...memory,habitNotes:notes.map(row=>row===prior?{...row,status:'retired',updatedAt:ts}:row) } : memory;
  }
  if (!prior && notes.length >= 100) return memory;
  const [row] = normalizeHabitNotes([{ ...action,id:prior?.id,scope:'character_only',createdAt:prior?.createdAt || ts,updatedAt:ts,status:'active' }]);
  return row ? { ...memory,habitNotes:[...notes.filter(x=>x!==prior),row] } : memory;
}
function habitDecision(memory, entity, { reconsider = false, effectFound = false } = {}) {
  if (reconsider || effectFound) return { action:'evaluate' };
  const note = normalizeHabitNotes(memory?.habitNotes).find(row=>row.status==='active' && row.entityKind===entity?.kind && key(row.entityName)===key(entity.name));
  return note ? { action:'keep_note',questionRow:'suits_player',note } : {
    action:'ask_before_calling_weak',questionRow:'suits_player',question:'Why do you keep ' + (short(entity?.name,120) || 'this choice') + ' in this build?' };
}
function formatHabitBlock(memory, limit = 500) {
  const rows = normalizeHabitNotes(memory?.habitNotes).filter(row=>row.status==='active');
  if(!rows.length) return '';
  const block=['[PLAYER HABITS & KEPT PICKS — THIS CHARACTER ONLY]',...rows.map(row=>'- '+row.entityName+': '+row.rationale)].join('\n');
  const max=Math.max(0,Math.min(500,limit));
  return block.length<=max ? block : max>1 ? block.slice(0,max-1)+'…' : '';
}
module.exports={ normalizeHabitNotes,mergeHabitNotes,applyHabitNote,habitDecision,formatHabitBlock };
