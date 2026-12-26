'use strict';
(function (root) {
  function refreshPrerequisite(build, status, refresh) {
    if (!status || status.ok === false) return 'status_unavailable';
    if (status.headlessAvailable !== true) return 'install_or_locate';
    if (typeof refresh !== 'function' || status.liveAuth?.available !== true || status.liveAuth?.connected !== true) return 'sign_in';
    if (!build?.characterName || build.isReferenceBuild || build.importSource !== 'pob2-live') return 'initial_import';
    return '';
  }

  async function refreshCharacterSheet({ build, getStatus, refresh, fallback, guidedRefresh, onStatus = () => {}, onError = () => {}, current = () => true }) {
    const fail = message => { onStatus(message); onError(message); };
    try {
      if (typeof guidedRefresh === 'function') {
        if (!current()) return {ok:false,stale:true};
        const result=await guidedRefresh();
        if (!current()) return {ok:false,stale:true};
        if (result?.ok===false && !result.cancelled) fail(result.error || 'Could not start the guided Path of Building 2 update.');
        return result;
      }
      const status = typeof getStatus === 'function' ? await getStatus(build?.characterName || '') : { ok:true, installed:true };
      if (!current()) return { ok:false, stale:true };
      const reason = refreshPrerequisite(build,status,refresh);
      if (reason) {
        if (reason === 'status_unavailable') { fail('Could not check Path of Building 2. Try again shortly.'); return {ok:false,reason}; }
        fallback?.(reason);
        return { ok:false,reason };
      }
      onStatus('Updating character sheet…');
      const result = await refresh(build.characterName);
      if (!current()) return {ok:false,stale:true};
      if (result?.needsReauth) { fallback?.('sign_in'); return {ok:false,reason:'sign_in'}; }
      if (!result?.ok) { fail(result?.error || 'Could not update the character sheet. Try again.'); return {ok:false}; }
      onStatus('Character sheet updated.');
      return result;
    } catch {
      if (current()) fail('Could not update the character sheet. Try again.');
      return {ok:false};
    }
  }
  const api=Object.freeze({refreshCharacterSheet,refreshPrerequisite});
  if (typeof module === 'object' && module.exports) module.exports=api;
  if (root) root.POE2_CHARACTER_REFRESH=api;
})(typeof window === 'object' ? window : null);
