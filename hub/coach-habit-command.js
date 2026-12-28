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
  // The correction form sends its fields apart, so no word of the player's note can be taken for the command around it.
  function operationFromPlayerNote(note) {
    if (!note || typeof note!=='object' || Array.isArray(note)) return null;
    const {entityKind,entityName,rationale}=note;
    const plain=(value,min,max)=>typeof value==='string' && value.trim().length>=min && value.length<=max &&
      !/[\u0000-\u001f\u007f-\u009f<>]/.test(value);
    if (!new RegExp('^'+KINDS+'$').test(entityKind) || !plain(entityName,1,120) || !plain(rationale,3,320)) return null;
    return {op:'add',entityKind,entityName:entityName.trim(),rationale:rationale.trim()};
  }
  function operationFromHabitPatch(ops) {
    return operationFromExplicitText(ops?.playerText) || operationFromPlayerNote(ops?.playerNote);
  }
  return Object.freeze({operationFromExplicitText,operationFromPlayerNote,operationFromHabitPatch});
}));
