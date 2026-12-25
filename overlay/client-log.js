const fs = require('fs');
const { createHash, randomUUID } = require('crypto');
const path = require('path');
const EventEmitter = require('events');
const { CharacterTracker, PLAYER_CHAT_RE, isEnglishClient, isLoggedOut, readLevelUp, readLogMessage, readLogTime, readZone } = require('./client-log-lines');
const { parseVerisiumLine } = require('./verisium-tracker');

const DEFAULT_CLIENT_LOG_PATHS = [
  'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'D:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'E:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'F:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files (x86)\\Grinding Gear Games\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files\\Grinding Gear Games\\Path of Exile 2\\logs\\Client.txt',
  'D:\\Games\\Path of Exile 2\\logs\\Client.txt',
];

const WHISPER_FROM_RE = /^@From\s+(?:<[^>]+>\s+)?([^:\s/\\@]+?):\s*(.+)$/i;
const WHISPER_TO_RE = /^@To\s+(?:<[^>]+>\s+)?([^:\s/\\@]+?):\s*(.+)$/i;
const TRADE_TELEPORT_RE = /^:\s*You have entered [^\r\n]*Hideout\b/i;
const TRADE_WHISPER_RE = /I(?: would|['’]d) like to buy your (.+?)(?: (?:listed for|for my) ([^(\r\n]+?))?(?: in ([^(\r\n]+?))?(?:\s*\(stash tab "([^"]+)"; position: left (\d+), top (\d+)\))?\.?$/i;

// System & authentic NPC/Boss dialogue quest & permanent-buff detectors (strictly ignores player chat #, $, %, &, @)
const PASSIVE_BOOK_GRANT_RE = /^:\s*You have received\s+2\s+(?:Weapon Set\s+)?Passive Skill Points\.?$/i;

// Only combat quest zones where the +2 book drops directly (town turn-in books prompt the user to confirm so using a saved book in town never mischecks the wrong quest!)
const PASSIVE_BOOK_COMBAT_ZONE_TO_REWARD = {
  'hunting grounds': 'a1_crowbell_sp',
  'the hunting grounds': 'a1_crowbell_sp',
  'keth': 'a2_kabala_sp',
  'jungle ruins': 'a3_silverfist_sp',
  'aggorat': 'a3_sacrificial_sp',
  'trial of the ancestors': 'a4_hinekora_sp',
  'den of pleasure': 'a5_armando_sp',
  "oriana's dream": 'a6_oriana_sp',
  'nexus of nightmare': 'a6_the_beast_sp',
};

const MAX_ZONES_PER_LOGIN = 200;
const LOG_CHOICE_INTERVAL_MS = 10_000;
// Two installations may both have written lately. Without a running game only a clearly newer log is a reason to change.
const CLEARLY_NEWER_MS = 60_000;

// Canonical zone names in these rules are the names used by campaign_zones.json.
// These two legacy Client.txt aliases are retained for existing integrations.
const QUEST_ZONE_ALIASES = new Map([
  ['dreadnought vanguard', 'dreadnought'],
  ['black chambers', 'the black chambers'],
]);

const ACT1_CEMETERY_PREREQUISITES = [
  'The Riverbank', 'Clearfell', 'The Grelwood', 'The Red Vale', 'The Grim Tangle',
  'Mausoleum of the Praetor', 'Tomb of the Consort',
];
const ACT1_VILLAGE_PREREQUISITES = [
  ...ACT1_CEMETERY_PREREQUISITES, 'Cemetery of the Eternals', 'Hunting Grounds', 'Ogham Farmlands',
];
const ACT1_MANOR_PREREQUISITES = [...ACT1_VILLAGE_PREREQUISITES, 'Ogham Village', 'The Manor Ramparts'];

const ACT2_HALANI_PREREQUISITES = ['Vastiri Outskirts', 'Mawdun Quarry', 'Mawdun Mine', "Traitor's Passage"];
// The three ingredient branches can be completed in any order. Only use this
// combined chain once the rebuilt horn or a later progression gate proves all three.
const ACT2_HORN_PREREQUISITES = [
  ...ACT2_HALANI_PREREQUISITES, 'The Halani Gates',
  'Mastodon Badlands', 'The Bone Pits', 'Keth', 'The Lost City', 'Buried Shrines',
  'Valley of the Titans', 'The Titan Grotto',
];
const ACT2_DREADNOUGHT_PREREQUISITES = [...ACT2_HORN_PREREQUISITES, 'Deshar', 'Path of Mourning', 'The Spires of Deshar'];

const ACT3_MACHINARIUM_PREREQUISITES = ['Sandswept Marsh', 'Jungle Ruins', 'Infested Barrens', 'Chimeral Wetlands'];
const ACT3_WATERWAYS_PREREQUISITES = [...ACT3_MACHINARIUM_PREREQUISITES, "Jiquani's Machinarium", "Jiquani's Sanctum"];
const ACT3_KOPEC_PREREQUISITES = [...ACT3_WATERWAYS_PREREQUISITES, 'The Matlan Waterways', 'The Drowned City', 'Apex of Filth'];
const ACT3_CHAMBERS_PREREQUISITES = [...ACT3_KOPEC_PREREQUISITES, 'Temple of Kopec', 'Utzaal', 'Aggorat'];
const ACT5_MAIN_PATH = [
  'Oriath Harbour', 'The Hideaway', 'Slums of Theopolis', 'The Cisterns', 'Plaza of Patrons',
  'Eternal Pantheon', 'The Hallowed Tombs', 'Gardens of Cecilia', 'Fallen Estates',
  'Estate of the High Templar', 'The Undercroft', 'Cradle of the Nine', 'The Procession Hall',
  'Noble Terraces', 'Square of the Saviour',
];
const before = (chain, zone) => chain.slice(0, chain.indexOf(zone));
const ACT6_DREAM_PREREQUISITES = ['All That Remains', "Asala's Dream", "Doryani's Dream", "Tavakai's Dream"];
const ACT6_BEAST_PREREQUISITES = ['All That Remains', 'Corrupted Expanse', ...ACT6_DREAM_PREREQUISITES.slice(1), "Oriana's Dream", 'Domain of the Beast'];

// A source-backed fragment is deliberately short; the exact speaker, current
// canonical zone, and phase-specific record are what disambiguate it. A line
// during an encounter may confirm only the gates already behind the player.
function dialogueRule(speaker, fragment, allowedZones, completedZone, nextZone, completedPrerequisites, phase, source, optional = false) {
  return { speaker, fragment, allowedZones, completedZone, nextZone, completedPrerequisites, phase, source, optional,
    reason: phase === 'encounter' ? `Encounter dialogue confirms prior progression through ${completedZone}` : `Quest dialogue confirms ${completedZone}` };
}

const QUEST_DIALOGUE_RULES = [
  {
    re: /^(?:Jamanra,\s*the Risen King:\s*We will finish this,\s*but not today\.|Sekhema Asala:\s*(?:This is no natural sandstorm!.*|.*return to the caravan and entreat Zarka.*))/i,
    allowedZones: ['The Halani Gates'],
    completedZone: 'The Halani Gates',
    nextZone: 'Keth',
    reason: 'Jamanra retreated at The Halani Gates',
    phase: 'complete', completedPrerequisites: ACT2_HALANI_PREREQUISITES,
  },
  {
    re: /^(?:Count Geonor|The Hooded One):\s*(?:.*(?:the wolf is slain|Geonor is dead|Count is dead|travel east to the Vastiri|to the Vastiri Desert).*)/i,
    allowedZones: ['Ogham Manor'],
    completedZone: 'Ogham Manor',
    nextZone: 'Vastiri Outskirts',
    reason: 'Defeated Count Geonor in Ogham Manor',
    phase: 'complete', completedPrerequisites: ACT1_MANOR_PREREQUISITES,
  },
  {
    re: /^(?:Sekhema Asala|The Hooded One):\s*(?:.*(?:Jamanra is no more|Risen King has fallen|the Dreadnought is).*)/i,
    allowedZones: ['Dreadnought'],
    completedZone: 'Dreadnought',
    nextZone: 'Ziggurat Encampment',
    reason: 'Defeated Jamanra, the Abomination',
    phase: 'complete', completedPrerequisites: ACT2_DREADNOUGHT_PREREQUISITES,
  },
  {
    re: /^Doryani:\s*(?:.*(?:I yield|Stay your hand|enough,\s*exile).*)/i,
    allowedZones: ['The Black Chambers'],
    completedZone: 'The Black Chambers',
    nextZone: 'Kingsmarch',
    reason: 'Defeated Doryani in The Black Chambers',
    phase: 'complete', completedPrerequisites: ACT3_CHAMBERS_PREREQUISITES,
  },

  // Act 1: Tree of Souls / Cemetery keys / Ogham progression. Current PoE2DB
  // Text Audio IDs provide the phase; the zone gates follow the campaign KB.
  dialogueRule('Una', /\bstab them into\b/i, ['The Grelwood'], 'The Red Vale', 'The Grelwood',
    ['The Riverbank', 'Clearfell'], 'complete', 'https://poe2db.tw/us/Una#The-Tree-of-Souls'),
  dialogueRule('Una', /\bthe way is open\b/i, ['The Grelwood'], 'The Grelwood', 'The Grim Tangle',
    ['The Riverbank', 'Clearfell', 'The Red Vale'], 'complete', 'https://poe2db.tw/us/Una — Fey Spirits'),
  dialogueRule('Lachlann of Endless Lament', /^My rage burns[!.]?$/i, ['Cemetery of the Eternals'], 'Tomb of the Consort', 'Cemetery of the Eternals',
    ACT1_CEMETERY_PREREQUISITES.filter(name => name !== 'Tomb of the Consort'), 'encounter', 'https://poe2db.tw/us/Lachlann_of_Endless_Lament — LachlannSlamRandom'),
  dialogueRule('Lachlann of Endless Lament', /^Together[.…\s]+at last[!.…]*$/i, ['Cemetery of the Eternals'], 'Cemetery of the Eternals', 'Hunting Grounds',
    ACT1_CEMETERY_PREREQUISITES, 'complete', 'https://poe2db.tw/us/Lachlann_of_Endless_Lament — BitterGuyDeath'),
  dialogueRule('Una', /^You found the ring[!.]/i, ['Clearfell Encampment'], 'Cemetery of the Eternals', 'Hunting Grounds',
    ACT1_CEMETERY_PREREQUISITES, 'complete', 'https://poe2db.tw/us/Una — Count Lachlann’s Ring'),
  dialogueRule('The Executioner', /^Justice will be served[!.]?$/i, ['Ogham Village'], 'Ogham Farmlands', 'Ogham Village',
    ACT1_VILLAGE_PREREQUISITES.filter(name => name !== 'Ogham Farmlands'), 'encounter', 'https://poe2db.tw/us/The_Executioner — Executioner_ChargedSlam_4'),
  dialogueRule('Leitis', /\bClearfell is safe\b/i, ['Ogham Village'], 'Ogham Village', 'The Manor Ramparts',
    ACT1_VILLAGE_PREREQUISITES, 'complete', 'https://poe2db.tw/us/Leitis — Return to Clearfell'),
  dialogueRule('Count Geonor', /^Ogham is mine[!.]?$/i, ['Ogham Manor'], 'The Manor Ramparts', 'Ogham Manor',
    ACT1_MANOR_PREREQUISITES.filter(name => name !== 'The Manor Ramparts'), 'encounter', 'https://poe2db.tw/us/Count_Geonor — Count_Skill_AttackLine_2'),
  dialogueRule('The Hooded One', /\breturn to Clearfell\b/i, ['Ogham Manor'], 'Ogham Manor', 'Vastiri Outskirts',
    ACT1_MANOR_PREREQUISITES, 'complete', 'https://poe2db.tw/us/The_Hooded_One — HoodedOneGeonorDeathSequenceFifth'),

  // Act 2: the three horn ingredients are independent before their convergence.
  dialogueRule('Risu, Faridun Defector', /\bShe['’]s coming\b/i, ['Mawdun Mine'], 'Mawdun Quarry', 'Mawdun Mine',
    ['Vastiri Outskirts'], 'encounter', 'https://poe2db.tw/us/Risu%2C_Faridun_Defector — RisuA2WildBossShout_2'),
  dialogueRule('Risu, Faridun Defector', /\bWinds praise you\b/i, ['Mawdun Mine'], 'Mawdun Mine', "Traitor's Passage",
    ['Vastiri Outskirts', 'Mawdun Quarry'], 'complete', 'https://poe2db.tw/us/Risu%2C_Faridun_Defector — RisuA2WildUnlockCage'),
  dialogueRule('Jamanra, the Risen King', /^Face oblivion[!.]?$/i, ['The Halani Gates'], "Traitor's Passage", 'The Halani Gates',
    before(ACT2_HALANI_PREREQUISITES, "Traitor's Passage"), 'encounter', 'https://poe2db.tw/us/Jamanra%2C_the_Risen_King — FaridunKingG2_3AttackOneRandom'),
  dialogueRule('Azarian, the Forsaken Son', /\bSins of the mother\b/i, ['Buried Shrines'], 'The Lost City', 'Buried Shrines',
    [...ACT2_HALANI_PREREQUISITES, 'The Halani Gates', 'Keth'], 'encounter', 'https://poe2db.tw/us/Azarian%2C_the_Forsaken_Son — ForsakenSonSinsOfTheMother'),
  dialogueRule('Zarka', /\bwe have everything\b/i, ['The Ardura Caravan'], 'The Titan Grotto', 'Deshar',
    ACT2_HORN_PREREQUISITES.filter(name => name !== 'The Titan Grotto'), 'complete', 'https://poe2db.tw/us/Zarka — The Recreated Horn'),
  dialogueRule('Jamanra, the Abomination', /\bthis ends here\b/i, ['Dreadnought'], 'The Spires of Deshar', 'Dreadnought',
    ACT2_DREADNOUGHT_PREREQUISITES.filter(name => name !== 'The Spires of Deshar'), 'encounter', 'https://poe2db.tw/us/Jamanra%2C_the_Abomination — PerennialKing_Dreadnought_Intro_ThisEnds_Random'),
  dialogueRule('Sekhema Asala', /\breturns to his grave\b/i, ['Dreadnought'], 'Dreadnought', 'Ziggurat Encampment',
    ACT2_DREADNOUGHT_PREREQUISITES, 'complete', 'https://poe2db.tw/us/Sekhema_Asala — AsalaA2SpeechOne'),

  // Act 3: confirming the passage through a zone does not claim its optional
  // boss reward. The soul core and the historical temple are distinct gates.
  dialogueRule('BlackJaw', /^You dare disturb me[!.?]?$/i, ["Jiquani's Machinarium"], 'Chimeral Wetlands', "Jiquani's Machinarium",
    ACT3_MACHINARIUM_PREREQUISITES.filter(name => name !== 'Chimeral Wetlands'), 'encounter', 'https://poe2db.tw/us/BlackJaw — BlackJaw_EmergeRandom'),
  dialogueRule('Alva', /\b(?:largest Soul Core|giant construct)\b/i, ["Jiquani's Sanctum"], "Jiquani's Machinarium", "Jiquani's Sanctum",
    ACT3_MACHINARIUM_PREREQUISITES, 'encounter', 'https://poe2db.tw/Alva — Alva_G3_Machinarium_2_Out_Loud / Boss_Exclamation'),
  dialogueRule('Alva', /\bGood job with that construct\b/i, ['Jungle Ruins'], "Jiquani's Sanctum", 'The Matlan Waterways',
    [...ACT3_MACHINARIUM_PREREQUISITES, "Jiquani's Machinarium"], 'complete', 'https://poe2db.tw/Alva — Large Soul Core'),
  dialogueRule('Ketzuli, High Priest of the Sun', /\bXibaqua['’]s embrace\b/i, ['Temple of Kopec'], 'Apex of Filth', 'Temple of Kopec',
    ACT3_KOPEC_PREREQUISITES.filter(name => name !== 'Apex of Filth'), 'encounter', 'https://poe2db.tw/us/Ketzuli%2C_High_Priest_of_the_Sun — SunWorshipper_CrissCross_5'),
  dialogueRule('Ketzuli, High Priest of the Sun', /^The light shall[.…\s]+remain[!.…]*$/i, ['Temple of Kopec'], 'Temple of Kopec', 'Ziggurat Encampment',
    ACT3_KOPEC_PREREQUISITES, 'complete', 'https://poe2db.tw/us/Ketzuli%2C_High_Priest_of_the_Sun — SunWorshipper_Death_3'),
  dialogueRule('Alva', /^The platform! It['’]s rising[!]/i, ['Temple of Kopec'], 'Temple of Kopec', 'Ziggurat Encampment',
    ACT3_KOPEC_PREREQUISITES, 'complete', 'https://poe2db.tw/Alva — Alva_G3_SunGod_TimeChamber_Six'),
  dialogueRule('Alva', /^Stop it! Why are you fighting[?!]/i, ['The Black Chambers'], 'Aggorat', 'The Black Chambers',
    ACT3_CHAMBERS_PREREQUISITES.filter(name => name !== 'Aggorat'), 'encounter', 'https://poe2db.tw/Alva — Alva_G3_Sanctum_two'),

  // Act 4: each independent island contributes only its own proven steps.
  dialogueRule('Krutog, Lord of Kin', /\bbring sulphite\b/i, ['Volcanic Warrens'], 'Isle of Kin', 'Volcanic Warrens',
    [], 'encounter', 'https://poe2db.tw/us/Krutog%2C_Lord_of_Kin — GoblinGiantBossApproachRandom'),
  dialogueRule('Matiki', /\bmy thanks to you\b/i, ['Volcanic Warrens'], 'Volcanic Warrens', 'Kingsmarch',
    ['Isle of Kin'], 'complete', 'https://poe2db.tw/us/Matiki — Matiki_Wild_Krutog_Thanks'),
  dialogueRule('Diamora, the Song of Death', /\bAnother weak suitor\b/i, ['Singing Caverns'], 'Whakapanu Island', 'Singing Caverns',
    [], 'encounter', 'https://poe2db.tw/us/Diamora%2C_the_Song_of_Death — SirenBoss_Standalone_Emerge_Random', true),
  dialogueRule('Diamora, the Song of Death', /\bso much more\b/i, ['Singing Caverns'], 'Singing Caverns', 'Kingsmarch',
    ['Whakapanu Island'], 'complete', 'https://poe2db.tw/us/Diamora%2C_the_Song_of_Death — SirenBoss_Death_01', true),
  dialogueRule('The Prisoner', /^You traitor[.…\s]+Where are you[?!]*$/i, ['Solitary Confinement'], 'Abandoned Prison', 'Solitary Confinement',
    [], 'encounter', 'https://poe2db.tw/us/The_Prisoner — PrisonerBoss_Emerge_Random'),
  dialogueRule('Matiki', /\bkilled the unkillable\b/i, ['Solitary Confinement'], 'Solitary Confinement', 'Kingsmarch',
    ['Abandoned Prison'], 'complete', 'https://poe2db.tw/us/Matiki — Matiki_Wild_Prison_OpenCage_Random'),
  dialogueRule('Benedictus, First Herald of Utopia', /\b(?:way of Hope|Utopia awaits)\b/i, ['The Excavation'], 'Arastas', 'The Excavation',
    [], 'encounter', 'https://poe2db.tw/us/Benedictus%2C_First_Herald_of_Utopia — TwilightOverlordBoss_PillarSlam_Random / _5'),
  dialogueRule('Tavakai', /\breforge this Weapon\b/i, ['The Excavation'], 'The Excavation', 'Ngakanu',
    ['Arastas'], 'complete', 'https://poe2db.tw/us/Tavakai — Tavakai_Wild_ReforgeWeapon'),
  dialogueRule('The Hooded One', /\bover, Tavakai\b/i, ['Heart of the Tribe'], 'Heart of the Tribe', 'Kingsmarch',
    ['Arastas', 'The Excavation', 'Ngakanu'], 'complete', 'https://poe2db.tw/us/The_Hooded_One — SinA4_Wild_AfterTavakaiFight_One'),

  // Act 5: optional arenas, crypts and reward bosses are absent from this main
  // path. A boss's combat line proves earlier progression only.
  dialogueRule('Phanos, Last Disciple of Auria', /^Another intruder[!.]?$/i, ['Eternal Pantheon'], 'Plaza of Patrons', 'Eternal Pantheon',
    before(ACT5_MAIN_PATH, 'Plaza of Patrons'), 'encounter', 'https://poe2db.tw/us/Phanos%2C_Last_Disciple_of_Auria — Phanos_FallenGodBoss_Emerge'),
  dialogueRule('Cedrus', /\bThis complicates matters\b/i, ['Fallen Estates'], 'Gardens of Cecilia', 'Fallen Estates',
    before(ACT5_MAIN_PATH, 'Gardens of Cecilia'), 'encounter', 'https://poe2db.tw/Cedrus — Another Way In'),
  dialogueRule('Elwynian', /\byou woke him up\b/i, ['Estate of the High Templar'], 'Fallen Estates', 'Estate of the High Templar',
    before(ACT5_MAIN_PATH, 'Fallen Estates'), 'encounter', 'https://poe2db.tw/us/Elwynian — Elwynian_EstatePlacedAllBustsSiroWake'),
  dialogueRule('Cedrus', /\bthe Cradle[.…\s]+it['’]s been a while\b/i, ['Cradle of the Nine'], 'The Undercroft', 'Cradle of the Nine',
    before(ACT5_MAIN_PATH, 'The Undercroft'), 'encounter', 'https://poe2db.tw/Cedrus — Cedrus_OnWhatIsTheCradle_A1_Wild'),
  dialogueRule('Nero, Pontifex of Utopia', /\bWitness the chosen Saviour\b/i, ['The Procession Hall'], 'Cradle of the Nine', 'The Procession Hall',
    before(ACT5_MAIN_PATH, 'Cradle of the Nine'), 'encounter', 'https://poe2db.tw/us/NPCs — Nero_Sermon_1/2'),
  dialogueRule('Cedrus', /\bdrop that bloody thing\b/i, ['Noble Terraces'], 'The Procession Hall', 'Noble Terraces',
    before(ACT5_MAIN_PATH, 'The Procession Hall'), 'encounter', 'https://poe2db.tw/Cedrus — Cedrus_SummonNobleTerracesGate'),
  dialogueRule('Cedrus', /\bTime to join our allies\b/i, ['Noble Terraces'], 'Noble Terraces', 'Square of the Saviour',
    before(ACT5_MAIN_PATH, 'Noble Terraces'), 'complete', 'https://poe2db.tw/Cedrus — Cedrus_AfterSeaGate'),
  dialogueRule('Elwynian', /\bWe['’]re here to do our part\b/i, ['Square of the Saviour'], 'Noble Terraces', 'Square of the Saviour',
    before(ACT5_MAIN_PATH, 'Noble Terraces'), 'encounter', 'https://poe2db.tw/us/Elwynian — Elwynian_SquareOfTheSaviour_A1'),
  dialogueRule('Lumerius, the Saviour', /\bThis is my birthright\b/i, ['Square of the Saviour'], 'Noble Terraces', 'Square of the Saviour',
    before(ACT5_MAIN_PATH, 'Noble Terraces'), 'encounter', 'https://poe2db.tw/us/Lumerius — LumeriusBoss_Phase1_BannerSlam_Random'),
  dialogueRule('Lumerius, the Saviour', /\bI have failed you[.…\s]+mother\b/i, ['Square of the Saviour'], 'Square of the Saviour', 'All That Remains',
    before(ACT5_MAIN_PATH, 'Square of the Saviour'), 'complete', 'https://poe2db.tw/us/Lumerius — LumeriusBoss_Phase2_Death_1'),
  // Also independently observed in a published 1.0 log study on December 13.
  dialogueRule('The Countess', /\bRELEASE THE BEAST\b/i, ['Square of the Saviour'], 'Square of the Saviour', 'All That Remains',
    before(ACT5_MAIN_PATH, 'Square of the Saviour'), 'complete', 'https://poe2db.tw/us/Lumerius — LumeriusDefeated_5_Oriana'),
  dialogueRule('Elwynian', /\bnot tell Cedrus about\b/i, ['Blighted Crypt'], 'Blighted Crypt', 'The Hallowed Tombs',
    [], 'complete', 'https://poe2db.tw/us/Elwynian — Elwynian_OnBlightDestroyed_D1_Wild', true),

  // Act 6: no individual dream establishes completion of either other dream.
  // These wild dialogue records were observed in the published 1.0 log study:
  // https://github.com/S-Borkowski/ExilePact2/blob/main/docs/quest-tracker/quest-tracker-research.md#acts-5-and-6-on-client-100
  // These lines instruct the player to open a cocoon. They prove no rescue.
  ...[["Asala's Dream", /\bfree her\b/i], ["Doryani's Dream", /\buntether him\b/i],
    ["Tavakai's Dream", /\bfree him\b/i]].map(([zone, fragment]) => ({
    ...dialogueRule('The Hooded One', fragment, [zone], 'All That Remains', zone, [],
      'encounter', 'https://poe2db.tw/The_Hooded_One — Act 6 cocoon instructions'),
    reason: 'Open the cocoon and speak to the rescued ally.', cocoonPending: true,
  })),
  dialogueRule('The Hooded One', /\bFace her nightmare\b/i, ['Corrupted Expanse'], 'Corrupted Expanse', "Oriana's Dream",
    ACT6_DREAM_PREREQUISITES, 'complete', 'https://poe2db.tw/The_Hooded_One — Mentor_A6_OrianaDreamEntrance2_D1_Wild'),
  dialogueRule('The Hooded One', /\bwhat cost, Oriana\b/i, ["Oriana's Dream"], "Oriana's Dream", 'Domain of the Beast',
    ['All That Remains', 'Corrupted Expanse', ...ACT6_DREAM_PREREQUISITES.slice(1)], 'complete', 'https://poe2db.tw/The_Hooded_One — Mentor_A6_AfterOrianaFight_C1_Wild'),
  dialogueRule('The Hooded One', /\bresist us\b/i, ['Nexus of Nightmare'], 'Domain of the Beast', 'Nexus of Nightmare',
    before(ACT6_BEAST_PREREQUISITES, 'Domain of the Beast'), 'encounter', 'https://poe2db.tw/The_Hooded_One — Mentor_A6_BeastPreFight_A1_Wild'),
  dialogueRule('The Hooded One', /\bat last[.…\s]+it is done\b/i, ['Nexus of Nightmare'], 'Nexus of Nightmare', 'The Ziggurat Refuge',
    ACT6_BEAST_PREREQUISITES, 'complete', 'https://poe2db.tw/The_Hooded_One — HoodedMentor_GV_Beast'),
  dialogueRule('Doryani', /\bthrough his sacrifice\b/i, ['Nexus of Nightmare'], 'Nexus of Nightmare', 'The Ziggurat Refuge',
    ACT6_BEAST_PREREQUISITES, 'complete', 'https://poe2db.tw/Doryani — Doryani_Prologue_OverBlack'),
];

function parseQuestAndBuffEventLine(line, currentZone = '') {
  const payload = readLogMessage(line);
  if (!payload || PLAYER_CHAT_RE.test(payload)) return null;

  const zKey = String(currentZone || '').trim().toLowerCase();

  if (PASSIVE_BOOK_GRANT_RE.test(payload)) {
    const rewardId = PASSIVE_BOOK_COMBAT_ZONE_TO_REWARD[zKey] || null;
    if (rewardId) {
      return {
        kind: 'reward',
        rewardId,
        zone: currentZone || '',
        label: '+2 Weapon Set Passive Skill Points',
      };
    }
    return {
      kind: 'reward-prompt',
      zone: currentZone || '',
      label: '+2 Weapon Set Passive Skill Points',
    };
  }

  // Authentic NPC/Boss dialogue never starts with ':'
  if (payload.startsWith(':')) return null;
  const zoneKey = QUEST_ZONE_ALIASES.get(zKey) || zKey;
  const separator = payload.indexOf(':');
  if (separator < 1) return null;
  const speaker = payload.slice(0, separator).trim();
  const dialogue = payload.slice(separator + 1).trim();
  for (const rule of QUEST_DIALOGUE_RULES) {
    if (!rule.allowedZones.some(zone => zone.toLowerCase() === zoneKey)) continue;
    const speakerMatches = speaker === rule.speaker ||
      (rule.speaker === 'BlackJaw' && /^Blackjaw(?:, the Remnant)?$/i.test(speaker)) ||
      (rule.speaker === 'Diamora, the Song of Death' && /^Diamora, (?:the )?Song of Death$/i.test(speaker));
    const matches = rule.re ? rule.re.test(payload) : speakerMatches && rule.fragment.test(dialogue);
    if (matches) {
      return {
        kind: rule.cocoonPending ? 'encounter' : 'quest-complete',
        ...(rule.cocoonPending ? { cocoonPending: true } : {}),
        completedZone: rule.completedZone,
        nextZone: rule.nextZone,
        completedPrerequisites: [...rule.completedPrerequisites],
        phase: rule.phase,
        optional: Boolean(rule.optional),
        zone: currentZone || rule.completedZone,
        reason: rule.reason,
        speaker,
      };
    }
  }
  return null;
}

/** When a log was last written to, or 0 when there is no such file. */
function lastWrittenAt(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat.mtimeMs : 0;
  } catch {
    return 0;
  }
}

const logPathOf = (exePath) => path.join(path.dirname(exePath), 'logs', 'Client.txt');

/** The log the player chose, also when they chose the folder it is in, or null. */
function findCustomLogPath(customPath) {
  // "Copy as path" in Windows adds quotes, and some enter the game's program instead of its folder.
  const entered = String(customPath || '').trim().replace(/^"(.*)"$/, '$1');
  if (!entered) return null;
  const place = /\.exe$/i.test(entered) ? path.dirname(entered) : entered;
  return [place, path.join(place, 'Client.txt'), path.join(place, 'logs', 'Client.txt')].find(lastWrittenAt) || null;
}

function findClientLogPath(customPath = '', runningExePath = '', usualPaths = DEFAULT_CLIENT_LOG_PATHS) {
  const custom = findCustomLogPath(customPath);
  if (custom) return custom;
  if (runningExePath) {
    const fromProc = logPathOf(runningExePath);
    if (lastWrittenAt(fromProc)) return fromProc;
  }
  // Another installation may be there that is no longer played.
  return usualPaths.filter(lastWrittenAt).sort((a, b) => lastWrittenAt(b) - lastWrittenAt(a))[0] || null;
}

const parseZoneFromLine = (line) => readZone(readLogMessage(line)) || null;
const parseCharacterLevelLine = (line) => readLevelUp(readLogMessage(line));

function parseWhisperLine(line) {
  const payload = readLogMessage(line);
  if (!payload) return null;
  const m = payload.match(WHISPER_FROM_RE);
  if (!m) return null;
  const sender = m[1].trim();
  if (!sender || sender.length > 32 || /[\r\n\s/\\]/.test(sender)) return null;
  const message = m[2].trim();
  const tradeMatch = message.match(TRADE_WHISPER_RE);
  return {
    sender,
    message,
    isTrade: Boolean(tradeMatch),
    item: tradeMatch ? tradeMatch[1].trim() : null,
    price: tradeMatch && tradeMatch[2] ? tradeMatch[2].trim() : null,
    league: tradeMatch && tradeMatch[3] ? tradeMatch[3].trim() : null,
    stashTab: tradeMatch && tradeMatch[4] ? tradeMatch[4].trim() : null,
    stashPos: tradeMatch && tradeMatch[5] ? { left: Number(tradeMatch[5]), top: Number(tradeMatch[6]) } : null,
    timestamp: new Date().toISOString(),
  };
}

function parseOutgoingTradeActionLine(line) {
  const payload = readLogMessage(line);
  if (!payload) return null;
  const toMatch = payload.match(WHISPER_TO_RE);
  if (toMatch) {
    const msg = toMatch[2].trim();
    if (TRADE_WHISPER_RE.test(msg) || /would like to buy/i.test(msg)) {
      return { type: 'whisper-sent', target: toMatch[1].trim(), message: msg };
    }
  }
  if (TRADE_TELEPORT_RE.test(payload)) {
    return { type: 'hideout-teleport', line: payload };
  }
  return null;
}

const connecting = (message) => /^(?:\[[^\]]+\]\s*)?(?:Async )?Connecting to /i.test(message);
const connected = (message) => /^(?:\[[^\]]+\]\s*)?Connected to /i.test(message);

class ClientLogWatcher extends EventEmitter {
  /**
   * `lastCharacter()` and `isOwnCharacter(name)` help to tell the player from others; see CharacterTracker.
   * `collectedRewards(name)` lists the ids of the rewards a character is known to have.
   */
  constructor(customPath = '', getRunningExeFn = null, { lastCharacter = () => '', isOwnCharacter = () => false, collectedRewards = () => [] } = {}) {
    super();
    this.customPath = customPath;
    this.getRunningExeFn = getRunningExeFn;
    this._lastCharacter = lastCharacter;
    this._isOwnCharacter = isOwnCharacter;
    this._collectedRewards = collectedRewards;
    this.filePath = null;
    this._lastFilePath = null;
    this.offset = 0;
    this.timer = null;
    this._generation = 0;
    this._polling = null;
    this._logChosenAt = Date.now();
    this._forgetSession();
  }

  // { name, className, level }, or null while the log does not say who is playing.
  get character() {
    return this._player.character;
  }

  get guideSession() {
    return this._sessionKey(this._boundary);
  }

  get waitingForLog() {
    return Boolean(this._isTailMissing || this._interrupted || !this.filePath);
  }

  get guideVisits() {
    return this._visits.slice();
  }

  get guideVisitOffset() {
    return this._visits.at(-1)?.offset;
  }

  matchesGuideSession(session) {
    if (!session) return false;
    return [this._boundary, this._connectedBoundary].some((boundary) => {
      const key = this._sessionKey(boundary);
      // RC20 stored only the file identity and login offset (zero before any login marker).
      return key && (session === key || session === key.slice(0, key.lastIndexOf('/'))
        || (!boundary.login && session === key.split('/').slice(0, 3).join('/') + '/0'));
    });
  }

  _sessionKey(boundary) {
    const file = this._fileIdentity;
    if (!file || !boundary) return '';
    const { end, hash } = boundary;
    // A short file's header keeps growing. Only include bytes that already
    // existed at the boundary so ordinary appends cannot change the key.
    const head = Buffer.from(file.head, 'base64').subarray(0, end);
    const fingerprint = createHash('sha256').update(head).update(hash).digest('hex');
    return [file.dev, file.ino, file.birthtimeMs, end, fingerprint].join('/');
  }

  _lineBoundary(bytes, end, message) {
    return { end, length: bytes.length, hash: createHash('sha256').update(bytes).digest('hex'),
      login: isLoggedOut(message), connecting: connecting(message) };
  }

  get completeOffset() {
    return this.offset - (this._lineRemainder?.length || 0);
  }

  // Recover only the boundary, never old level-ups or rewards. Walk backwards
  // in blocks, retaining the split line, even when the entire tail is chat.
  _findBoundary(fd, end) {
    let suffix = Buffer.alloc(0);
    let completion;
    while (end > 0) {
      const start = Math.max(0, end - 65536);
      const block = Buffer.alloc(end - start);
      if (fs.readSync(fd, block, 0, block.length, start) !== block.length) throw new Error('Short log read');
      const data = Buffer.concat([block, suffix]);
      let right = data.length;
      while (right > 0) {
        const left = right > 1 ? data.lastIndexOf(10, right - 2) + 1 : 0;
        if (!left && start) break;
        const message = readLogMessage(data.toString('utf8', left, right - 1).trimEnd()) || '';
        if (!left || isLoggedOut(message)) {
          const boundary = this._lineBoundary(data.subarray(left, right), start + right, message);
          if (completion) return connecting(message) ? { ...boundary, completion } : completion;
          if (!connected(message) || !left) return boundary;
          completion = boundary;
        } else if (completion && (readZone(message) || readLevelUp(message))) return completion;
        right = left;
      }
      suffix = data.subarray(0, right);
      end = start;
    }
  }

  _forgetSession() {
    this._interrupted = false;
    this._player = new CharacterTracker({ lastKnown: this._lastCharacter(), isOwn: this._isOwnCharacter });
    this.currentZone = '';
    this._boundary = null;
    this._connectedBoundary = null;
    this._loginSince = ''; // when this login began, or how far back it is known
    this._lastTime = '';
    this._levelsSeen = []; // level-ups that listeners have not heard of yet
    this._forgetLogin();
  }

  // What was logged since the last login all belongs to one character: the one the log names in the end.
  _forgetLogin() {
    this.currentAreaId = '';
    this._pendingAreaId = '';
    this._rewards = [];
    this._rewardedName = '';
    this._zones = [];
    this._visits = [];
    this._usedBooks = new Set(); // reward ids of the zones in which a +2 book was used
    this._leftBooks = new Set(); // and of those that were left without using one
  }

  /** `zone` is where the player went, `from` where they were. */
  _noteZone(zone, from, offset) {
    // A click belongs to a particular visit. Byte offsets survive a restart
    // and distinguish a return trip from the original entry in this login.
    if (zone !== from) {
      this._visits.push({ zone, offset, at: Date.parse(this._lastTime) || 0 });
      if (this._visits.length > MAX_ZONES_PER_LOGIN) this._visits.shift();
    }
    // In the order of the latest visit, like the saved ones: the guide follows the zone that was visited last.
    this._zones = [...this._zones.filter((visited) => visited !== zone), zone].slice(-MAX_ZONES_PER_LOGIN);
    const bookLeft = zone !== from && PASSIVE_BOOK_COMBAT_ZONE_TO_REWARD[from.toLowerCase()];
    if (bookLeft && !this._usedBooks.has(bookLeft)) this._leftBooks.add(bookLeft);
  }

  /**
   * All +2 books log the same words. A book that is used in the zone of another one, while an earlier one may still be
   * in the bags, could be either.
   */
  _checkBook(event, initial) {
    if (event?.kind !== 'reward') return event;
    const { rewardId, ...rest } = event;
    const name = this.character?.name || '';
    const collected = this._collectedRewards(name, this._levelsSeen.filter(level => level.name === name), initial) || [];
    const mayBeEarlier = [...this._leftBooks].some((id) => id !== rewardId && !collected.includes(id));
    if (mayBeEarlier || collected.includes(rewardId) || this._usedBooks.has(rewardId)) return { ...rest, kind: 'reward-prompt' };
    this._usedBooks.add(rewardId);
    this._leftBooks.delete(rewardId);
    return event;
  }

  _useFile(filePath) {
    if (filePath !== this.filePath) {
      if (!filePath && this._fileIdentity) this._lastLog = { ...this._fileIdentity, path: this.filePath, offset: this.offset };
      this._forgetSession();
      this._isToldEnglish = true;
      this.offset = 0;
      this._fileIdentity = null;
      this._isTailMissing = false;
      this._resetStreamBuffer();
    }
    this.filePath = filePath;
    if (!filePath) return;
    // Another log belongs to another installation, so even the last known character does not apply to it.
    if (this._lastFilePath && this._lastFilePath !== filePath) this.emit('character-reset', { path: filePath, reason: 'path-changed' });
    this._lastFilePath = filePath;
  }

  async _getRunningExe() {
    if (typeof this.getRunningExeFn !== 'function') return '';
    try {
      return (await this.getRunningExeFn()) || '';
    } catch {
      return '';
    }
  }

  async _resolveFilePath() {
    this._logChosenAt = Date.now();
    return findClientLogPath(this.customPath, await this._getRunningExe());
  }

  _readFileHeaderFromFd(fd, size) {
    const len = Math.min(256, Math.max(0, Number(size || 0)));
    if (!len) return '';
    const buf = Buffer.alloc(len);
    if (fs.readSync(fd, buf, 0, len, 0) !== len) throw new Error('Short log read');
    return buf.toString('base64');
  }

  _readFileHeaderFingerprint(filePath, size) {
    try {
      const len = Math.min(256, Math.max(0, Number(size || 0)));
      if (!len) return '';
      const fd = fs.openSync(filePath, 'r');
      try {
        return this._readFileHeaderFromFd(fd, size);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return '';
    }
  }

  _headersDiverged(prevHeadB64, nextHeadB64) {
    if (!prevHeadB64 || !nextHeadB64) return false;
    try {
      const a = Buffer.from(prevHeadB64, 'base64');
      const b = Buffer.from(nextHeadB64, 'base64');
      const common = Math.min(a.length, b.length);
      if (common <= 0) return false;
      return !a.subarray(0, common).equals(b.subarray(0, common));
    } catch {
      return prevHeadB64 !== nextHeadB64;
    }
  }

  _isDifferentFileIdentity(prevId, stat, curHead) {
    if (!prevId) return false;
    if (prevId.ino && stat?.ino && stat.ino !== prevId.ino) return true;
    if (prevId.dev && stat?.dev && stat.dev !== prevId.dev) return true;
    const nextBirth = Math.round(stat?.birthtimeMs || 0);
    if (prevId.birthtimeMs && nextBirth && Math.abs(nextBirth - prevId.birthtimeMs) > 1000) return true;
    if (this._headersDiverged(prevId.head, curHead)) return true;
    return false;
  }

  // A listing may open between file rotation and the first poll of the new file.
  markTradeBoundary() {
    const opened = Date.now();
    let stat;
    try { stat = fs.statSync(this.filePath); } catch {
      this._tradeBoundary = { ...this._lastLog, path: this.filePath || this._lastFilePath, opened, missing: true };
      return { opened };
    }
    this._tradeBoundary = { path: this.filePath, ino: stat.ino, dev: stat.dev, birthtimeMs: stat.birthtimeMs,
      head: this._readFileHeaderFingerprint(this.filePath, stat.size), offset: stat.size, opened };
    return { session: this.guideSession, streamId: this.streamId, offset: stat.size };
  }

  _resetStreamBuffer() {
    this._lineRemainder = null;
  }

  _feedBuffer(buf, initial = false, unnamedReason = '') {
    // Keep bytes until a newline arrives. A malformed UTF-8 sequence can decode to
    // a different byte length, so decoded text cannot locate a session boundary.
    const combined = this._lineRemainder ? Buffer.concat([this._lineRemainder, buf]) : buf;
    const end = combined.lastIndexOf(10) + 1;
    this._lineRemainder = end < combined.length ? Buffer.from(combined.subarray(end)) : null;
    if (end || unnamedReason) this._parseChunk(combined.subarray(0, end), initial, unnamedReason, this.offset - combined.length);
  }

  _readTailAndParse(filePath, unnamedReason = 'startup-unverified') {
    let fd;
    try {
      fd = fs.openSync(filePath, 'r');
      const stat = fs.fstatSync(fd);
      this._loadTail(fd, stat, this._readFileHeaderFromFd(fd, stat.size), unnamedReason);
    } catch {
      const firstFailure = !this._isTailMissing;
      this._isTailMissing = true;
      if (firstFailure && unnamedReason) this.emit('character-reset', { path: filePath, reason: unnamedReason, initial: true });
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  _loadTail(fd, stat, head, reason) {
    const start = Math.max(0, stat.size - 524288);
    let boundary;
    let tail = Buffer.alloc(stat.size - start);
    if (fs.readSync(fd, tail, 0, tail.length, start) !== tail.length) throw new Error('Short log read');
    if (start) {
      const newline = tail.indexOf(10);
      if (newline >= 0) tail = tail.subarray(newline + 1);
      if (!tail.toString().split('\n').slice(0, -1).some((line) => {
        const message = readLogMessage(line.trimEnd()) || '';
        return isLoggedOut(message) && !connected(message);
      })) {
        boundary = this._findBoundary(fd, stat.size - tail.length);
      }
    }
    // Commit the replacement only after all reads succeeded.
    if (reason === 'replaced' || reason === 'truncated') this._forgetSession();
    if (boundary) {
      this._boundary = boundary;
      this._connectedBoundary = boundary.completion;
    }
    // Offsets stay comparable across reconnects until the file is reopened,
    // truncated or replaced, even if the next login was buffered at click time.
    this.streamId = randomUUID();
    this._fileIdentity = { ino: stat.ino || 0, dev: stat.dev || 0, birthtimeMs: Math.round(stat.birthtimeMs || 0), head };
    this.offset = stat.size;
    this._isTailMissing = false;
    this._resetStreamBuffer();
    const click = this._tradeBoundary;
    const rotated = reason === 'replaced' || reason === 'truncated'
      || (reason === 'discovered-unverified' && click?.path === this.filePath);
    // A click can already refer to this file even though the previous
    // poll was on the old one. Keep its boundary for split lines too.
    const same = click && !this._isDifferentFileIdentity(click, stat, head) && stat.size >= click.offset;
    const copied = click?.head && click.path === this.filePath && stat.size >= click.offset && !this._headersDiverged(click.head, head);
    this._tradeLineStart = same || copied ? click.offset : 0;
    this._tradeStart = same || copied || (click && rotated) || click?.missing ? this._tradeLineStart : Infinity;
    this._tradeReplaySince = !same && !copied && click?.missing ? Math.floor(click.opened / 1000) * 1000 : 0;
    this._feedBuffer(tail, true, reason);
    this._tradeStart = Infinity;
  }

  async start() {
    this.stop();
    const myGen = ++this._generation;
    const resolved = await this._resolveFilePath();
    if (myGen !== this._generation) return;
    this._useFile(resolved);
    if (resolved) {
      this._readTailAndParse(resolved);
    } else {
      this.emit('character-reset', { path: null, reason: 'no-log' });
    }
    this.timer = setInterval(() => {
      this._poll();
      this._followPlayedLog();
    }, 1200);
  }

  setPath(newPath) {
    this.customPath = newPath;
    return this.start();
  }

  /** Resolves, and never rejects, once every line that is in the log now has been read and its events were sent. */
  async refreshNow() {
    const { filePath, _generation: generation } = this;
    if (!filePath || !this.timer) return false;
    let size = 0;
    try {
      ({ size } = await fs.promises.stat(filePath));
    } catch {
      this._logUnavailable(generation, filePath);
      return false;
    }
    // A poll that is already running may have looked at the file before that.
    await this._polling;
    // Check the open handle even at the same size. The log may have been replaced or locked.
    while (this._generation === generation && this.filePath === filePath) {
      const readBefore = this.offset;
      if (await this._poll() === false || this._isTailMissing) return false;
      if (this._generation !== generation || this.filePath !== filePath) return false;
      if (this.offset >= size) return !this._lineRemainder && !this._pendingAreaId;
      if (this.offset === readBefore) break;
    }
    return false;
  }

  _poll() {
    this._polling ||= this._readNews().finally(() => { this._polling = null; });
    return this._polling;
  }

  /** Goes over to the log of another installation when that is the one being played now. */
  async _followPlayedLog() {
    if (Date.now() - this._logChosenAt < LOG_CHOICE_INTERVAL_MS) return;
    const { filePath, _generation: generation } = this;
    if (!filePath || filePath === findCustomLogPath(this.customPath)) return;
    this._logChosenAt = Date.now();
    const exePath = await this._getRunningExe();
    if (generation !== this._generation || filePath !== this.filePath) return;
    const best = findClientLogPath(this.customPath, exePath);
    if (!best || best === filePath) return;
    const isPlayed = Boolean(exePath) && best === logPathOf(exePath);
    if (lastWrittenAt(best) <= lastWrittenAt(filePath) + (isPlayed ? 0 : CLEARLY_NEWER_MS)) return;
    this._useFile(best);
    this._readTailAndParse(best, 'discovered-unverified');
  }

  _logUnavailable(generation, filePath) {
    if (generation !== this._generation || this.filePath !== filePath || this._isTailMissing) return;
    if (this._interrupted) return;
    // Suspend attribution, but keep the verified offset, decoder and character.
    // The next open checks identity and login bytes before consuming live events.
    this._interrupted = true;
    this.emit('character-reset', { path: filePath, reason: 'read-interrupted' });
  }

  async _readNews() {
    const myGen = this._generation;
    const polledPath = this.filePath;
    try {
      if (!polledPath || !fs.existsSync(polledPath)) {
        const discovered = await this._resolveFilePath();
        if (myGen !== this._generation || this.filePath !== polledPath) return;
        if (discovered) {
          const prevIdentity = this._fileIdentity;
          let continuityProven = false;
          if (discovered === polledPath && prevIdentity) {
            try {
              const dStat = fs.statSync(discovered);
              const dHead = dStat.size > 0 ? this._readFileHeaderFingerprint(discovered, dStat.size) : '';
              continuityProven = Boolean(
                !this._isDifferentFileIdentity(prevIdentity, dStat, dHead) &&
                dStat.size >= this.offset &&
                (prevIdentity.ino || prevIdentity.head)
              );
            } catch {
              continuityProven = false;
            }
          }
          if (discovered === polledPath && !continuityProven) this._forgetSession();
          this._useFile(discovered);
          this._readTailAndParse(discovered, 'discovered-unverified');
        } else if (polledPath) {
          this._useFile(null);
          this.emit('character-reset', { path: null, reason: 'source-lost' });
        }
        return;
      }
      if (this._isTailMissing) {
        this._readTailAndParse(polledPath, 'startup-unverified');
        return;
      }

      const fh = await fs.promises.open(polledPath, 'r');
      let stat;
      let curHead = '';
      let bytesRead = 0;
      let chunkBuf = null;
      try {
        stat = await fh.stat();
        if (myGen !== this._generation || this.filePath !== polledPath) return;
        const headLen = Math.min(256, Math.max(0, Number(stat.size || 0)));
        if (headLen > 0) {
          const hBuf = Buffer.alloc(headLen);
          const hRes = await fh.read(hBuf, 0, headLen, 0);
          if (myGen !== this._generation || this.filePath !== polledPath) return;
          if (hRes.bytesRead !== headLen) return false;
          curHead = hBuf.toString('base64');
        }
        let fileReplaced = this._isDifferentFileIdentity(this._fileIdentity, stat, curHead);
        // An in-place rewrite may retain the file ID, header and byte offsets.
        const boundary = this._boundary;
        if (!fileReplaced && boundary && stat.size >= this.offset && boundary.end > 256) {
          const bytes = Buffer.alloc(boundary.length);
          const read = await fh.read(bytes, 0, bytes.length, boundary.end - bytes.length);
          if (myGen !== this._generation || this.filePath !== polledPath || read.bytesRead !== bytes.length) return false;
          fileReplaced = createHash('sha256').update(bytes).digest('hex') !== boundary.hash;
        }
        if (!fileReplaced && this._fileIdentity && curHead && headLen > Buffer.byteLength(this._fileIdentity.head, 'base64')) {
          // Expand verified header fingerprint as an initially empty/short Client.txt grows to 256 bytes!
          this._fileIdentity = {
            ...this._fileIdentity,
            head: curHead,
          };
        }
        if (stat.size < this.offset || fileReplaced) {
          this._loadTail(fh.fd, stat, curHead, fileReplaced ? 'replaced' : 'truncated');
          return;
        }
        if (stat.size === this.offset) {
          if (this._interrupted) this._parseChunk('', false);
          return;
        }
        const MAX_POLL_CHUNK_BYTES = 1024 * 1024;
        const toRead = Math.min(MAX_POLL_CHUNK_BYTES, stat.size - this.offset);
        chunkBuf = Buffer.allocUnsafe(toRead);
        if (myGen !== this._generation || this.filePath !== polledPath) return;
        const res = await fh.read(chunkBuf, 0, toRead, this.offset);
        bytesRead = res.bytesRead || 0;
      } finally {
        await fh.close();
      }
      if (myGen !== this._generation || this.filePath !== polledPath) return;
      if (bytesRead <= 0 || !chunkBuf) return;
      this.offset += bytesRead;
      this._feedBuffer(chunkBuf.subarray(0, bytesRead), false);
    } catch {
      // A locked file can conceal a logout. Suspend credit until the next verified read.
      this._logUnavailable(myGen, polledPath);
      return false;
    }
  }

  /**
   * `initial` marks lines that were written before the app looked at the file. `unnamedReason` is given
   * when the file was just opened: listeners then have to know if it does not say who is playing.
   */
  _parseChunk(text, initial, unnamedReason = '', byteOffset = 0) {
    const before = this.character;
    const previousAreaId = this.currentAreaId;
    const previousVisit = this.guideVisitOffset;
    let resetReason = unnamedReason;
    let loggedOut = false;
    let zone = '';
    const earned = [];
    const endedVisits = [];
    let earnedBeforeLogin = 0, previousLoginStart = 0;
    const loginStarts = new Map();
    const retired = new Map();
    const levelHistory = name => {
      const owner = name.toLowerCase();
      const levels = this._levelsSeen.filter(level => level.name.toLowerCase() === owner);
      this._levelsSeen = this._levelsSeen.filter(level => level.name.toLowerCase() !== owner);
      return { levels, takeRetiredCredits: level => {
        const from = retired.get(owner) || { earned: 0, visits: 0 };
        const until = loginStarts.get(level) || from;
        retired.set(owner, until);
        // A whole character can have been played between two polls. Save
        // its buffered visits and dialogue in its own archive.
        return {
          visits: endedVisits.slice(from.visits, until.visits).filter(v => v.player.toLowerCase() === owner)
            .flatMap(v => v.batch.filter(visit => visit.offset !== previousVisit).map(visit => visit.zone)),
          events: earned.slice(from.earned, until.earned).map(row => row.event)
            .filter(event => event.characterName?.toLowerCase() === owner),
        };
      } };
    };
    let isEnglish = null; // as far as the latest line tells

    const bytes = Buffer.isBuffer(text) ? text : Buffer.from(text.endsWith('\n') ? text : text + '\n');
    for (let start = 0, end; start < bytes.length; start = end) {
      end = bytes.indexOf(10, start) + 1;
      if (!end) break;
      const raw = bytes.toString('utf8', start, end - 1);
      if (raw && !this._boundary) this._boundary = this._lineBoundary(bytes.subarray(start, end), byteOffset + end, '');
      const line = raw.replace(/\r$/, '');
      const message = readLogMessage(line);
      if (!message) continue;

      this._lastTime = readLogTime(line) || this._lastTime;
      this._loginSince ||= this._lastTime;
      isEnglish = isEnglishClient(message) ?? isEnglish;
      if (this._boundary?.connecting && !this._connectedBoundary && connected(message) && isLoggedOut(message)
          && !this.character && !this._zones.length) {
        this._connectedBoundary = this._lineBoundary(bytes.subarray(start, end), byteOffset + end, message);
        continue;
      }
      const previousPlayer = this.character;
      const change = this._player.read(message, this._lastTime);
      if (change === 'logged-out') {
        // Said now, because what comes next belongs to another login.
        const { notPlayingBefore: otherPlayers, playerBefore: player } = this._player;
        // Finish each identified login in order, even if the poll ends at
        // character select. Only the final party identity owns this login.
        if (player) {
          const history = levelHistory(player);
          const last = history.levels.at(-1);
          if (last) this.emit('level-ended', { ...last, initial, className: previousPlayer.className }, history);
        }
        if (player && this._visits.length) {
          const batch = this._visits.filter(v => loggedOut || v.offset >= (previousVisit ?? 0));
          if (batch.length) endedVisits.push({ player, batch, endedAt: Date.parse(this._lastTime) || 0 });
        }
        if (otherPlayers.length) this.emit('login-ended', { otherPlayers, strangers: this._player.strangers, player, since: this._loginSince, until: this._lastTime });
        this._boundary = this._lineBoundary(bytes.subarray(start, end), byteOffset + end, message);
        this._connectedBoundary = null;
        this._loginSince = this._lastTime;
        loggedOut = true;
        resetReason = 'character-select';
        zone = '';
        this.currentZone = '';
        // Multiple connection attempts at character select are one break.
        if (player || this._visits.length || earned.length > earnedBeforeLogin) {
          previousLoginStart = earnedBeforeLogin;
          earnedBeforeLogin = earned.length;
        }
        this._forgetLogin();
        continue;
      }
      if (change === 'mistaken' && !loggedOut) resetReason = 'other-player';
      if (change === 'named') {
        const level = { name: this.character.name, level: this.character.level, since: this._loginSince, at: this._player.characterTime };
        this._levelsSeen.push(level);
        loginStarts.set(level, { earned: earnedBeforeLogin, visits: endedVisits.length });
      }
      const isAnotherName = change === 'named' && this.character.name !== this._rewardedName;
      if (change === 'mistaken' || isAnotherName) {
        // What this chunk already gave to the name before was not theirs.
        const unnamed = earned.splice(earnedBeforeLogin).filter(({ event }) => event.unverifiedCharacter);
        earned.push(...unnamed);
      }
      if (isAnotherName) {
        this._rewardedName = this.character.name;
        for (const { type, event } of this._rewards) {
          earned.push({ type, event: { ...event, characterName: this.character.name, unverifiedCharacter: false } });
        }
      }
      const areaId = message.match(/^(?:\[.+?\]\s*)?Generating level \d+ area "([^"]+)"/i)?.[1];
      if (areaId) {
        this._pendingAreaId = areaId;
      }
      const entered = readZone(message);
      if (entered) {
        if (this._pendingAreaId || entered !== (zone || this.currentZone)) this.currentAreaId = this._pendingAreaId;
        this._pendingAreaId = '';
        this._noteZone(entered, zone || this.currentZone, byteOffset + end);
        zone = entered;
      }
      const here = zone || this.currentZone;
      const questEvent = this._checkBook(parseQuestAndBuffEventLine(line, here), initial);
      if (byteOffset + start >= (initial ? this._tradeStart : this._tradeLineStart || 0)) {
        const tradeAction = parseOutgoingTradeActionLine(line);
        if (tradeAction && (!initial || !this._tradeReplaySince || Date.parse(readLogTime(line)) >= this._tradeReplaySince)) {
          this.emit('trade-action', { ...tradeAction, logOffset: byteOffset + start, session: this.guideSession, streamId: this.streamId });
        }
      }
      if (initial) {
        // Preserve expedition evidence for retired logins without replaying
        // old Farrow dialogue as a fresh unlock on the current character.
        const field = parseVerisiumLine(line, here);
        if (field) {
          this._rewards.push({ type: 'archive', event: field });
          if (this.character) earned.push({ type: 'archive', event: { ...field, characterName: this.character.name } });
        }
        if (questEvent?.kind === 'quest-complete' || (questEvent?.kind === 'reward' && PASSIVE_BOOK_GRANT_RE.test(message))) {
          const event = { ...questEvent, initial: true, logTime: Date.parse(this._lastTime) || 0, logOffset: byteOffset + end, session: this.guideSession, streamId: this.streamId };
          this._rewards.push({ type: 'quest-progress', event });
          if (this.character) earned.push({ type: 'quest-progress', event: { ...event, characterName: this.character.name, unverifiedCharacter: false } });
        }
        continue;
      }

      const whisper = parseWhisperLine(line);
      if (whisper) this.emit('whisper', whisper);
      const characterName = this.character?.name || '';
      for (const [type, event] of [['verisium', parseVerisiumLine(line, here)], ['quest-progress', questEvent]]) {
        if (!event) continue;
        const credit = event.kind === 'quest-complete'
          ? { ...event, logOffset: byteOffset + end, session: this.guideSession, streamId: this.streamId } : event;
        earned.push({ type, event: { ...credit, characterName, unverifiedCharacter: !characterName } });
        this._rewards.push({ type, event: credit });
      }
    }

    // Listeners hear who is playing first, then where, then what was earned. Otherwise a reset would wipe
    // a zone that was entered after it, or a reward could reach the previous character.
    const now = this.character;
    const resumed = this._interrupted;
    this._interrupted = false;
    const login = { otherPlayers: this._player.notPlaying, strangers: this._player.strangers, since: this._loginSince };
    const sameOwner = name => now && name.toLowerCase() === now.name.toLowerCase();
    const sendVisits = afterReset => {
      if (initial) return;
      for (const [i, visit] of endedVisits.entries()) {
        if (i < retired.get(visit.player.toLowerCase())?.visits) continue;
        const defer = sameOwner(visit.player) || retired.has(visit.player.toLowerCase());
        if (defer === afterReset) this.emit('visits-ended', visit);
      }
    };
    sendVisits(false);
    if (!now && (resumed || before || unnamedReason || (loggedOut && !initial))) {
      this.emit('character-reset', { path: this.filePath, reason: resetReason, initial, ...login,
        ...(retired.size && { retiredNames: [...retired.keys()] }) });
    }
    const newlyNamed = Boolean(now && (!before || loggedOut || now.name !== before.name));
    if (now && (resumed || newlyNamed || now.className !== before.className || now.level !== before.level)) {
      this.emit('character', { ...now, initial }, { isNewLogin: loggedOut || initial, now: this._player.characterTime,
        ...levelHistory(now.name), zonesSinceLogin: [...this._zones], restartedEarlier: retired.has(now.name.toLowerCase()),
        ...(resumed && !newlyNamed && { resumedFrom: previousVisit ?? 0 }), ...login });
    }
    sendVisits(true);
    const here = zone || this.currentZone;
    // The page starts without a zone for every other character, also when a friend was taken for the player before.
    const wasMistaken = Boolean(before && !now && !loggedOut);
    if (here && (resumed || here !== this.currentZone || previousAreaId !== this.currentAreaId || newlyNamed || wasMistaken
      || previousVisit !== this.guideVisitOffset)) {
      this.currentZone = here;
      // A delayed poll can contain an entire trip. Forward the intervening
      // visits once, even if the last line returns to the starting town.
      const batch = now && !resumed && !newlyNamed && !initial
        ? this._visits.filter(v => v.offset >= (previousVisit ?? 0)) : [];
      this.emit('zone', { zone: here, initial, ...(batch.length > 1 && { batch }) });
    }
    for (const [i, { type, event }] of earned.entries()) {
      if (type === 'archive') continue;
      // A book used just before character select still belongs to that
      // player. Do not replay older history or a different player's login.
      if (initial && i < earnedBeforeLogin && (event.kind !== 'reward' || i < previousLoginStart
          || (now && !sameOwner(event.characterName)))) continue;
      if (i < retired.get(event.characterName?.toLowerCase())?.earned) continue;
      if (event.kind === 'quest-complete' && event.logOffset != null) {
        const after = visit => visit.zone === 'Arastas' && visit.offset > event.logOffset;
        if ((event.characterName && sameOwner(event.characterName) && this._visits.some(after))
          || endedVisits.some(({ player, batch }) => player === event.characterName && batch.some(after))) event.arrivedLater = true;
      }
      this.emit(initial ? 'startup-book' : type, event);
    }
    // An English game is only worth a word after another language.
    if (isEnglish !== null && isEnglish !== this._isToldEnglish) {
      this._isToldEnglish = isEnglish;
      this.emit('game-language', { english: isEnglish });
    }
  }

  stop() {
    this._generation += 1;
    this._resetStreamBuffer();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = {
  ClientLogWatcher,
  findClientLogPath,
  parseZoneFromLine,
  parseCharacterLevelLine,
  parseWhisperLine,
  parseOutgoingTradeActionLine,
  parseQuestAndBuffEventLine,
  QUEST_DIALOGUE_RULES,
};
