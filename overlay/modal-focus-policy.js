'use strict';

function pointInGameWindow(point, rect) {
  if (!point || !rect || ![point.x, point.y, rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return false;
  return rect.width > 0 && rect.height > 0 &&
    point.x >= rect.x && point.x < rect.x + rect.width &&
    point.y >= rect.y && point.y < rect.y + rect.height;
}

function canCloseToGame({ active, auxiliary, insideGrace, overlayFocused, observedOverlayFocus, verifiedGame }) {
  return active === true && observedOverlayFocus === true && !auxiliary && !insideGrace && !overlayFocused && verifiedGame === true;
}

module.exports = { pointInGameWindow, canCloseToGame };
