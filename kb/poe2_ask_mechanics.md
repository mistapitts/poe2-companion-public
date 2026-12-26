# Ask AI mechanics — Patch 1.0.0c Hotfix 5 — PoB2 0.27.0

## Oil Barrage — base volley
Tags: Oil Barrage, chaining, projectiles, overlap
In PoB2 0.27.0 (1.0 data), the base volley has no Cannot Chain flag. It still needs a chain source and a valid target. Three sequential shots can hit one boss through overlapping ground impacts. Each circle has a 2.1 m radius. Aim so the boss is inside each circle when it lands.

1 ( X ) -> 2 ( X ) -> 3 ( X ) where X marks the same boss at successive impacts. No six-metre (6 m) ground bounce is established.

Sources: pob2:Data/Skills/act_str.lua:L14465, pob2:Data/Skills/act_str.lua:L14521, ggg:feed:683:L1321

## Empowered Oil Barrage — Cannot Chain
Tags: Oil Barrage, empowered, Ricochet, terrain, bounce
PoB2 0.27.0 (1.0 data) flags Empowered Oil Barrage Cannot Chain. Ricochet grants a terrain chain, so the prohibition applies to it too. A 6 m bounce is unsupported. The three sequential projectiles each impact in a 2.1 m radius. Overlap can hit the same boss repeatedly without chaining. Gather Power Charges first because you cannot gain them during use. The restriction is absent in PoB2 0.24.0 and present in 0.26.0. The patch note addresses Power Charges and leaves the exact chain change date open.

Sources: pob2:Data/Skills/act_str.lua:L14672, pob2:Data/Skills/act_str.lua:L14710, pob2:0.24.0/act_str.lua:L14587, pob2:0.26.0/act_str.lua:L14626, ggg:feed:683:L986, ggg:feed:683:L1321, ggg:0.2.0:L694

## Shockburst Shards crossbow prefixes
Tags: Galvanic Shards, Siege Crossbow, projectile, pulse, lightning, conversion
Galvanic Shards became Shockburst Shards. Old Shockburst Rounds became Galvanic Rounds. The projectile converts 60% physical to Lightning. The pulse adds 40 percentage points for 100% conversion on a shocked enemy. Supply Shock externally. Shards cannot Shock, build Electrocution or chain.
Compare both prefix pairs on one zero-quality Siege Crossbow (24-114 physical). At T1 midpoints use 57.25 flat physical and 174.5% local physical versus 157.5 flat Lightning and 129.5% increased elemental damage with attacks. That elemental increase adds to other increases. Use the prefix calculator for the crossover before skill scaling, mitigation and other gear.

Sources: ggg:feed:683:L910, ggg:feed:683:L919, ggg:feed:683:L1745, pob2:Data/Skills/act_str.lua:L12264, pob2:Data/Skills/act_str.lua:L12322, pob2:Data/Skills/act_str.lua:L12404, pob2:Data/Bases/crossbow.lua:L342, pob2:Data/ModItem.lua:L516, pob2:Data/ModItem.lua:L576, pob2:Data/ModItem.lua:L620, pob2:Data/ModItem.lua:L1449

## Gloves — Melee skill level suffix and Perfect orbs
Tags: gloves, Perfect Orb of Transmutation, Perfect Orb of Augmentation, minimum modifier level
+1 to Level of all Melee Skills starts at item level 5 and +2 at 41 on gloves. +3 at 75 is amulet-only. Perfect Transmutation turns a Normal item Magic with one modifier. Perfect Augmentation needs a Magic item and a free suffix for Melee. Both have a minimum modifier level of 70. A roll floor alone cannot establish which bases accept the currency. Under the reported whole-type exception, removing every tier would preserve the highest eligible glove tier (+2 on eligible ilvl 70+ gloves). This is conditional. Expand the minimum modifier level keyword and test on eligible, expendable 70+ gloves before relying on it. No guaranteed hit or verified odds.

Sources: pob2:Data/ModItem.lua:L934, ggg:0.3.0:L87, ggg:0.5.0:L585, ggg:trade:1008d425f483:L1, ggg:trade:8d4dcbcf454e:L1

## Forgemark and Omen of Whittling
Tags: Forgemaster's Bench, Reforging Bench, fracture, Chaos Orb, unfinished mark, reveal
In PoE 2 1.0 the Forgemaster's Bench is the renamed former Reforging Bench.
1. Separate unfinished marks from revealed fractures. Reveal first at the Forgemaster's Bench if you want the locked fracture. A revealed fractured modifier cannot be removed by Chaos with Whittling.
2. Compare the modifier levels of removable modifiers. Whittling selects the lowest. Item level, tier number and roll value are different. Unfinished priority is unknown. A minimum level for a new roll says nothing about which old modifier is removed. Do not assume inherited level or protection.
3. Activate Whittling, then hover with the Chaos Orb before clicking. Stop if the preview is missing, unclear or targets the wrong modifier. Other removable modifiers are at risk.

Sources: ggg:feed:683:L22, ggg:feed:683:L1714, ggg:trade:dd8f81fa139f:L1, ggg:patch-011:L132, ggg:0.2.0g:L97, pob2:Data/TradeSiteStats.lua:L12718

## Temporal Chains in Blasphemy
Tags: aura effect, curse effect, slow magnitude, jewel
Add curse and slow increases. Include Aura Effect only if the exact jewel text applies to this curse aura. Check the wording and source. The old generic Aura Effect jewel roll has zero weight. Apply Blasphemy's level-dependent less multiplier separately. At level 20 it is 41% less. With 40% curse, 30% slow and a conditional 40% aura, calculate both 2.10 * 0.59 = 1.239 and 1.70 * 0.59 = 1.003. Level 20 Temporal Chains has 59% base slow, giving about 73.1% and 59.2% before target adjustments.

Sources: ggg:0.2.0:L160, ggg:0.2.0:L553, ggg:0.2.0:L824, pob2:Data/ModJewel.lua:L17, pob2:Data/ModJewel.lua:L210, pob2:Data/Skills/act_int.lua:L1149, pob2:Data/Skills/act_int.lua:L1168, pob2:Data/Skills/act_int.lua:L22534, pob2:Modules/CalcPerform.lua:L2756

## Eldritch Battery and The Everlasting Gaze
Tags: ES, Mana, conversion
Convert base Energy Shield including local equipment rolls to base Mana. Increased Mana scales that pool. Gaze gains shield from the combined base before global Mana increases. Global increased Energy Shield scales the gained shield only. Battery doubles Mana costs. Check the actual Gaze roll. A Divine can lower a legacy 30% to the newer 4-6% range.

Sources: pob2:TreeData/1_0/tree.lua:L151937, pob2:Data/Uniques/amulet.lua:L170, ggg:0.2.0:L500

## Flame Breath and Dangerous Blossom
Tags: Wyvern, talisman, leech, conversion
Ordinary Flame Breath converts physical to fire. Gain extra physical separately on the combined damage. With 500 physical and 100 fire, 10% gained gives 600 fire and 60 physical before attack scaling. Physical attack leech needs a source and uses physical damage dealt after mitigation. Check monster leech resistance. Empowering can add Lightning.

Sources: pob2:TreeData/1_0/tree.lua:L44889, pob2:Data/Skills/act_str.lua:L5592, pob2:Data/Skills/act_str.lua:L5624, pob2:Modules/CalcOffence.lua:L4441, ggg:0.5.0:L676

## Amazon Critical Strike and distance
Tags: excess hit chance, accuracy, critical chance
Check allocated passives for Critical Strike (1.0 node 9294), weapon, skill, enemy evasion and distance before diagnosing a character. The node adds 25% of excess attack hit chance to base critical chance. Then apply crit scaling and the usual 100% limit. Accuracy falls linearly from 2 to 9 metres to 90% less. Verify whether the displayed number is excess hit chance or estimated added crit. The standard accuracy calculation approaches 125% hit chance, so 33 points of excess need another modifier or a different reading.

Sources: pob2:TreeData/1_0/tree.lua:L49415, ggg:0.3.0:L186, ggg:0.3.0:L625

## Enhanced Effectiveness and Morior Invictus
Tags: Adaptive Capability, attribute requirements, Strength, refund
Adaptive Capability covers gems only. Morior Invictus requires level 65 and 41 of each attribute. Enhanced Effectiveness doubles inherent bonuses and gives 20% less Attributes. Check all post-refund totals and lost bonuses before spending a refund.

Sources: pob2:TreeData/1_0/tree.lua:L142061, pob2:TreeData/1_0/tree.lua:L154122, pob2:Data/Uniques/body.lua:L1009, pob2:Data/Bases/body.lua:L3994

## Omen of Sanctification eligibility
Tags: rare item, Widowhail, Vaal Orb
The Omen requires a Divine Orb on a Rare item. Widowhail is Unique and ineligible. Numeric corruption and Sanctification multiply current values without a preliminary Divine reroll. Other corruption outcomes can ruin the item.

Sources: ggg:trade:d106cd245655:L1, ggg:0.5.0:L587, pob2:Data/Uniques/bow.lua:L148

## Patch 1.0.1 — Exposure, Withered, Curse levels and Charms
Tags: exposure, withered, curse level, enemy level, charms, spirit
Exposure applies −30% to the relevant elemental resistance for 4 seconds unless otherwise stated. Magic, Rare, and Unique enemies take 15%, 30%, and 50% less effect, respectively. Each Withered stack increases all damage over time taken by 5% at base magnitude, up to 10 stacks. Up to six Charm Slots are possible. A level 17 Curse stops at enemy level 78; use level 18 or higher above that. Check real Spirit cost before assuming a linked skill is active.

Sources: ggg:feed:683:L546, ggg:feed:683:L558, ggg:archive:3826682:L1

## Self Sacrificing and area-penalty uniques (Patch 1.0.1)
Tags: Self Sacrificing, Spirit cost, Eshtera’s Path, Safrin’s Resolve, Zaida’s Longevity
Self Sacrificing lowers Spirit Reservation Efficiency by 20%, so at base efficiency divide the original Spirit cost by 0.8 before rounding. Current drops of Eshtera’s Path, Safrin’s Resolve, and Zaida’s Longevity do not confer area-penalty immunity. Do not assume an older copy has identical wording.

Sources: ggg:archive:3932540:L1, pob2:TreeData/1_0/tree.json:L1
