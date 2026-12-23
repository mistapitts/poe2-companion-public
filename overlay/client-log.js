const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { StringDecoder } = require('string_decoder');
const { parseVerisiumLine, isCharacterSelectOrLoginBoundary } = require('./verisium-tracker');

const DEFAULT_CLIENT_LOG_PATHS = [
  'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'D:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'E:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'F:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files (x86)\\Grinding Gear Games\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files\\Grinding Gear Games\\Path of Exile 2\\logs\\Client.txt',
  'D:\\Games\\Path of Exile 2\\logs\\Client.txt',
];

// Real Path of Exile 2 Client.txt patterns (verified against live PoE2 Client.txt!)
const LOADING_SCREEN_ZONE_RE = /^\[LOADING SCREEN\]\s*\(([^)\r\n]+)\)\s*Duration/i;
const SCENE_SOURCE_ZONE_RE = /^\[SCENE\]\s*Set Source\s*\[([^\]\r\n]+)\]/i;
const ENTERED_ZONE_RE = /^:\s*You have entered ([^.\r\n]+)\./i;
const LEVEL_UP_CHAR_RE = /^:\s*([^\s:(\r\n]+)\s*\(([^)\r\n]+)\)\s+is now level\s+(\d+)/i;

const IGNORED_SCENE_NAMES = new Set([
  '(null)',
  'null',
  '(unknown)',
  'unknown',
  'login',
  'character select',
  'characterselect',
  'character selection',
  'characterselection',
  'selectcharacter',
  'title',
  'world map',
  'act 1',
  'act 2',
  'act 3',
  'act 4',
  'act 5',
  'act 6',
  'cruel',
  'interlude',
  'endgame',
  'atlas',
]);

const CHARACTER_BOUNDARY_SCENES = new Set([
  'login',
  'character select',
  'characterselect',
  'character selection',
  'characterselection',
  'selectcharacter',
  'title',
]);

// Area code fallback for any zones that only emit Generating level X area "..."
const AREA_CODE_MAP = {
  G1_1: 'The Riverbank',
  G1_town: 'Clearfell Encampment',
  G1_2: 'Clearfell',
  G1_3: 'Mud Burrow',
  G1_4: 'The Grelwood',
  G1_5: 'The Red Vale',
  G1_6: 'The Grim Tangle',
  G1_7: 'Cemetery of the Eternals',
  G1_8: 'The Hunting Grounds',
  G1_9: 'Freythorn',
  G1_11: 'Ogham Farmlands',
  G1_12: 'Ogham Village',
  G1_13_1: 'The Manor Ramparts',
  G1_13_2: 'Ogham Manor',
  G2_town: 'The Ardura Caravan',
  G3_town: 'Ziggurat Encampment',
};
const GEN_AREA_RE = /Generating level\s+(\d+)\s+area\s+"([^"]+)"/i;

const WHISPER_FROM_RE = /^@From\s+(?:<[^>]+>\s+)?([^:\s/\\@]+?):\s*(.+)$/i;
const WHISPER_TO_RE = /^@To\s+(?:<[^>]+>\s+)?([^:\s/\\@]+?):\s*(.+)$/i;
const TRADE_TELEPORT_RE = /^:\s*You have entered [^\r\n]*Hideout\b/i;
const TRADE_WHISPER_RE = /I would like to buy your (.+?)(?: listed for ([^(\r\n]+?))?(?: in ([^(\r\n]+?))?(?:\s*\(stash tab "([^"]+)"; position: left (\d+), top (\d+)\))?\.?$/i;

// System & authentic NPC/Boss dialogue quest & permanent-buff detectors (strictly ignores player chat #, $, %, &, @)
const CLIENT_LOG_HEADER_RE = /^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}\s+\d+(?:\s+[0-9a-f]+)?\s+\[INFO Client \d+\]\s*(.+)$/i;
const PASSIVE_BOOK_GRANT_RE = /^:\s*You have received\s+2\s+(?:Weapon Set\s+)?Passive Skill Points\.?$/i;

// Only combat quest zones where the +2 book drops directly (town turn-in books prompt the user to confirm so using a saved book in town never mischecks the wrong quest!)
const PASSIVE_BOOK_COMBAT_ZONE_TO_REWARD = {
  'hunting grounds': 'a1_crowbell_sp',
  'the hunting grounds': 'a1_crowbell_sp',
  'keth': 'a2_kabala_sp',
  'jungle ruins': 'a3_silverfist_sp',
  'aggorat': 'a3_sacrificial_sp',
  'trial of the ancestors': 'a4_hinekora_sp',
  'the grand arena': 'a5_thrax_sp',
  'grand arena': 'a5_thrax_sp',
  'den of pleasure': 'a5_armando_sp',
  "oriana's dream": 'a6_oriana_sp',
  'nexus of nightmare': 'a6_the_beast_sp',
};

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
    nextZone: 'The Ardura Caravan',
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
  dialogueRule('The Hooded One', /\breturn to Clearfell\b/i, ['Ogham Manor'], 'Ogham Manor', 'The Ardura Caravan',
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
    [], 'encounter', 'https://poe2db.tw/us/Diamora%2C_the_Song_of_Death — SirenBoss_Standalone_Emerge_Random'),
  dialogueRule('Diamora, the Song of Death', /\bso much more\b/i, ['Singing Caverns'], 'Singing Caverns', 'Kingsmarch',
    ['Whakapanu Island'], 'complete', 'https://poe2db.tw/us/Diamora%2C_the_Song_of_Death — SirenBoss_Death_01'),
  dialogueRule('The Prisoner', /^You traitor[.…\s]+Where are you[?!]*$/i, ['Solitary Confinement'], 'Abandoned Prison', 'Solitary Confinement',
    ['Shrike Island'], 'encounter', 'https://poe2db.tw/us/The_Prisoner — PrisonerBoss_Emerge_Random'),
  dialogueRule('Matiki', /\bkilled the unkillable\b/i, ['Solitary Confinement'], 'Solitary Confinement', 'Kingsmarch',
    ['Shrike Island', 'Abandoned Prison'], 'complete', 'https://poe2db.tw/us/Matiki — Matiki_Wild_Prison_OpenCage_Random'),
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
  dialogueRule('The Hooded One', /\bfree her\b/i, ["Asala's Dream"], "Asala's Dream", 'Corrupted Expanse',
    ['All That Remains'], 'complete', 'https://poe2db.tw/The_Hooded_One — Mentor_A6_AfterAsala_B1_Wild'),
  dialogueRule('The Hooded One', /\buntether him\b/i, ["Doryani's Dream"], "Doryani's Dream", 'Corrupted Expanse',
    ['All That Remains'], 'complete', 'https://poe2db.tw/The_Hooded_One — Mentor_A6_AfterDoryani_B1_Wild'),
  dialogueRule('The Hooded One', /\bfree him\b/i, ["Tavakai's Dream"], "Tavakai's Dream", 'Corrupted Expanse',
    ['All That Remains'], 'complete', 'https://poe2db.tw/The_Hooded_One — Mentor_A6_AfterTavakai_B1_Wild'),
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

function extractClientLogPayload(line) {
  const s = String(line || '').trim();
  if (!s) return '';
  const m = s.match(CLIENT_LOG_HEADER_RE);
  if (m) return m[1].trim();
  // If line has a bracketed engine prefix without standard timestamp, split on FIRST '] ' (never lastIndexOf!)
  if (s.startsWith('[')) {
    const idx = s.indexOf('] ');
    if (idx >= 0) return s.slice(idx + 2).trim();
  }
  return '';
}

function parseQuestAndBuffEventLine(line, currentZone = '') {
  const payload = extractClientLogPayload(line);
  if (!payload) return null;
  // Strictly reject player chat channels (# global, $ trade, % party, & guild, @ whisper)
  if (/^[#$%&@]/.test(payload)) return null;

  const zKey = String(currentZone || '').trim().toLowerCase();

  if (PASSIVE_BOOK_GRANT_RE.test(payload)) {
    const rewardId = PASSIVE_BOOK_COMBAT_ZONE_TO_REWARD[zKey] || null;
    if (rewardId) {
      return {
        kind: 'reward',
        rewardId,
        zone: currentZone || '',
        label: '+2 Passive Skill Points',
      };
    }
    return {
      kind: 'reward-prompt',
      zone: currentZone || '',
      label: '+2 Passive Skill Points',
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
    const matches = rule.re ? rule.re.test(payload) : speaker === rule.speaker && rule.fragment.test(dialogue);
    if (matches) {
      return {
        kind: 'quest-complete',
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

function findClientLogPath(customPath = '', runningExePath = '') {
  if (customPath && fs.existsSync(customPath)) return customPath;
  if (runningExePath) {
    const fromProc = path.join(path.dirname(runningExePath), 'logs', 'Client.txt');
    if (fs.existsSync(fromProc)) return fromProc;
  }
  for (const candidate of DEFAULT_CLIENT_LOG_PATHS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function parseZoneFromLine(line) {
  const payload = extractClientLogPayload(line);
  if (!payload) return null;
  // Strictly ignore player chat channels so nobody in global/trade/whisper chat can spoof a town or zone!
  if (/^[#$%&@]/.test(payload)) return null;

  const ls = payload.match(LOADING_SCREEN_ZONE_RE);
  if (ls) {
    const z = ls[1].trim();
    if (z && !IGNORED_SCENE_NAMES.has(z.toLowerCase())) return z;
  }

  const sc = payload.match(SCENE_SOURCE_ZONE_RE);
  if (sc) {
    const z = sc[1].trim();
    if (z && !IGNORED_SCENE_NAMES.has(z.toLowerCase())) return z;
  }

  const ent = payload.match(ENTERED_ZONE_RE);
  if (ent) {
    const z = ent[1].trim();
    if (z && !IGNORED_SCENE_NAMES.has(z.toLowerCase())) return z;
  }

  // Note: Do NOT emit zones from raw "Generating level X area 'G1_12'" internal IDs!
  // GGG renumbers internal area IDs (e.g. G1_12 is Freythorn, not Ogham Village), and PoE 2
  // always logs the exact English zone name via [SCENE] Set Source [...] and [LOADING SCREEN] (...) immediately after.
  return null;
}

function parseCharacterLevelLine(line) {
  const payload = extractClientLogPayload(line);
  if (!payload || /^[#$%&@]/.test(payload)) return null;
  const m = payload.match(LEVEL_UP_CHAR_RE);
  if (!m) return null;
  return {
    name: m[1].trim(),
    className: m[2].trim(),
    level: Number(m[3]),
  };
}

function parseWhisperLine(line) {
  const payload = extractClientLogPayload(line);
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
  const payload = extractClientLogPayload(line);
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

class ClientLogWatcher extends EventEmitter {
  constructor(customPath = '', getRunningExeFn = null) {
    super();
    this.customPath = customPath;
    this.getRunningExeFn = getRunningExeFn;
    this.filePath = null;
    this.offset = 0;
    this.timer = null;
    this._generation = 0;
    this.currentZone = null;
    this.character = null; // { name, className, level }
  }

  async _resolveFilePath() {
    let exePath = '';
    if (typeof this.getRunningExeFn === 'function') {
      try {
        exePath = await this.getRunningExeFn();
      } catch {
        exePath = '';
      }
    }
    return findClientLogPath(this.customPath, exePath);
  }

  _readFileHeaderFromFd(fd, size) {
    try {
      const len = Math.min(256, Math.max(0, Number(size || 0)));
      if (!len) return '';
      const buf = Buffer.alloc(len);
      const read = fs.readSync(fd, buf, 0, len, 0);
      return buf.subarray(0, read).toString('base64');
    } catch {
      return '';
    }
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

  _resetStreamBuffer() {
    this._lineRemainder = '';
    this._utf8Decoder = new StringDecoder('utf8');
  }

  _feedBuffer(buf, initial = false) {
    if (!buf || !buf.length) return;
    if (!this._utf8Decoder) this._utf8Decoder = new StringDecoder('utf8');
    const combined = (this._lineRemainder || '') + this._utf8Decoder.write(buf);
    const lines = combined.split(/\r?\n/);
    // Always preserve any unfinished trailing line across ALL read paths (initial tail, replacement tail, and live poll)!
    this._lineRemainder = lines.pop() || '';
    if (lines.length) {
      this._parseChunk(lines.join('\n'), initial);
    }
  }

  _readTailAndParse(filePath) {
    this._resetStreamBuffer();
    this._sawStartupBoundary = false;
    try {
      const fd = fs.openSync(filePath, 'r');
      try {
        const stat = fs.fstatSync(fd);
        this._fileIdentity = {
          ino: stat.ino || 0,
          dev: stat.dev || 0,
          birthtimeMs: Math.round(stat.birthtimeMs || 0),
          head: this._readFileHeaderFromFd(fd, stat.size),
        };
        // Read last 512 KB so we still find the active zone & latest character level even after hours of alt-tabbing
        const startPos = Math.max(0, stat.size - 524288);
        const buf = Buffer.alloc(stat.size - startPos);
        fs.readSync(fd, buf, 0, buf.length, startPos);
        this.offset = stat.size;
        if (startPos > 0) {
          // Discard leading mid-line fragment when starting mid-file
          const firstNl = buf.indexOf(0x0a);
          if (firstNl >= 0 && firstNl + 1 < buf.length) {
            this._feedBuffer(buf.subarray(firstNl + 1), true);
          }
        } else {
          this._feedBuffer(buf, true);
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      this.offset = 0;
      this._fileIdentity = null;
      this._resetStreamBuffer();
    }
  }

  async start() {
    this.stop();
    const myGen = ++this._generation;
    const prevPath = this.filePath;
    this._resetStreamBuffer();
    const resolved = await this._resolveFilePath();
    if (myGen !== this._generation) return;
    if (resolved !== prevPath) {
      // Invalidate source-bound character identity & zone when switching Client.txt files
      // so reward events in the new log can NEVER be credited to the previous log's character!
      this.character = null;
      this.currentZone = '';
      this.offset = 0;
      if (prevPath) this.emit('character-reset', { path: resolved || null });
    }
    this.filePath = resolved;
    if (this.filePath) {
      this._readTailAndParse(this.filePath);
      if (!this.character) {
        // Distinguish explicit character-select/login boundary at startup from generic unverified log!
        const reason = this._sawStartupBoundary ? 'character-select' : 'startup-unverified';
        this.emit('character-reset', { path: this.filePath, reason });
      }
    } else {
      this.character = null;
      this.currentZone = '';
      this.emit('character-reset', { path: null, reason: 'no-log' });
    }
    this.timer = setInterval(() => this._poll(), 1200);
  }

  setPath(newPath) {
    if (newPath !== this.customPath) {
      this.character = null;
      this.currentZone = '';
      this.offset = 0;
      this.emit('character-reset', { path: newPath || null });
    }
    this.customPath = newPath;
    return this.start();
  }

  async _poll() {
    if (this._polling) return;
    const myGen = this._generation;
    const polledPath = this.filePath;
    this._polling = true;
    try {
      if (!polledPath || !fs.existsSync(polledPath)) {
        const discovered = await this._resolveFilePath();
        if (myGen !== this._generation || this.filePath !== polledPath) return;
        if (discovered) {
          const prevIdentity = this._fileIdentity;
          let continuityProven = false;
          if (discovered === this.filePath && prevIdentity) {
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
          if (discovered !== this.filePath || !continuityProven) {
            const hadPrev = Boolean(this.filePath || this.character || this.currentZone);
            this.character = null;
            this.currentZone = '';
            this.offset = 0;
            this._fileIdentity = null;
            this._resetStreamBuffer();
            if (hadPrev) this.emit('character-reset', { path: discovered, reason: discovered === this.filePath ? 'replaced' : 'path-changed' });
          }
          this.filePath = discovered;
          this._readTailAndParse(discovered);
          if (!this.character) {
            const reason = this._sawStartupBoundary ? 'character-select' : 'discovered-unverified';
            this.emit('character-reset', { path: discovered, reason });
          }
        } else if (polledPath || this.character) {
          this.filePath = null;
          this.character = null;
          this.currentZone = '';
          this.offset = 0;
          this._fileIdentity = null;
          this._resetStreamBuffer();
          this.emit('character-reset', { path: null, reason: 'source-lost' });
        }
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
          curHead = hBuf.subarray(0, hRes.bytesRead || 0).toString('base64');
        }
        const fileReplaced = this._isDifferentFileIdentity(this._fileIdentity, stat, curHead);
        if (!fileReplaced && this._fileIdentity && curHead && curHead.length > String(this._fileIdentity.head || '').length) {
          // Expand verified header fingerprint as an initially empty/short Client.txt grows to 256 bytes!
          this._fileIdentity = {
            ...this._fileIdentity,
            head: curHead,
          };
        }
        if (stat.size < this.offset || fileReplaced) {
          const hadPrev = Boolean(this.character || this.currentZone);
          this.character = null;
          this.currentZone = '';
          this._fileIdentity = {
            ino: stat.ino || 0,
            dev: stat.dev || 0,
            birthtimeMs: Math.round(stat.birthtimeMs || 0),
            head: curHead,
          };
          this.offset = Math.max(0, stat.size - 256 * 1024);
          this._resetStreamBuffer();
          if (hadPrev) this.emit('character-reset', { path: polledPath, reason: fileReplaced ? 'replaced' : 'truncated' });
          if (fileReplaced && stat.size > 0) {
            // Read tail directly from this verified open handle through the shared streaming decoder + line buffer
            const startPos = Math.max(0, stat.size - 524288);
            const tBuf = Buffer.alloc(stat.size - startPos);
            const tRes = await fh.read(tBuf, 0, tBuf.length, startPos);
            if (myGen !== this._generation || this.filePath !== polledPath) return;
            const nBytes = tRes.bytesRead || 0;
            this.offset = startPos + nBytes;
            const slice = tBuf.subarray(0, nBytes);
            if (startPos > 0) {
              const firstNl = slice.indexOf(0x0a);
              if (firstNl >= 0 && firstNl + 1 < slice.length) {
                this._feedBuffer(slice.subarray(firstNl + 1), true);
              }
            } else {
              this._feedBuffer(slice, true);
            }
            return;
          }
        }
        if (stat.size === this.offset) return;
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
      // Ignore transient lock
    } finally {
      this._polling = false;
    }
  }

  _parseChunk(text, initial) {
    let lastZone = null;
    let lastChar = null;
    let runningZone = this.currentZone || '';
    let runningChar = this.character || null;
    let sawAnyBoundary = false;
    let sawUnconfirmedBoundary = false;
    const deferredVerisium = [];
    const deferredQuest = [];

    for (const line of text.split(/\r?\n/)) {
      if (isCharacterSelectOrLoginBoundary(line)) {
        runningChar = null;
        lastChar = null;
        runningZone = '';
        lastZone = null;
        sawAnyBoundary = true;
        sawUnconfirmedBoundary = true;
        continue;
      }

      const zone = parseZoneFromLine(line);
      if (zone) {
        lastZone = zone;
        runningZone = zone;
      }

      const ch = parseCharacterLevelLine(line);
      if (ch) {
        lastChar = ch;
        runningChar = ch;
        sawUnconfirmedBoundary = false;
      }

      if (!initial) {
        const whisper = parseWhisperLine(line);
        if (whisper) {
          this.emit('whisper', whisper);
        }
        const outAction = parseOutgoingTradeActionLine(line);
        if (outAction) {
          this.emit('trade-action', outAction);
        }
        if (line.includes('Farrow:')) {
          const verisiumEv = parseVerisiumLine(line, runningZone);
          if (verisiumEv) {
            deferredVerisium.push({
              ...verisiumEv,
              characterName: runningChar?.name || '',
              unverifiedCharacter: !runningChar?.name,
            });
          }
        }
        const questEv = parseQuestAndBuffEventLine(line, runningZone);
        if (questEv) {
          deferredQuest.push({
            ...questEv,
            characterName: runningChar?.name || '',
            unverifiedCharacter: !runningChar?.name,
          });
        }
      }
    }

    if (initial && sawUnconfirmedBoundary) {
      this._sawStartupBoundary = true;
    }

    // Track boundary occurrence independently of subsequent character confirmation!
    // Always clear previous character & zone BEFORE applying any post-boundary character/zone so:
    //  1) A newly confirmed character NEVER inherits the previous character's zone, and
    //  2) A post-boundary zone change ALWAYS emits 'zone' (never suppressed by pre-assigning this.currentZone!).
    if (sawAnyBoundary) {
      const hadPrev = Boolean(this.character || this.currentZone);
      this.character = null;
      this.currentZone = '';
      if (sawUnconfirmedBoundary && hadPrev) {
        this.emit('character-reset', { path: this.filePath, reason: 'character-select' });
      }
    }

    // Emit character & zone identity updates BEFORE flushing quest/verisium events from the same chunk!
    let characterBecameVerified = false;
    if (lastChar) {
      const changed =
        !this.character ||
        this.character.name !== lastChar.name ||
        this.character.className !== lastChar.className ||
        this.character.level !== lastChar.level;
      if (changed) {
        characterBecameVerified = !this.character || this.character.name !== lastChar.name;
        this.character = lastChar;
        this.emit('character', { ...lastChar, initial });
      }
    }

    if (lastZone && (lastZone !== this.currentZone || characterBecameVerified || sawAnyBoundary)) {
      this.currentZone = lastZone;
      this.emit('zone', { zone: lastZone, initial });
    } else if (characterBecameVerified && this.currentZone && !sawAnyBoundary) {
      // Re-emit active zone after character identity verification (ONLY when no boundary invalidated that zone!)
      this.emit('zone', { zone: this.currentZone, initial });
    }

    for (const vEv of deferredVerisium) {
      this.emit('verisium', vEv);
    }
    for (const qEv of deferredQuest) {
      this.emit('quest-progress', qEv);
    }
  }

  stop() {
    this._generation += 1;
    this._lineRemainder = '';
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = {
  ClientLogWatcher,
  CLIENT_LOG_HEADER_RE,
  isCharacterSelectOrLoginBoundary,
  findClientLogPath,
  parseZoneFromLine,
  parseCharacterLevelLine,
  parseWhisperLine,
  parseOutgoingTradeActionLine,
  parseQuestAndBuffEventLine,
  QUEST_DIALOGUE_RULES,
};
