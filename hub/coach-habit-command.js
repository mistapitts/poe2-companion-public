(function(factory) {
  const api=factory();
  if(typeof module==='object' && module.exports) module.exports=api;
  if(typeof window==='object') window.POE2_COACH_HABITS=api;
}(function() {
  'use strict';
  const KINDS = '(skill|support|passive|unique|playstyle)';
  const add = new RegExp('^remember(?:\\s*:)?\\s+i keep\\s+' + KINDS + '\\s+(.{1,120}?)\\s+because\\s+(.{3,320})$', 'i');
  const retire = new RegExp('^retire my kept\\s+'+KINDS+'\\s*:\\s*(.{1,120})$', 'i');
  function operationFromExplicitText(text) {
    if (typeof text!=='string' || text.length>510 || /[\u0000-\u001f\u007f-\u009f<>]/.test(text)) return null;
    const q=text.trim();
    const a=add.exec(q), r=retire.exec(q);
    if(a && a[2].trim() && a[3].trim().length>=3) return {op:'add',entityKind:a[1].toLowerCase(),entityName:a[2].trim(),rationale:a[3].trim()};
    if(r && r[2].trim()) return {op:'retire',entityKind:r[1].toLowerCase(),entityName:r[2].trim()};
    return null;
  }
  // The suffix is a deterministic local note label, not a secret or an authorization token.
  function untaggedPlaystyleName(rationale) {
    if(typeof rationale!=='string' || rationale.length>320) return '';
    const text=rationale.normalize('NFKC').trim().replace(/\s+/g,' ');
    if(text.length<=70) return text;
    let hash=0xcbf29ce484222325n;
    for(const letter of text.toLowerCase()) hash=BigInt.asUintN(64,(hash^BigInt(letter.codePointAt(0)))*0x100000001b3n);
    return text.slice(0,69).replace(/[\ud800-\udbff]$/,'').trimEnd()+' #'+hash.toString(16).padStart(16,'0');
  }
  // The correction form sends its fields apart, so no word of the player's note can be taken for the command around it.
  function operationFromPlayerNote(note) {
    if (!note || typeof note!=='object' || Array.isArray(note)) return null;
    const {entityKind,rationale}=note;
    const entityName=entityKind==='playstyle' && note.untagged===true ? untaggedPlaystyleName(rationale) : note.entityName;
    const plain=(value,min,max)=>typeof value==='string' && value.trim().length>=min && value.length<=max &&
      !/[\u0000-\u001f\u007f-\u009f<>]/.test(value);
    if (!new RegExp('^'+KINDS+'$').test(entityKind) || !plain(entityName,1,120) || !plain(rationale,3,320)) return null;
    return {op:'add',entityKind,entityName:entityName.trim(),rationale:rationale.trim()};
  }
  function operationFromHabitPatch(ops) {
    return operationFromExplicitText(ops?.playerText) || operationFromPlayerNote(ops?.playerNote);
  }
  return Object.freeze({operationFromExplicitText,operationFromPlayerNote,operationFromHabitPatch,untaggedPlaystyleName});
}));
