'use strict';

/** A PoB2 build. groups: [{ gems: ['Spark', ['Rapid Casting I', 1]], enabled }], items: { 'Weapon 1': text }. */
function buildXml({ level = 90, className = 'Sorceress', classId = 7, ascendancy = 'None', ascendancyId = 0, main = 1, groups = [{ gems: [['Spark', 18]] }], items = {}, jewels = {}, nodes = [], config = '' } = {}) {
  const itemRows = [];
  const add = (text) => itemRows.push(`<Item id="${itemRows.length + 1}">\n${text}\n</Item>`);
  const slots = Object.entries(items).map(([slot, text]) => `<Slot name="${slot}" itemId="${add(text)}"${/Charm|Flask/.test(slot) ? ' active="true"' : ''}/>`).join('');
  const sockets = Object.entries(jewels).map(([node, text]) => `<Socket nodeId="${node}" itemId="${add(text)}"/>`).join('');
  const skills = groups.map((g) => `<Skill enabled="${g.enabled !== false}" label="${g.label || ''}" mainActiveSkill="1"${g.attributes || ''}>${g.gems.map((gem) => {
    const [name, gemLevel = 1, gemEnabled = true] = [gem].flat();
    return `<Gem nameSpec="${name}" level="${gemLevel}" quality="0" enabled="${gemEnabled}" count="1" enableGlobal1="true" enableGlobal2="true"/>`;
  }).join('')}</Skill>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="${level}" targetVersion="0_1" className="${className}" ascendClassName="${ascendancy}" mainSocketGroup="${main}" characterLevelAutoMode="false"></Build>
<Skills activeSkillSet="1"><SkillSet id="1">${skills}</SkillSet></Skills>
<Tree activeSpec="1"><Spec title="Main" treeVersion="1_0" classId="${classId}" ascendClassId="${ascendancyId}" nodes="${nodes.join(',')}">${sockets ? `<Sockets>${sockets}</Sockets>` : ''}</Spec></Tree>
<Items activeItemSet="1">${itemRows.join('\n')}<ItemSet id="1">${slots}</ItemSet></Items>
<Config activeConfigSet="1"><ConfigSet id="1" title="Default">${config}</ConfigSet></Config>
</PathOfBuilding2>`;
}

module.exports = { buildXml };
