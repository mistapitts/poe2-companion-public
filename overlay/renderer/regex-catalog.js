/**
 * Organized Path of Exile 2 Regex Filter Catalog.
 * Grouped by Item Type -> Sub-Category, using the shortest safe phrasing
 * that matches the intended mod without accidentally matching unrelated mods.
 */

window.POE2_REGEX_CATALOG = [
  {
    itemType: 'Waystones & Endgame Maps',
    icon: '🗺️',
    subgroups: [
      {
        name: 'Survivability & Recovery Brick Mods',
        defaultMode: 'exc',
        options: [
          { label: 'Cannot Regenerate Life/Mana/ES', token: 'cannot reg', tip: 'Matches "Players cannot Regenerate..."' },
          { label: 'Less Recovery Rate', token: 'less recov', tip: 'Matches reduced Life/ES recovery' },
          { label: 'Reduced Leech / Cannot Leech', token: 'leech', tip: 'Blocks leech penalties' },
          { label: 'Minus Maximum Resistances', token: 'max.*res', tip: 'Matches "-X% maximum Player Resistances"' },
          { label: 'Less Armour / Evasion / Defences', token: 'less arm|less eva', tip: 'Matches defence-shred maps' },
          { label: 'Less Cooldown Recovery', token: 'cooldown', tip: 'Hurts cooldown-reliant skills' },
        ],
      },
      {
        name: 'Curses, Penetration & Big Damage Mods',
        defaultMode: 'exc',
        options: [
          { label: 'Elemental Weakness Curse', token: 'ele.*weak', tip: 'Shortest safe match for Ele Weakness' },
          { label: 'Temporal Chains Curse', token: 'temporal', tip: 'Slows movement & cast/attack speed' },
          { label: 'Enfeeble / Vulnerability', token: 'enfeeble|vulner', tip: 'Damage/crit/phys curses' },
          { label: 'Monsters Penetrate Resistances', token: 'penetr', tip: 'Deadly elemental penetration' },
          { label: 'Monsters Deal Extra Chaos', token: 'extra chaos', tip: 'Big chaos damage spike' },
          { label: 'Extra Fire / Cold / Lightning', token: 'extra (fire|cold|light)', tip: 'Elemental damage spikes' },
          { label: 'Monster Critical Strikes', token: 'crit.*(chance|bonus)', tip: 'High crit chance & multiplier' },
        ],
      },
      {
        name: 'Ground Hazards & Ailments',
        defaultMode: 'exc',
        options: [
          { label: 'Ignited / Burning Ground', token: '(ignited|burning) g', tip: 'Heavy fire DoT patches' },
          { label: 'Chilled / Shocked Ground', token: '(chilled|shocked) g', tip: 'Chill/shock ground hazards' },
          { label: 'Ignite / Freeze / Shock Chance', token: 'ailment|flamm|freeze b|shock ch', tip: 'Flammability, Freeze Buildup, Shock Chance and Ailment Threshold' },
          { label: 'Monsters Fire Additional Projectiles', token: 'additional proj', tip: 'Shotgun danger in tight maps' },
        ],
      },
      {
        name: 'Valuable Juice Mods (Include)',
        defaultMode: 'inc',
        options: [
          { label: 'Delirious / Distilled Waystone', token: 'delirious', tip: 'Instilled high-value maps' },
          { label: 'High Item Rarity (+%)', token: 'item rarity|rarity of items', tip: 'Boosts unique & currency rarity' },
          { label: 'Monster Pack Size (+%)', token: 'pack size', tip: 'More monsters & drops' },
          { label: 'Waystone Drop Chance (+%)', token: 'waystone drop', tip: 'Crucial for Citadel Crisis Fragments' },
        ],
      },
    ],
  },
  {
    itemType: 'Boots & Movement',
    icon: '👢',
    subgroups: [
      {
        name: 'Speed & Campaign Upgrades',
        defaultMode: 'inc',
        options: [
          { label: 'Any Movement Speed', token: 'movement', tip: 'Highlights any move speed boots at vendors' },
          { label: '20%+ Movement Speed', token: '(2|3)\\d%.*move', tip: '20% to 35% movement speed only' },
          { label: 'Maximum Life', token: 'max.*life', tip: 'Flat life roll' },
          { label: 'Chaos Resistance', token: 'chaos res', tip: 'Rare & valuable chaos res' },
        ],
      },
    ],
  },
  {
    itemType: 'Weapons (Bows, Crossbows, Melee)',
    icon: '⚔️',
    subgroups: [
      {
        name: 'Damage & Speed Rolls',
        defaultMode: 'inc',
        options: [
          { label: '% Increased Physical Damage', token: 'inc.*phys', tip: 'Core phys weapon prefix' },
          { label: 'Flat Added Physical Damage', token: 'adds.*phys', tip: 'Flat phys damage roll' },
          { label: 'Attack Speed', token: 'attack sp', tip: 'Increased attack speed' },
          { label: '+Level of Projectile Skills', token: 'proj.*skill', tip: 'Huge Bow / Crossbow / Spear scaling' },
          { label: '+Level of Melee Skills', token: 'melee.*skill', tip: 'Huge Melee scaling' },
          { label: 'Additional Arrow / Projectile', token: 'additional (arr|proj)', tip: 'Dualstring / extra arrow bows' },
          { label: 'Elemental Damage with Attacks', token: 'elem.*with att', tip: 'EDWA scaling roll' },
        ],
      },
    ],
  },
  {
    itemType: 'Caster, Spirit & Minions (Wands, Staves, Sceptres)',
    icon: '🪄',
    subgroups: [
      {
        name: 'Skill Levels & Spirit',
        defaultMode: 'inc',
        options: [
          { label: '+Spirit', token: '(to|increased) spirit', tip: 'Sceptres, Amulets, Body Armour' },
          { label: '+All Spell Skills', token: 'all spell', tip: 'Top caster prefix' },
          { label: '+Fire / Cold / Lightning Skills', token: '(fire|cold|light).*skill', tip: 'Elemental gem levels' },
          { label: '+Minion Skills', token: 'minion.*skill', tip: 'Top Sceptre / Helm / Amulet stat' },
          { label: 'Cast Speed', token: 'cast sp', tip: 'Faster spell casting' },
          { label: 'Spell Damage', token: 'spell dam', tip: '% increased spell damage' },
        ],
      },
    ],
  },
  {
    itemType: 'Armour, Rings & Amulets',
    icon: '🛡️',
    subgroups: [
      {
        name: 'Life, Defences & Resistances',
        defaultMode: 'inc',
        options: [
          { label: 'Maximum Life', token: 'max.*life', tip: 'Flat maximum life' },
          { label: 'Energy Shield', token: 'energy sh', tip: 'Flat or % Energy Shield' },
          { label: 'All Elemental Resistances', token: 'all elem', tip: '+% to all Elemental Resistances' },
          { label: 'Any Resistance', token: 'resistance', tip: 'Fire, Cold, Lightning, or Chaos Res' },
          { label: 'Item Rarity Found', token: 'rarity of items', tip: 'Magic find gear' },
          { label: 'All Attributes', token: 'all attr', tip: '+to all Attributes' },
        ],
      },
    ],
  },
  {
    itemType: 'Vendor Salvage & Crafting',
    icon: '🔨',
    subgroups: [
      {
        name: 'Quick Town Vendor Snipes',
        defaultMode: 'inc',
        options: [
          { label: 'Quality Items (Whetstone/Scrap)', token: 'quality: \\+', tip: 'Buy & salvage for Blacksmith/Armourer currency' },
          { label: 'Socketed Items (Artificer Shards)', token: 'sockets: s', tip: 'Buy & salvage for Artificer\'s Shards' },
          { label: 'Corrupted Items', token: 'corrupted', tip: 'Filter corrupted gear/waystones' },
        ],
      },
    ],
  },
];
