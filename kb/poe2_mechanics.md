# Path of Exile 2 mechanics — 1.0.0c Hotfix 5 · PoB2 0.27.0

## Campaign Weapon Set passive skill points and Spirit
- The total across Acts 1–6 is 24 Weapon Set Passive Skill Points, four per act. The skulls grant 30 + 30 + 40 = 100 permanent campaign Spirit.

Sources: pob2:Modules/Build.lua:L83, pob2:Modules/Build.lua:L84, pob2:Modules/Build.lua:L85, pob2:Modules/Build.lua:L86, pob2:Modules/Build.lua:L87, pob2:Modules/Build.lua:L88, pob2:Modules/Build.lua:L89, pob2:Modules/Build.lua:L90, pob2:Modules/Build.lua:L93, pob2:TreeData/1_0/tree.json:L1/nodes/46213, pob2:TreeData/1_0/tree.json:L1/nodes/14354, pob2:TreeData/1_0/tree.json:L1/nodes/55625

## Campaign Spirit total from skulls
- Gembloom Skull grants +30 Spirit in Act 1, Gemrot Skull +30 in Act 3 and Gemcrust Skull +40 in Act 5, totaling 100 permanent campaign Spirit.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/46213, pob2:TreeData/1_0/tree.json:L1/nodes/14354, pob2:TreeData/1_0/tree.json:L1/nodes/55625

## Maximum Life and Mana rewards
- Candlemass’ Essence gives +20 maximum Life. Mysterious Vial gives 5% increased maximum Life and Navali's Rest in The Silent Hall (Eye of Hinekora, Act 4) gives 5% increased maximum Mana.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/17386, pob2:TreeData/1_0/tree.json:L1/nodes/48343, pob2:TreeData/1_0/tree.json:L1/nodes/9654

## Permanent elemental resistance rewards
- Head of the Winter Wolf gives +10% Cold Resistance, Sisters of Garukhan +10% Lightning Resistance and The Flame Core +10% Fire Resistance. Count the optional tattoo choices separately.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/34570, pob2:TreeData/1_0/tree.json:L1/nodes/49308, pob2:TreeData/1_0/tree.json:L1/nodes/49123

## Karui tattoos and lesson choices
- PoB2 models the Karui Lesson (node 61963, group 973) and the three tattoos as free multiple-choice quest nodes. Tawhoa offers +5 Dexterity or +5% Lightning Resistance, Tasalio +5 Intelligence or +5% Cold Resistance, and Ngamahu +5 Strength or +5% Fire Resistance.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/30762, pob2:TreeData/1_0/tree.json:L1/nodes/61559, pob2:TreeData/1_0/tree.json:L1/nodes/7855, pob2:TreeData/1_0/tree.json:L1/nodes/61963

## Clan Relic options in Ancient Vows
- Both Clan Relic options grant +1 Charm Slot. Kabala adds 30% increased Charm Charges gained and Sun adds 30% increased Charm Effect Duration.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/22820

## Endgame Expedition boons in PoB2
- PoB2 models Medved as 5% increased maximum Life and Mana, Vorana as +5% to all Elemental Resistances and Uhtred as +10 Spirit. These bonuses are separate from campaign totals. Check live eligibility before counting them.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/57906, pob2:TreeData/1_0/tree.json:L1/nodes/44745, pob2:TreeData/1_0/tree.json:L1/nodes/7753

## Master at Arms and Manifold Master
- Master at Arms’ Manifold Master grants an additional Weapon Set and converts six passive points to Weapon Set Skill Points.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/50042, ggg:feed:9380:L3

## Elemental resistance penalties by act
- PoB2 uses 0% in Act 1, −10% in Act 2, −20% in Act 3, −30% in Act 4, −40% in Act 5, −50% in Act 6 and −60% in endgame. GGG removed the extra tier 6 and 11 penalties.

Sources: pob2:Modules/ConfigOptions.lua:L43, pob2:Modules/CalcSetup.lua:L982, pob2:Modules/CalcSetup.lua:L983, pob2:Modules/CalcSetup.lua:L984, ggg:archive:3645467:L10

## Sanguar crafting materials
- Crimson Copper, Crimson Leather and Crimson Silver became Sanguar Resin, Sanguar Thread and Sanguar Oil respectively.

Sources: ggg:feed:12865:L7, ggg:feed:12865:L8, ggg:feed:12865:L9

## Act 3 Venom Draught refund
- You can change your Venom Draught for Gold through The Hooded One. Choose Refund Passives and find Campaign Character Bonus at the southeast corner of the starting passive ring.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/52660

## Vision Runes and Bonded effects
- Vision Runes are active in Patch 1.0. A regular Vision Rune gives +90 Accuracy Rating on a martial weapon. Lesser, Greater and Perfect versions also exist.
- A rune can list extra Bonded effects even when they are inactive. Check for Wisdom of the Maji on the Shaman tree or an explicit grant for Runes before counting them. A bonus to socketed Idols alone does not activate Bonded rune modifiers.

Sources: pob2:Data/ModRunes.lua:L2135, pob2:Data/ModRunes.lua:L2801, pob2:Data/ModRunes.lua:L3467, pob2:Data/ModRunes.lua:L4133, pob2:TreeData/1_0/tree.lua:L118684

## Forgemaster's Bench rename
- The original Reforging Bench became the Forgemaster's Bench in patch 1.0.

Sources: ggg:feed:683:L1709, ggg:archive:3862213:L125

## Rune reforging recipes
- Combine 3 identical Lesser Runes for 1 regular Rune of the same type. Combine 3 identical regular Runes for 1 Greater Rune of that type. The random recipe was removed.

Sources: ggg:archive:3740562:L535, ggg:archive:3740562:L537, ggg:archive:3762929:L61, ggg:feed:683:L1709

## Act 4 Runeseeker and Verisium Anvil
- Outside Runes of Aldur, core Expedition starts in Act 4. The Runeseeker unlocks the Verisium Anvil. Give all four map pieces to Dannig in Kingsmarch before entering Plunder's Point. After the unlock you can place Farrow in your hideout in all leagues. The earlier multi-act route and Aldur’s Saga belonged to the ended league.

Sources: ggg:archive:4000864:L107, ggg:archive:4000864:L108, ggg:archive:4023015:L2, ggg:archive:3949197:L91, ggg:archive:3949197:L92, ggg:archive:3943212:L7, ggg:archive:4000864:L97, ggg:archive:4000864:L106, ggg:archive:3932540:L683, ggg:archive:3949197:L94

## Commanders and Verisium Alloys
- Commanders can use Expedition Tablets when completing maps and can obtain Verisium Alloys this way.

Sources: ggg:feed:12865:L13

## Map Device and Precursor Tablet slots
- Apply tablets directly at the Map Device. Six map modifiers open all 3 ordinary tablet slots. More Waystone modifiers reduce revives. Towers still reveal the Atlas and award an extra tablet.

Sources: ggg:archive:3862213:L4, ggg:archive:3862213:L7, ggg:archive:3862213:L9, ggg:archive:3740562:L56, ggg:archive:3740562:L57

## Core Atlas points and league pinnacle awards
- Full Core Atlas allocation costs 75 points from fortress icon maps or quest objectives. League pinnacle kills grant 3 relevant Atlas Passive Points. Expedition is exempt from that change.

Sources: ggg:feed:683:L1622, ggg:feed:683:L1620, ggg:feed:683:L1621

## Trialmaster fragments and Inscribed Ultimatum
- Place Cowardly Fate, Deadly Fate and Victorious Fate in Trialmaster’s Tower. After completing a 10-Trial Inscribed Ultimatum you can continue twice without another item. Modifiers and reward quality carry over and each subsequent success awards a different fragment. The double-or-nothing Currency wager is optional.

Sources: ggg:archive:3939886:L2, ggg:archive:4000864:L39, ggg:archive:4000864:L40

## Conquerors map respawns
- In endgame maps, respawning permits another attempt at Conquerors battles.

Sources: ggg:feed:8957:L2

## Maps that fail on death
- Death can fail The Jade Isles, Sacred Reservoir, Derelict Mansion, Sealed Vault, The Patriarch Halls and The Matriarch Halls. They cannot be repeated on death.

Sources: ggg:feed:683:L1624

## Atziri and Orbs of Sacrifice
- After Atziri, the Red Queen is killed, her Vault has a chance to drop one of four Orb of Sacrifice currencies.

Sources: ggg:archive:3975218:L19

## Opening Blows by enemy rarity
- Opening Blows check pre-hit Life. The thresholds are 65% for Normal, 80% for Magic, 90% for Rare and 95% for Unique enemies, including the threshold itself.

Sources: ggg:feed:683:L536

## Call of the Brotherhood and conversion order
- PoB2 applies skill conversion first, then global conversion to both remaining and skill-converted damage. Call of the Brotherhood converts 100% of Lightning Damage to Cold Damage.

Sources: pob2:Data/Uniques/ring.lua:L114, pob2:Data/Uniques/ring.lua:L119, pob2:Modules/CalcOffence.lua:L2668, pob2:Modules/CalcOffence.lua:L2669, pob2:Modules/CalcOffence.lua:L2670, pob2:Modules/CalcOffence.lua:L2671, pob2:Modules/CalcOffence.lua:L2672, pob2:Modules/CalcOffence.lua:L2680, pob2:Modules/CalcOffence.lua:L2681, pob2:Modules/CalcOffence.lua:L2695, pob2:Modules/CalcOffence.lua:L2696, pob2:Modules/CalcOffence.lua:L2697, pob2:Modules/CalcOffence.lua:L2703, pob2:Modules/CalcOffence.lua:L2704

## Panther Idol in body armour
- PoB2’s Panther Idol in body armour applies an additional 10% of Armour to Chaos Damage.

Sources: pob2:Data/ModRunes.lua:L10947, pob2:Data/ModRunes.lua:L10948, pob2:Data/ModRunes.lua:L10952

## Armour Break and Fully Broken Armour
- Armour Break and Fully Broken Armour last 15 seconds on enemies by default. Fully Broken Armour causes 25% increased Physical Damage taken from hits.

Sources: ggg:feed:683:L550, ggg:feed:683:L551

## Deflect effect and mitigation
- PoB2’s default Deflect effect prevents 40% of a deflected hit. Expected mitigation also depends on Deflect chance and effect modifiers.

Sources: pob2:Modules/Data.lua:L264, pob2:Data/Misc.lua:L125, pob2:Modules/CalcDefence.lua:L1573, pob2:Modules/CalcDefence.lua:L3284

## Embrace the Night
- Embrace the Night removes Spirit.

Sources: ggg:feed:683:L808, pob2:TreeData/1_0/tree.json:L1/nodes/14793

## Block chance and Turtle Charm
- Hits can be blocked unless explicitly unblockable. The default maximum block chance is 50%. Warbringer’s Turtle Charm sets it to 75% and makes you take 15% of blocked hit damage. Patch 1.0.0c corrected the Forsaken Hulk and Filthy First-born slams.

Sources: ggg:feed:683:L591, pob2:TreeData/1_0/tree.json:L1/nodes/52068, ggg:archive:3826682:L176, ggg:archive:3826682:L177, ggg:archive:3826682:L178, ggg:feed:12865:L115, ggg:feed:12865:L116

## Parried debuff
- PoB2 calculates the Parried debuff as more damage taken from its base magnitude and magnitude modifier.

Sources: pob2:Modules/CalcOffence.lua:L6841

## Critical Weakness stacks
- Critical Weakness adds +1% to total Critical Hit Chance per stack, lasts eight seconds by default and caps at ten stacks. Percentage crit modifiers do not scale that addition.

Sources: ggg:feed:683:L549

## Chaos Inoculation and CI stun threshold
- PoB2 uses pre-CI Life for the default stun threshold. Setting Life to 1 does not set the stun or ailment threshold. Mana and Energy Shield modifiers are optional. Chaos Inoculation grants immunity to Chaos Damage and Bleeding.

Sources: pob2:Modules/CalcDefence.lua:L2726, pob2:Modules/CalcDefence.lua:L2727, pob2:Modules/CalcDefence.lua:L2728, ggg:archive:3932540:L759, pob2:TreeData/1_0/tree.json:L1/nodes/56349

## Stone Rune thresholds
- Stone Runes in armour grant flat +50/80/110/140 to both Stun and Ailment Threshold. A regular Stone Rune grants +80 to both.

Sources: ggg:feed:683:L1460

## Ignite base duration
- Ignite lasts 5 seconds by default.

Sources: ggg:feed:683:L542

## Chill limit and Heavy Snows
- PoB2 sets the base Chill limit to one. Stormweaver’s Heavy Snows lets two of your Chills affect the same target.

Sources: pob2:Modules/CalcSetup.lua:L65, pob2:TreeData/1_0/tree.json:L1/nodes/61985

## Incision support
- Incision support is no longer obtainable. Tree sources were removed and the specified jewel and desecrated modifiers can no longer roll.

Sources: ggg:feed:683:L816, ggg:feed:683:L1256, ggg:feed:683:L1588, ggg:feed:683:L1593

## Bleeding duration and damage
FAQ: What is the base duration of Bleeding?
- Bleeding lasts 8 seconds on monsters and 5 seconds on players and minions by default. Each second it deals 30% of the inflicting hit’s pre-mitigation Physical Damage.

Sources: ggg:feed:683:L540, ggg:feed:683:L541

## Pathfinder and Overwhelming Toxicity
- Overwhelming Toxicity doubles the number of the Pathfinder’s simultaneous Poisons on a target and gives 50% less Poison duration.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/29074

## Poison base duration
- Poison lasts 4 seconds by default.

Sources: ggg:feed:683:L537

## Corrupted Blood on block
- The reworked on-block modifier inflicts Corrupted Blood equal to 200% of the user’s maximum Life.

Sources: ggg:feed:683:L195

## Corrupted Blood and recovery
- Corrupted Blood adds Life loss when taking damage, doubling only the loss matched by removable Corrupted Blood. The inflicting hit cannot consume it and excess Life recovery clears it harmlessly.

Sources: ggg:feed:683:L534

## Withered stacks
- Each Withered stack gives 5% increased damage over time taken, up to 10 stacks for 50% at base magnitude.

Sources: ggg:feed:683:L558

## Amulet affix for all Spell Skill levels
- The natural amulet modifier to Level of all Spell Skills is a suffix. It grants +1 at item level 10, +2 at 41 or +3 at 75. Only modifiers with positive generation weight can roll.

Sources: pob2:Data/ModItem.lua:L785, pob2:Data/ModItem.lua:L786, pob2:Data/ModItem.lua:L787, pob2:Data/ModItem.lua:L861, pob2:Data/ModItem.lua:L864, pob2:Data/ModItem.lua:L868, ggg:feed:683:L1364, ggg:feed:683:L1366, ggg:feed:683:L1369

## Staff affix for all Spell Skill levels
- On a staff, Spell Skill levels are prefixes capped at +4 to all or +5 to a specific group.

Sources: pob2:Data/ModItem.lua:L785, pob2:Data/ModItem.lua:L786, pob2:Data/ModItem.lua:L787, pob2:Data/ModItem.lua:L861, pob2:Data/ModItem.lua:L864, pob2:Data/ModItem.lua:L868, ggg:feed:683:L1364, ggg:feed:683:L1366, ggg:feed:683:L1369, ggg:feed:683:L1365, ggg:feed:683:L1367

## Wand affix for all Spell Skill levels
- On a wand, Spell Skill levels are prefixes capped at +3 to all or +4 to a specific group.

Sources: pob2:Data/ModItem.lua:L785, pob2:Data/ModItem.lua:L786, pob2:Data/ModItem.lua:L787, pob2:Data/ModItem.lua:L861, pob2:Data/ModItem.lua:L864, pob2:Data/ModItem.lua:L868, ggg:feed:683:L1364, ggg:feed:683:L1366, ggg:feed:683:L1369, ggg:feed:683:L1365, ggg:feed:683:L1367

## Focus affix for all Spell Skill levels
- On a focus, the natural prefix grants up to +1 to Level of all Spell Skills.

Sources: pob2:Data/ModItem.lua:L785, pob2:Data/ModItem.lua:L786, pob2:Data/ModItem.lua:L787, pob2:Data/ModItem.lua:L861, pob2:Data/ModItem.lua:L864, pob2:Data/ModItem.lua:L868, ggg:feed:683:L1364, ggg:feed:683:L1366, ggg:feed:683:L1369, ggg:feed:683:L1365, ggg:feed:683:L1367

## Focus T1 Cast Speed
- The Tier 1 focus modifier grants 28–30% increased Cast Speed.

Sources: ggg:feed:683:L1603

## Wand T1 Cast Speed
- The Tier 1 wand modifier grants 28–30% increased Cast Speed.

Sources: ggg:feed:683:L1603

## Amulet T1 Spell Damage
- The Tier 1 amulet modifier grants 39–45% increased Spell Damage.

Sources: ggg:feed:683:L1597

## Martial weapon local critical chance
- New Martial Weapon critical chance modifiers are local increases, 57–66% at Tier 1. Existing items are unaffected.

Sources: ggg:feed:683:L1565

## Two-handed martial weapon damage
- Affected two-handed martial weapons deal about 1.3 times the damage of one-handed weapons.

Sources: ggg:feed:683:L1475

## Overwriting socketed runes
- A socketable such as a rune can be overwritten by putting another socketable in that socket.

Sources: ggg:archive:3696353:L99

## Body Rune
- A normal Body Rune grants +45 maximum Energy Shield in a wand or staff, or +60 maximum Life in armour.

Sources: ggg:feed:683:L1454

## Rune tiers and equipment sockets
- Lesser, Normal, Greater and Perfect Iron Runes grant 14%, 16%, 18% and 20% increased Physical Damage on martial weapons or increased Armour, Evasion and Energy Shield on armour.

Sources: pob2:Data/ModRunes.lua:L2407, pob2:Data/ModRunes.lua:L2452, pob2:Data/ModRunes.lua:L1741, pob2:Data/ModRunes.lua:L1786, pob2:Data/ModRunes.lua:L3073, pob2:Data/ModRunes.lua:L3118, pob2:Data/ModRunes.lua:L3739, pob2:Data/ModRunes.lua:L3784

## Iron Rune bonded modifier on wand or staff
- The bonded Iron Rune modifier grants +15% increased Immobilisation Buildup on a wand or staff. The regular Spell Damage modifiers across tiers are 25/40/50/60% increased Spell Damage.

Sources: ggg:feed:683:L1457, ggg:feed:683:L1458

## Soul Core of Jiquani
- Soul Core of Jiquani in a martial weapon recovers 5% of maximum Life on kill. Limit one.

Sources: ggg:archive:4000864:L85, pob2:Data/ModRunes.lua:L828, pob2:Data/ModRunes.lua:L829, pob2:Data/ModRunes.lua:L833

## Soul Core of Zalatl
- Soul Core of Zalatl in a helmet grants 5% increased maximum Mana. Limit one.

Sources: ggg:archive:4000864:L93, pob2:Data/ModRunes.lua:L854, pob2:Data/ModRunes.lua:L867, pob2:Data/ModRunes.lua:L871

## Jeweller's Orb support sockets
- A Perfect Jeweller's Orb sets a Skill Gem to 5 support sockets even from 2. Lesser, Greater and Perfect Jeweller's Orbs can also increase sockets on all skills granted by an item. They do not link body armour sockets.

Sources: ggg:archive:3740562:L533, ggg:archive:3932540:L577

## Gem reshaping and socket reset
- The Hooded One reshapes eligible skill and support gems for gold into the matching uncut type and level. Reshaping a skill gem with added support sockets resets it to 2 sockets. Check the warning before confirming. Supports have tiers.

Sources: ggg:feed:683:L826, ggg:feed:12865:L68, ggg:archive:3826682:L51, ggg:archive:3826682:L52

## Support gem copy limits
- The ordinary support-gem one-copy restriction per character was removed. Supports have tiers, and Lineage copy rules have separate exceptions.

Sources: ggg:archive:3826682:L51, ggg:archive:3826682:L52, ggg:archive:3883495:L383

## Atziri’s Lineage supports
- Atziri’s Communion and Atziri’s Impatience are Lineage Support Gems. Impatience supports skills you use yourself.

Sources: ggg:archive:3949197:L23, pob2:Data/Skills/sup_int.lua:L693, ggg:archive:3935437:L20, pob2:Data/Skills/sup_dex.lua:L430

## Solus Ipse Lineage copies
- Solus Ipse allows two additional copies of each Lineage Support Gem in different skills.

Sources: ggg:archive:3883495:L383, pob2:Data/Uniques/helmet.lua:L661

## Mirage Deadeye
- While Mirage Deadeye is active, firing a projectile attack triggers a Mirage that uses socketed projectile attacks briefly.

Sources: pob2:Data/Skills/other.lua:L11416, pob2:Data/Skills/other.lua:L11421

## Sniper’s Mark Frenzy Charges
- Consuming Sniper’s Mark on a Unique monster grants three Frenzy Charges.

Sources: ggg:feed:683:L872

## Added Attack Time and Stampede
- Added Attack Time replaces Total Attack Time on affected skills and benefits from global attack speed modifiers. Stampede’s windup does not scale with attack speed.

Sources: ggg:feed:683:L827, ggg:feed:683:L951

## Cooldown timing and bypass
- Most cooldowns start when the effect begins, so interruption beforehand no longer starts them. Bypassing a cooldown restarts it.

Sources: ggg:feed:683:L828, ggg:feed:683:L829, ggg:feed:683:L830

## Totem skill and placement Mana costs
- Players pay for each use of a skill by a totem. Placement is separate, and Ancestral Warrior Totem no longer costs Mana to place.

Sources: ggg:feed:683:L843, ggg:feed:683:L939

## Molten Fissure aftershocks
- Molten Fissure aftershocks have a 0.5-second minimum interval and deal 70% less damage.

Sources: ggg:feed:683:L847

## Companion revival timer
- Companions revive on a separate 15-second timer. Other reviving minions retain a 7.5-second timer.

Sources: ggg:feed:683:L579

## Herald Spirit reservation
- Herald of Ash, Herald of Ice and Herald of Thunder each have 30 base Spirit reservation in PoB2.

Sources: pob2:Data/Skills/act_str.lua:L7311, pob2:Data/Skills/act_str.lua:L7341, pob2:Data/Skills/act_int.lua:L12287, pob2:Data/Skills/act_int.lua:L12317, pob2:Data/Skills/act_dex.lua:L3506, pob2:Data/Skills/act_dex.lua:L3536

## Blasphemy Spirit reservation
- Blasphemy’s base reservation is 60 Spirit per socketed curse.

Sources: pob2:Data/Skills/act_int.lua:L951, pob2:Data/Skills/act_int.lua:L955, pob2:Data/Skills/act_int.lua:L1019

## Mirage, Conflux and Invocation Spirit costs
- Projected Mirage, Elemental Conflux, Elemental Invocation and Feral Invocation each have 60 base Spirit reservation in PoB2.

Sources: pob2:Data/Skills/act_dex.lua:L4916, pob2:Data/Skills/act_dex.lua:L4935, pob2:Data/Skills/act_int.lua:L5817, pob2:Data/Skills/act_int.lua:L5831, pob2:Data/Skills/act_int.lua:L5940, pob2:Data/Skills/act_int.lua:L5953, pob2:Data/Skills/act_str.lua:L5109, pob2:Data/Skills/act_str.lua:L5126

## Barrier Invocation Spirit reservation
- Barrier Invocation reserves 30 base Spirit.

Sources: ggg:archive:3883495:L277, pob2:Data/Skills/act_int.lua:L721, pob2:Data/Skills/act_int.lua:L734

## Reaper’s Invocation
- Reaper’s Invocation has 30 base Spirit reservation in PoB2. It gains Energy on melee attack kills and triggers socketed spells when used with enough Energy.

Sources: pob2:Data/Skills/act_int.lua:L17564, pob2:Data/Skills/act_int.lua:L17568, pob2:Data/Skills/act_int.lua:L17577, pob2:Data/Skills/act_int.lua:L17578, pob2:Data/Skills/act_int.lua:L17579, pob2:Data/Skills/act_int.lua:L17580, pob2:Data/Skills/act_int.lua:L17581, pob2:Data/Skills/act_int.lua:L17582, pob2:Data/Skills/act_int.lua:L17583, pob2:Data/Skills/act_int.lua:L17584, pob2:Data/Skills/act_int.lua:L17585, pob2:Data/Skills/act_int.lua:L17586, pob2:Data/Skills/act_int.lua:L17587, pob2:Data/Skills/act_int.lua:L17588, pob2:Data/Skills/act_int.lua:L17589, pob2:Data/Skills/act_int.lua:L17590, pob2:Data/Skills/act_int.lua:L17591, pob2:Data/Skills/act_int.lua:L17592, pob2:Data/Skills/act_int.lua:L17593, pob2:Data/Skills/act_int.lua:L17594, pob2:Data/Skills/act_int.lua:L17595, pob2:Data/Skills/act_int.lua:L17596, pob2:Data/Skills/act_int.lua:L17597, pob2:Data/Skills/act_int.lua:L17598, pob2:Data/Skills/act_int.lua:L17599, pob2:Data/Skills/act_int.lua:L17600, pob2:Data/Skills/act_int.lua:L17601, pob2:Data/Skills/act_int.lua:L17602, pob2:Data/Skills/act_int.lua:L17603, pob2:Data/Skills/act_int.lua:L17604, pob2:Data/Skills/act_int.lua:L17605, pob2:Data/Skills/act_int.lua:L17606, pob2:Data/Skills/act_int.lua:L17607, pob2:Data/Skills/act_int.lua:L17608, pob2:Data/Skills/act_int.lua:L17609, pob2:Data/Skills/act_int.lua:L17610, pob2:Data/Skills/act_int.lua:L17611, pob2:Data/Skills/act_int.lua:L17612, pob2:Data/Skills/act_int.lua:L17613, pob2:Data/Skills/act_int.lua:L17614, pob2:Data/Skills/act_int.lua:L17615, pob2:Data/Skills/act_int.lua:L17616

## Invocation Energy and activation
- Barrier, Elemental, Reaper’s and Feral Invocations are used after gathering sufficient Energy. The first three trigger spells and Feral creates attacking visages.

Sources: pob2:Data/Skills/act_int.lua:L721, pob2:Data/Skills/act_int.lua:L725, pob2:Data/Skills/act_int.lua:L5940, pob2:Data/Skills/act_int.lua:L5944, pob2:Data/Skills/act_int.lua:L17564, pob2:Data/Skills/act_int.lua:L17568, pob2:Data/Skills/act_str.lua:L5109, pob2:Data/Skills/act_str.lua:L5113

## Cast on Elemental Ailment, Critical and Dodge
- Cast on Elemental Ailment, Cast on Critical and Cast on Dodge each reserve 100 base Spirit and trigger socketed spells at maximum Energy. Cast on Elemental Ailment combines Cast on Freeze, Cast on Shock and Cast on Ignite. It gains Energy from those ailments and was introduced with a minimum level of 14.

Sources: pob2:Data/Skills/act_int.lua:L2534, pob2:Data/Skills/act_int.lua:L2538, pob2:Data/Skills/act_int.lua:L2548, pob2:Data/Skills/act_int.lua:L2068, pob2:Data/Skills/act_int.lua:L2072, pob2:Data/Skills/act_int.lua:L2082, pob2:Data/Skills/act_int.lua:L2304, pob2:Data/Skills/act_int.lua:L2308, pob2:Data/Skills/act_int.lua:L2318, ggg:archive:3826682:L341, ggg:feed:683:L1036

## Infiltrator and Prospero’s Blade
- With Prospero’s Blade allocated, slain Unique bosses drop Prospero’s Coins. Up to two coins can be equipped.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/1053

## Infiltrator and Expert Planning
- Expert Planning grants +1 cooldown use to non-instant skills with cooldowns and 30% increased cooldown recovery rate.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/58418

## Infiltrator and Perfect Crime
- Perfect Crime grants Scapegoat and sends 20% of hit damage to the nearest Shade’s Life before you.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/1226

## Infiltrator and The Grand Heist
- The Grand Heist offers Maligaro’s Perfection, Izaro’s Prototype or Cadigan’s Masterwork.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/42151

## Target — The Lord’s Labyrinth
- Target: The Lord’s Labyrinth grants Dart Traps and triggers them when one of your Hazards detonates. Izaro’s Prototype is a Grand Heist choice.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/38263, pob2:TreeData/1_0/tree.json:L1/nodes/42151

## Witch minion starting option
- The Witch option on PoB2 node 10192 grants minions 10% increased damage.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/10192

## Shared Teachings
- Shared Teachings grants Dreamer’s Path, which swaps you to the Keeper of the Flame’s position and explodes the body left behind.

Sources: ggg:feed:683:L763

## Herald of the Dreamer
- Herald of the Dreamer grants Dreamer’s Wrath to trigger Herald explosions on living targets affected by Decay.

Sources: ggg:feed:683:L764

## Inner Turmoil
- Inner Turmoil was removed from the Ascendancy tree.

Sources: ggg:feed:683:L770

## Unbound Avatar
- Unbound Avatar grants 50% more Elemental Damage while Unbound.

Sources: ggg:feed:683:L784

## Sorceress starting attributes
- PoB2’s Sorceress starts with 15 Intelligence, 7 Strength and 7 Dexterity.

Sources: pob2:TreeData/1_0/tree.json:L1/classes/7

## Passive tree jewel sockets
- The 63 tree jewel sockets appear behind notables and on connections between tree sections, off the main attribute highways.

Sources: ggg:feed:683:L790

## Maximum charge passives
- The tree lost maximum Endurance, Frenzy and Power Charge sources except former +2 notables, which now grant +1.

Sources: ggg:feed:683:L812

## Withering Disintegration
- Withering Disintegration makes your Withered also increase Chaos Hit Damage taken and prevents you dealing damage over time.

Sources: ggg:feed:683:L806, pob2:TreeData/1_0/tree.json:L1/nodes/59451

## Dance with Death removal
- Dance with Death was removed. Existing items with the keystone receive Withering Disintegration instead.

Sources: ggg:feed:683:L811

## Hollow Palm and unarmed attacks
- With both hands empty, affected unarmed quarterstaff attacks gain +0.1% Critical Hit Chance per 10 Item ES and 1% more Attack Speed per 75 Item Evasion on equipped armour.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/64601

## Endgame attempts and revives
- The respawn update introduced up to six total attempts on entering endgame, fewer with more Waystone modifiers. Portals represent revives. Specific maps can now fail on death.

Sources: ggg:archive:3740562:L57, ggg:archive:3740562:L58, ggg:archive:3740562:L59, ggg:feed:683:L1632, ggg:feed:683:L1624

## Crisis Fragment and Origin drop scaling
- Crisis Fragment and Origin Cradle/Spark drop chances scale with Waystone chance on the Waystone itself. The tablet modifier for increased Waystones found in area no longer scales these drops.

Sources: ggg:feed:683:L1623

## Act 5 bosses in endgame maps
- Patch 1.0.0c re-enabled Cabaret, Cloister, Colony, Domicile, Ghetto, Mausoleum, Mezzanine, Plaza, Septic and Wharf with endgame versions of Act 5 bosses.

Sources: ggg:feed:12865:L29, ggg:feed:12865:L30, ggg:feed:12865:L31, ggg:feed:12865:L32, ggg:feed:12865:L33, ggg:feed:12865:L34, ggg:feed:12865:L35, ggg:feed:12865:L36, ggg:feed:12865:L37, ggg:feed:12865:L38, ggg:feed:12865:L39

## Atlas hideouts
- Estate, Farmlands and Prison Hideouts are enabled as random Atlas finds.

Sources: ggg:feed:12865:L40, ggg:feed:12865:L41, ggg:feed:12865:L42, ggg:feed:12865:L43

## Act 2 Deshar exit
- Deshar has an exit to Path of Mourning.

Sources: ggg:feed:683:L1836

## Act 4 Blind Beast and Dark Mists
- The Blind Beast drops a Blank Greater Rune, exchangeable with Dannig in Kingsmarch for a Greater Rune from a selection. It no longer grants character power. Dark Mists grants the Mist-shrouded Tome worth two Weapon Set Passive Skill Points.

Sources: ggg:archive:3883495:L701, ggg:archive:3883495:L702, ggg:archive:3893204:L72

## Act 4 Shark Fin and Karui Lesson
- Bring the Shark Fin from Whakapanu Island to Kaimana in Kingsmarch for a Karui Lesson, with no passive points. Kaom's Lesson grants 30% increased Armour, Evasion and Energy Shield. Rakiata's Lesson applies 15% of Armour to elemental damage, grants Deflection Rating equal to 12% of Evasion Rating and gives 12% faster start of Energy Shield Recharge.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/61963

## Act 4 Goddess of Justice
- Goddess of Justice offers 30% increased Life Recovery from Flasks or 30% increased Mana Recovery from Flasks.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/64768

## The Ruins of Kingsmarch
- The endgame hub is The Ruins of Kingsmarch, also listed as Ruins of Kingsmarch.

Sources: ggg:archive:3932540:L54, ggg:feed:683:L1640

## Shoreline Hideout and Hostile Takeover
- Shoreline Hideout is unlockable through gameplay and has a world map icon. Speak to Ange in any of your hideouts to complete Hostile Takeover.

Sources: ggg:archive:3932540:L840, ggg:archive:3851277:L32, ggg:archive:4013657:L2

## Deserted Post
- In Act 4, finish Dannig's Expedition encounter at Plunder's Point to reach Deserted Post and speak to Farrow. The old multi-act league quest has ended.

Sources: ggg:archive:4000864:L180

## Act 3 Ancient Beacons
- Energise the 6 Ancient Beacons in Act 3 for Energised Crystals and access to the Vaal Ruins, where you can open the Temple of Atziri.

Sources: ggg:archive:3932540:L161, ggg:archive:3980516:L61, ggg:feed:683:L1866

## Simulacrum waves and Deliriousness
- The standard Simulacrum has 7 waves. It spawns at 100% Deliriousness in the fog bank and scales from 100% to 200%. Non-quest Simulacrums on Atlas point nodes are exempt from the entry threshold. Pack count stops scaling above 100%.

Sources: ggg:archive:3932540:L115, ggg:archive:3968601:L17, ggg:archive:3968601:L18, ggg:archive:3955108:L4, ggg:archive:4000864:L131

## Rite of the Nameless
- The Head of the King starts the Rite of the Nameless in Caer Tarth. The Rite spans five maps, each awarding a key component. Using multiple Ritual Tablets adds an altar where possible and increases Viridian Wildwood Wisp quantity.

Sources: ggg:archive:3932540:L152, ggg:archive:3932540:L153, ggg:archive:3932540:L154, ggg:archive:3932540:L155, ggg:archive:4000864:L29

## Gemcrust Skull and Mysterious Vial nodes
- PoB2’s 1.0 tree marks Gemcrust Skull (55625) and Mysterious Vial (48343) as freely allocated quest rewards.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/55625, pob2:TreeData/1_0/tree.json:L1/nodes/48343

## Mageblood Legacy options
- Mageblood has Legacy options including Bismuth, Gold, Quicksilver, Silver and Sulphur.

Sources: pob2:Data/Uniques/belt.lua:L263, pob2:Data/Uniques/belt.lua:L266, pob2:Data/Uniques/belt.lua:L297, pob2:Data/Uniques/belt.lua:L299, pob2:Data/Uniques/belt.lua:L302, pob2:Data/Uniques/belt.lua:L305, pob2:Data/Uniques/belt.lua:L307

## Elemental penetration and resistance
- Ordinary penetration stops at zero. Leopold’s Applause allows elemental penetration to −50%. Other effects can lower resistance directly, including Xoph’s Blood giving enemies in Presence −25% Fire Resistance.

Sources: pob2:Modules/CalcOffence.lua:L487, pob2:Modules/CalcOffence.lua:L488, pob2:Modules/CalcOffence.lua:L4557, pob2:Modules/CalcOffence.lua:L4626, pob2:Modules/CalcOffence.lua:L4627, pob2:Data/Uniques/gloves.lua:L242, pob2:Data/Uniques/gloves.lua:L249, pob2:Data/Uniques/amulet.lua:L436, pob2:Data/Uniques/amulet.lua:L441, pob2:Data/Uniques/amulet.lua:L452

## Voices jewel sockets
- Voices has variants allocating two, three or four Sinister Jewel sockets. Time-Lost jewels have their own modifiers.

Sources: pob2:Data/Uniques/jewel.lua:L92, pob2:Data/Uniques/jewel.lua:L94, pob2:Data/Uniques/jewel.lua:L95, pob2:Data/Uniques/jewel.lua:L96, pob2:Data/Uniques/jewel.lua:L99, pob2:Data/Uniques/jewel.lua:L100, pob2:Data/Uniques/jewel.lua:L101, ggg:feed:683:L1574

## Charge Regulation
- Charge Regulation grants buffs based on active charges and consumes charges periodically while active.

Sources: pob2:Data/Skills/act_int.lua:L3132, pob2:Data/Skills/act_int.lua:L3136, pob2:Data/Skills/act_int.lua:L3137

## Blink and dodge roll
- Blink is a persistent reservation skill that replaces dodge roll with a short-cooldown teleport spell.

Sources: pob2:Data/Skills/act_int.lua:L1194, pob2:Data/Skills/act_int.lua:L1198, pob2:Data/Skills/act_int.lua:L1199

## Passive point respec cost
- Passive point refunds cost Gold and scale with character level. Patch 0.1.0e flattened the curve, generally cutting costs by about 40–50% from early to mid endgame.

Sources: ggg:archive:3645467:L4

## Iron Reflexes
- Iron Reflexes converts Evasion Rating to Armour. PoB2 transfers the base value and scales the converted amount with the destination Armour modifiers.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/28492, pob2:Modules/CalcDefence.lua:L1359, pob2:Modules/CalcDefence.lua:L1360, pob2:Modules/CalcDefence.lua:L1402, pob2:Modules/CalcDefence.lua:L1406, pob2:Modules/CalcDefence.lua:L1408, pob2:Modules/CalcDefence.lua:L1449, pob2:Modules/CalcDefence.lua:L1451

## Ghostwrithe and Eldritch Battery
- Current Ghostwrithe converts 35% of maximum Life to ES, while 50% is a legacy variant. PoB2 processes ES before Life, so ES added by that Life conversion does not pass through Eldritch Battery again.

Sources: pob2:Data/Uniques/body.lua:L447, pob2:Data/Uniques/body.lua:L449, pob2:Data/Uniques/body.lua:L450, pob2:Data/Uniques/body.lua:L451, pob2:Data/Uniques/body.lua:L454, pob2:Data/Uniques/body.lua:L455, pob2:Data/Uniques/body.lua:L456, pob2:TreeData/1_0/tree.json:L1/nodes/57513, pob2:Modules/CalcDefence.lua:L1361, pob2:Modules/CalcDefence.lua:L1362, pob2:Modules/CalcDefence.lua:L1363, pob2:Modules/CalcDefence.lua:L1391, pob2:Modules/CalcDefence.lua:L1392, pob2:Modules/CalcDefence.lua:L1427, pob2:Modules/CalcDefence.lua:L1428, pob2:Modules/CalcDefence.lua:L1429, pob2:Modules/CalcDefence.lua:L1430, pob2:Modules/CalcDefence.lua:L1431, pob2:Modules/CalcDefence.lua:L1432, pob2:Modules/CalcDefence.lua:L1433

## Chaos damage against Energy Shield
- PoB2 normally applies a twofold ES loss multiplier to Chaos damage reaching Energy Shield. Bypass and modifiers disabling the multiplier are separate checks.

Sources: pob2:Modules/CalcDefence.lua:L3198, pob2:Modules/CalcDefence.lua:L3208, pob2:Modules/CalcDefence.lua:L3209, pob2:Modules/CalcDefence.lua:L3222

## Maximum Life passives
- The main tree includes connected nodes each granting 2% increased maximum Life. Unbending, Behemoth and Goring each grant 3% and the Life Leech and Life node grants 1%. The Mysterious Vial separately grants 5%.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/1352, pob2:TreeData/1_0/tree.json:L1/nodes/5642, pob2:TreeData/1_0/tree.json:L1/nodes/9583, pob2:TreeData/1_0/tree.json:L1/nodes/47316, pob2:TreeData/1_0/tree.json:L1/nodes/48343, pob2:TreeData/1_0/tree.json:L1/nodes/55613, pob2:TreeData/1_0/tree.json:L1/nodes/13311, pob2:TreeData/1_0/tree.json:L1/nodes/38489

## Added damage effectiveness
- GGG specifies added attack damage effectiveness for individual Concoctions. PoB2’s historical Heated spell prefix has zero generation weight. Check each skill’s scaling individually.

Sources: ggg:feed:683:L699, ggg:feed:683:L703, ggg:feed:683:L707, ggg:feed:683:L708, pob2:Data/ModItem.lua:L1697

## Dialla's Desire
- Dialla's Desire is a Lineage Support for skills with levels. PoB2 grants the supported active gem +1 level, +5% Quality and −10% cost and reservation multipliers.

Sources: pob2:Data/Skills/sup_int.lua:L3031, pob2:Data/Skills/sup_int.lua:L3032, pob2:Data/Skills/sup_int.lua:L3039, pob2:Data/Skills/sup_int.lua:L3042, pob2:Data/Skills/sup_int.lua:L3052, pob2:Data/Skills/sup_int.lua:L3053

## Market search shortcuts
- GGG’s market search can populate item filters with Shift+Alt+click, or by holding Y or Triangle on controller.

Sources: ggg:archive:3932540:L350

## Expedition vendors and Recombinator
- GGG disabled the Recombinator and ended hideout invitations by speaking to Rog, Gwennen, Dannig or Tujen. The core Expedition system includes Farrow, who can be invited after unlocking the Anvil.

Sources: ggg:archive:3932540:L204, ggg:archive:3932540:L210, ggg:archive:3932540:L211, ggg:archive:4000864:L97, ggg:archive:4000864:L107, ggg:archive:4000864:L108

## Knight and Esteemed Mentor
- The Knight’s Esteemed Mentor notable grants the Summon Squire skill.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/52006

## Cast on Critical Energy
- Cast on Critical gains Energy on critical hits and triggers socketed spells at maximum Energy. PoB2 counts 10 Energy per 0.1 s of base cast time and weights added cast time twice in that calculation.

Sources: pob2:Data/Skills/act_int.lua:L2068, pob2:Data/Skills/act_int.lua:L2072, pob2:Data/Skills/act_int.lua:L2136, pob2:Data/Skills/act_int.lua:L2141, pob2:Data/Skills/act_int.lua:L2252, pob2:Modules/CalcTriggers.lua:L58, pob2:Modules/CalcTriggers.lua:L59, pob2:Modules/CalcTriggers.lua:L60, pob2:Modules/CalcTriggers.lua:L61, ggg:feed:683:L842

## Crimson Assault
- Crimson Assault aggravates inflicted Bleeding, sets its base duration to one second and grants 50% more Bleeding magnitude.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/9085, ggg:feed:683:L540, ggg:feed:683:L541

## Mind Over Matter
- Mind Over Matter takes all damage from Mana before Life and gives 50% less Mana Recovery Rate.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/45918

## Eldritch Battery
- Eldritch Battery converts 100% of maximum Energy Shield to maximum Mana and doubles Mana costs.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/57513

## Six-act campaign
- Cruel was removed in 0.3.0. Acts 5 and 6 replace the temporary Interludes. Existing characters lost the Qimah Seven Pillar bonus.

Sources: ggg:archive:3826682:L34, ggg:feed:683:L3, ggg:feed:683:L4, ggg:feed:683:L8, ggg:feed:683:L587

## Grim Feast and Grim Resurrection
- Grim Feast was re-enabled and reworked. Remnants from dead reviving minions store Life for Grim Resurrection, replacing the former Energy Shield effect.

Sources: ggg:archive:3826682:L77, ggg:feed:683:L1788, pob2:Data/Skills/act_int.lua:L11690, pob2:Data/Skills/act_int.lua:L11694, ggg:archive:3740562:L330

## Passive tree changes
- The passive tree lost almost all increased critical chance sources and sources of Bleeding, Poison, Armour Break, Blind, Daze and Impale.

Sources: ggg:feed:683:L815, ggg:feed:683:L816, ggg:feed:683:L817

## Removed skill cooldowns
- Flameblast, Eye of Winter, Snap and Lightning Conduit had their cooldowns removed.

Sources: ggg:feed:683:L918

## Pragmatism Charm Slots
- Reworked Pragmatism grants one to three Charm Slots. Charms cannot be used and equipped charms determine Wildwood Empowerment bonuses.

Sources: ggg:feed:683:L272, ggg:feed:683:L273, ggg:feed:683:L276, ggg:feed:683:L277

## Duplicate Skill Gems
- Duplicate copies of a Skill Gem cannot occupy main skill sockets. Granted skills and skills inside Persistent Buff gems are excluded. Spectres and Tamed Beasts are limited to one of each monster kind.

Sources: ggg:archive:3826682:L147

## Modifier tiers
- Smaller modifier tier numbers are stronger, with Tier 1 the best available tier.

Sources: ggg:archive:3787044:L10

## Sanctification and numeric corruption
- The numeric corruption outcome and Sanctification multiply current modifier values. Sanctification’s intended range is 78%–122%.

Sources: ggg:archive:3932540:L582, ggg:archive:3932540:L583, ggg:feed:683:L1822

## Perfect Essence of Sorcery
- Perfect Essence of Sorcery works only on wands and staves. A focus is ineligible.

Sources: ggg:archive:3883495:L579

## Impale stack limit
- Impale has a default limit of 20 stacks.

Sources: ggg:feed:683:L553

## Amanamu’s Void Omens
- Amanamu’s Void Omens are chance drops. Abyssal Omens scale with quantity modifiers and have a lower base chance.

Sources: ggg:feed:683:L1643

## Pledge of Absolution
- Aerisvane’s Wings was renamed Pledge of Absolution.

Sources: ggg:feed:683:L1929

## Eternal Youth
- Eternal Youth makes Life recharge instead of Energy Shield and gives 50% less Life Recovery from Flasks.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/33404

## Lingering Illusion
- Lingering Illusion must be destroyed by an enemy to drop a five-second Remnant. Picking it up grants a Power Charge.

Sources: ggg:archive:3883495:L316

## Companion defences
- GGG corrected Companion base maximum resistances to 75% and base maximum block chance to 50%.

Sources: ggg:feed:683:L1761

## Bleed and Poison supports
- Bleed I–IV and Poison I–III are no longer obtainable.

Sources: ggg:feed:683:L1169, ggg:feed:683:L1285

## Chaotic Omens
- Omens of Chaotic Rarity, Quantity, Monsters and Effectiveness are no longer obtainable.

Sources: ggg:feed:683:L1646

## Maximum Charm Slots
- The maximum is 6 Charm Slots. New belt implicits grant 1 or 2.

Sources: ggg:feed:683:L1596, ggg:feed:683:L548

## Choir of the Storm
- Choir of the Storm’s Lightning Bolt is a triggered skill and cannot generate Energy to trigger further skills.

Sources: ggg:archive:3826682:L394, ggg:archive:3932540:L816

## Flammability and Ignite chance
- Fire damage builds Flammability. The resulting magnitude determines Ignite chance, including for the applying hit.

Sources: ggg:archive:3826682:L153, ggg:archive:3826682:L154

## Disciple of Varashta
- Disciple of Varashta is a Sorceress Ascendancy.

Sources: pob2:TreeData/1_0/tree.json:L1/classes/7

## Flask passive durations
- Flask passives formerly granting bonuses during flask effects now grant them for fixed durations.

Sources: ggg:feed:683:L818

## Shadow Ascendancies
- Shadow’s two new full-release Ascendancies are Assassin and Infiltrator.

Sources: ggg:feed:683:L59, ggg:feed:683:L61, ggg:feed:683:L62, ggg:feed:683:L63

## Thunderstep drops
- Patch 1.0.0c fixed a bug preventing Thunderstep Unique Boots from dropping.

Sources: ggg:feed:12865:L131

## Act 6 boss knockback
- GGG fixed knockback of the final Act 6 boss during phase one.

Sources: ggg:feed:8442:L22

## Eternal Life and bypass
- Eternal Life prevents Life changes while ES remains. Current Atziri’s Disdain and Heavy Buffer provide 10% and 5% bypass. PoB2 treats the bypassed share as protected only while this condition holds.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/28431, pob2:TreeData/1_0/tree.json:L1/nodes/27491, pob2:Data/Uniques/helmet.lua:L222, pob2:Data/Uniques/helmet.lua:L225, pob2:Data/Uniques/helmet.lua:L233, pob2:Modules/CalcDefence.lua:L3199, pob2:Modules/CalcDefence.lua:L3200, pob2:Modules/CalcDefence.lua:L3201, pob2:Modules/CalcDefence.lua:L3223

## Shroud weapon requirement
- Shroud requires a dagger in the set used to activate it and enters Stealth while leaving a Shade.

Sources: pob2:Data/Skills/act_int.lua:L31129, pob2:Data/Skills/act_int.lua:L31133, pob2:Data/Skills/act_int.lua:L31135, pob2:Data/Skills/act_int.lua:L31136

## Sacred Flow and empty Charm Slots
- Sacred Flow grants 40 Spirit per empty Charm slot. Three from Pragmatism, two from the belt and one from Clan Relics reach the cap of six. With all empty the bonus is 240 Spirit.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/16204, ggg:feed:683:L548, ggg:feed:683:L1596, ggg:feed:683:L272, ggg:feed:683:L276, ggg:feed:683:L277, pob2:TreeData/1_0/tree.json:L1/nodes/22820

## Essence crafting by rarity
- Lesser, normal and Greater Essences upgrade Magic to Rare with a guaranteed modifier. Perfect and corrupted Essences remove a random modifier from a Rare and add a guaranteed modifier.

Sources: ggg:archive:3826682:L122, ggg:archive:3826682:L123

## Essence of Horror
- The Gloves and Boots modifier grants 60% increased effect of Socketed Items. A Divine Orb can reduce the value on legacy items.

Sources: ggg:archive:3883495:L594

## Perfect Essence of Battle
- Gain +2 to Level of all Attack Skills on bows and one-handed melee weapons, or +3 on two-handed melee weapons and crossbows. The guaranteed modifier replaces a random modifier on a Rare and can cost you a finished prefix.

Sources: ggg:archive:3932540:L605, ggg:archive:3826682:L123

## Fragment Stash Tab
- This tab holds Fragments including Breach Splinters, Simulacrums and Audience with the King, plus Inscribed Ultimatums, Baryas and Tablets.

Sources: ggg:archive:3932540:L348

## Desert Adept and Core Atlas choices
- In Desert areas, Rare Monster Packs have a 15% increased chance of an additional Rare Monster and Rare Monsters have a 20% increased chance of Monster Modifiers. Some difficulty increases on the 75-point Core Atlas tree are optional multi-choice nodes.

Sources: ggg:feed:12865:L64, ggg:feed:683:L1620

## Coat of Red and CI
- Coat of Red has a 25% chance to inflict Bleeding on the wearer when hit. Chaos Inoculation grants Bleeding immunity.

Sources: pob2:TreeData/1_0/tree.json:L1/nodes/56349, pob2:Data/Uniques/body.lua:L569, pob2:Data/Uniques/body.lua:L574

## Dodge roll and sprint controls
- Holding the regular roll input starts a sprint after rolling. Assign the separate roll-only binding to keep holding it without sprinting. It starts unassigned.

Sources: ggg:archive:3932540:L690, ggg:archive:3826682:L145

## Demon Form Life loss
- Each Demonflame costs a flat amount of Life per second based on skill level. At 1 Life you revert to human form. To sustain all 10 stacks, recovery per second must cover 10 times the per-stack loss.

Sources: ggg:archive:3740562:L212, pob2:Data/Skills/other.lua:L4487, pob2:Data/Skills/other.lua:L4492, pob2:Data/Skills/other.lua:L4554, pob2:Data/Skills/other.lua:L4555

## Defiance of Destiny
- Current Defiance of Destiny recovers 20–30% of missing Life before an enemy hit. This applies before each distinct enemy hit and grants zero recovery at full Life.

Sources: pob2:Data/Uniques/amulet.lua:L153, pob2:Data/Uniques/amulet.lua:L158, pob2:Data/Uniques/amulet.lua:L168

## The Surrender and Glancing Blows
- The Surrender recovers 4% of maximum Life on block. Glancing Blows makes evasion unlucky and deflection lucky. It provides neither double block nor a higher block cap.

Sources: pob2:Data/Uniques/shield.lua:L91, pob2:Data/Uniques/shield.lua:L95, pob2:Data/Uniques/shield.lua:L101, pob2:TreeData/1_0/tree.json:L1/nodes/19288, ggg:archive:3826682:L178, ggg:archive:3826682:L292

## Premium to Merchant's Tab conversion
- The Premium-to-Merchant's Tab conversion added in 0.3.0b applies only to Stash Tabs that were upgraded to Premium before the 0.3.0 launch. A Premium Stash Tab bought during 1.0 is not eligible for that conversion.

Sources: ggg:archive:3840893:L15

## Spirit reservation exceptions
- Check each skill. Spectre costs vary. Blasphemy reserves 60 Spirit per curse, Barrier Invocation reserves 30 base Spirit and Embrace the Night removes Spirit.

Sources: pob2:Data/Skills/act_int.lua:L951, pob2:Data/Skills/act_int.lua:L1019, pob2:Data/Skills/act_int.lua:L721, pob2:Data/Skills/act_int.lua:L734, pob2:TreeData/1_0/tree.json:L1/nodes/14793, ggg:feed:683:L960

## Striking Spear Spirit implicit
- The new Striking Spear implicit grants +20 Spirit. Existing items were unaffected.

Sources: ggg:feed:683:L1544

## Support gem attribute requirements
- Items and active gems have their own attribute requirements. Support gems add 5 Strength per red socket, 5 Dexterity per green and 5 Intelligence per blue.

Sources: pob2:Modules/CalcSetup.lua:L2792, pob2:Modules/CalcSetup.lua:L2793, pob2:Modules/CalcSetup.lua:L2795, pob2:Modules/CalcSetup.lua:L2796, pob2:Modules/CalcSetup.lua:L2797, pob2:Modules/CalcPerform.lua:L2165, pob2:Modules/CalcPerform.lua:L2166, pob2:Modules/CalcPerform.lua:L2167, pob2:Modules/CalcPerform.lua:L2168, pob2:Modules/CalcPerform.lua:L2169, pob2:Modules/CalcPerform.lua:L2170, pob2:Modules/CalcPerform.lua:L2175, pob2:Modules/CalcPerform.lua:L2176, pob2:Modules/CalcPerform.lua:L2177, pob2:Modules/CalcPerform.lua:L2178

## Disenchanting a six-mod rare
- Disenchanting a rare with six modifiers gives 2 Regal Shards. This yield is specific to that case.

Sources: ggg:archive:3611708:L8

## Arbiter Atlas points
- The Arbiter of Ash and Arbiter of Divinity grant Atlas Passive Skill Points on every kill.

Sources: ggg:feed:9380:L6

## Exposure
- In Patch 1.0.1, Exposure applies −30% to the relevant elemental resistance for 4 seconds unless otherwise specified. Magic, Rare, and Unique enemies take 15%, 30%, and 50% less effect, respectively.

Sources: ggg:feed:683:L546

## Volatility removal
- Volatility is no longer obtainable. Its sources were removed.

Sources: ggg:feed:683:L545

## Armour damage reduction
- For positive incoming physical hit damage, the reduction fraction is DR_Armour = A / (A + 10 × D_raw). A is Armour and D_raw is the raw hit. Use 10 × D_raw in this formula. The comparison term 12 × D_raw does not apply here. With a 2,000 hit, 20,000 Armour gives 50%, 60,000 gives 75% and 180,000 gives 90%.

Sources: pob2:Modules/Data.lua:L269, pob2:Modules/CalcDefence.lua:L64

## Chance to evade
- For the PoB2 hitChance calculation, Acc is attacking Accuracy and Eva is Evasion Rating. Before rounding, evade % = clamp(100 × (1 − 1.25 × Acc / (Acc + 0.30 × Eva)), 0, 95). At Acc = 3,204 and Eva = 16,020, the fraction is 1 − 4,005 / (3,204 + 4,806) = 0.50. PoB2 uses a separate monsterHitChance function.

Sources: pob2:Modules/CalcDefence.lua:L37, pob2:Modules/CalcDefence.lua:L38, pob2:Modules/CalcDefence.lua:L45

## Chance to deflect
- Acc is Accuracy and Def is Deflection Rating. Before rounding, deflect % = clamp(150 × (1 − Acc / (Acc + 0.12 × Def)), 0, 95). At 95%, Acc / (Acc + 0.12 × Def) = 11/30 at the cap boundary. PoB2 returns zero below 1 Deflection Rating.

Sources: pob2:Modules/CalcDefence.lua:L50, pob2:Modules/CalcDefence.lua:L53, pob2:Modules/CalcDefence.lua:L54, pob2:Modules/Data.lua:L259

## Shock damage scaling
- In the PoB2 Shock effect calculation, D is damage and T is the enemy ailment threshold. The scaling factor is (D/T)^0.4. Multiply it by 50 and the effect modifier for the calculated effect.

Sources: pob2:Modules/CalcOffence.lua:L6192

## Act 3 Mektul and Forgemaster's Bench
Tags: Molten Vault, crafting
Defeat Mektul in The Molten Vault in Act 3 and give the Hammer of Kamasa to Oswald in Ziggurat Encampment to unlock the Forgemaster's Bench. Varric's Reforging Bench in Act 1 is a separate station.

Sources: ggg:feed:683:L1709

## Skill Gems & Support Gems (PoE2 Only)
- A Skill Gem holds its support sockets. Ordinary supports can be reused across different skills. Check Lineage restrictions separately. Reshaping a skill gem resets added sockets to two.

Sources: ggg:archive:3740562:L533, ggg:feed:12865:L68, ggg:archive:3826682:L51, ggg:archive:3883495:L383

## Curse gem level and enemy level (Patch 1.0.1)
- A level 17 Curse can affect enemies up to level 78. Use a level 18 or higher Curse above enemy level 78. Previewing a curse in Path of Building does not bypass that gate.

Sources: ggg:archive:3826682:L1, pob2:Data/Gems.lua:L1

## Spirit cost in Path of Building 2 (Patch 1.0.1)
- Do not treat a tooltip or a skill preview as proof that a linked setup fits. Check the active skill’s actual Spirit cost. A persistent skill can become unavailable once the extra Spirit cost is applied.

Sources: ggg:feed:683:L1, pob2:TreeData/1_0/tree.json:L1

## Patch 1.0.1 changes to skills and passives
- Sevira has 50% more Life, applies Corrupted Blood, and has no revive limit. Entwined Realities uses a Very Large radius. Cyclone damage increased by 28%. Shaper of Storms and Shaper of Winter merged. Enemies no longer extract Impales.
- An open Path of Building issue does not prove it still affects this version. Check the actual calculation against Path of Building 2 v0.28.1.

Sources: ggg:feed:24252:L1, pob2:CHANGELOG.md:L1
