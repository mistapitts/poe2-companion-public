'use strict';

// The real Path of Building 2, with time to spare. Tests that use it check numbers. On a PC that is busy with other
// things, the limits that keep a player from waiting would end them early.
const { Pob2HeadlessEngine } = require('../../overlay/pob-engine');

class PatientPob2Engine extends Pob2HeadlessEngine {
  sendCommand(payload, timeoutMs = 0) {
    return super.sendCommand(payload, Math.max(timeoutMs, 180_000));
  }

  async ensureStarted() {
    let started = await super.ensureStarted();
    for (let i = 0; i < 2 && !started.ok && !started.cancelled && this.getAvailability().available; i += 1) started = await super.ensureStarted();
    return started;
  }
}

module.exports = { PatientPob2Engine };
