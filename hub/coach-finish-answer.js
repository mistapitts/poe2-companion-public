'use strict';

// A cut never publishes a dangling clause, list item or open code block.
function finishedPrefix(text) {
  if (typeof text !== 'string') return '';
  const upto = text.slice(0, 60_000);
  const fences = [...upto.matchAll(/(?:^|\n)[ \t]*(?:\x60{3}|~{3})/g)];
  let fenceIndex = 0, boundary = 0;
  for (const ending of upto.matchAll(/[.!?](?:["”')\]]{0,2})(?:(?:\*\*|__|\*|_))?(?=\s|$)/g)) {
    while (fenceIndex < fences.length && fences[fenceIndex].index < ending.index) fenceIndex++;
    if (fenceIndex % 2) continue;
    if (/^\s*\d+$/m.test(upto.slice(upto.lastIndexOf('\n', ending.index - 1) + 1, ending.index))) continue;
    const end = ending.index + ending[0].length;
    const last = upto.slice(Math.max(0, end - 14), end);
    // A provider can stop half-way through a decimal price such as "+12.".
    if (end === upto.length && /\d\.$/.test(last)) continue;
    if (!/(?:\be\.g\.|\bi\.e\.|\b(?:Dr|Mr|Ms|vs|etc)\.|\.\.\.)$/i.test(last)) boundary = end;
  }
  // An actual line break finishes a bullet even when the writer omits punctuation.
  // Without a line break, a trailing fragment or bare list marker is never proof.
  fenceIndex = 0;
  for (const point of upto.matchAll(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\S[^\r\n]*\r?(?=\n)/gm)) {
    while (fenceIndex < fences.length && fences[fenceIndex].index <= point.index) fenceIndex++;
    if (fenceIndex % 2 === 0) boundary = Math.max(boundary, point.index + point[0].length);
  }
  return upto.slice(0, boundary).trim();
}

function joinCoachSections(prefix, tail) {
  const first = String(prefix || '').trim(), last = String(tail || '').trim();
  if (!first || last.startsWith(first)) return last;
  return [first, last].filter(Boolean).join('\n\n');
}

function validContinuation(value) {
  return value && typeof value.parentAttemptId === 'string' && value.parentAttemptId.length > 0 && value.parentAttemptId.length <= 180 &&
    /^[a-f0-9]{64}$/.test(value.parentRenderSha256 || '') &&
    typeof value.prefix === 'string' && value.prefix.length <= 60_000 && value.prefix === finishedPrefix(value.prefix + '\n');
}

module.exports = { finishedPrefix, joinCoachSections, validContinuation };
