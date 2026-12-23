-- PoE2 Companion Read-Only Headless Path of Building 2 Worker
-- Runs locally using the user's installed Path of Building Community (PoE2) LuaJIT runtime.
-- 100% read-only: never writes to PoB2's install folder, Settings.xml, or saved Builds/.

arg = {}
local pobDir = os.getenv("POE2_POB_DIR") or "."
local headlessDir = os.getenv("POE2_HEADLESS_DIR") or "."
local workerProfile = assert(os.getenv("POE2_WORKER_PROFILE"), "Headless worker profile is required")
workerProfile = workerProfile:gsub("\\", "/")

package.path = pobDir .. "\\lua\\?.lua;" .. pobDir .. "\\lua\\?\\init.lua;" .. pobDir .. "\\?.lua;" .. package.path
package.cpath = pobDir .. "\\?.dll;" .. package.cpath

dofile(headlessDir .. "\\_SimpleGraphic.def.lua")

-- Both installed and portable PoB2 profile paths must point to private scratch.
function GetUserPath() return workerProfile end
function GetScriptPath() return workerProfile end
function GetRuntimePath() return workerProfile end

function GetVirtualScreenSize()
  return 1920, 1080
end

__callbackTable__ = {}
function runCallback(name, ...)
  if __callbackTable__[name] then
    return __callbackTable__[name](...)
  elseif __mainObject__ and __mainObject__[name] then
    return __mainObject__[name](__mainObject__, ...)
  end
end

local l_require = require
function require(name)
  if name == "lcurl.safe" then
    return
  end
  return l_require(name)
end

-- Silence noisy PoB startup stdout prints so our JSON-RPC protocol stays 100% clean!
local rawPrint = print
local function emitJson(obj)
  local dkjson = require("dkjson")
  io.stdout:write("POB_JSON:" .. dkjson.encode(obj) .. "\n")
  io.stdout:flush()
end

print = function() end
ConPrintf = function() end

-- Launch.lua consumes first.run and may initiate an update.
local firstRunFile = io.open("first.run", "r")
if firstRunFile then
  firstRunFile:close()
  emitJson({ ok = false, event = "boot_error", error = "Complete the official PoB2 installation first." })
  return
end

dofile("Launch.lua")
__mainObject__.continuousIntegrationMode = true
__mainObject__.CheckForUpdate = function() end
runCallback("OnInit")
runCallback("OnFrame")

if __mainObject__.promptMsg then
  emitJson({ ok = false, event = "boot_error", error = tostring(__mainObject__.promptMsg) })
  return
end

local dkjson = require("dkjson")
local build = __mainObject__.main.modes["BUILD"]

local currentRawXml = nil
local currentCharName = "Exile"

local function num(v, fallback)
  local n = tonumber(v)
  if not n or n ~= n or n == math.huge or n == -math.huge then
    return fallback or 0
  end
  return n
end

local function round1(v)
  return math.floor(num(v, 0) * 10 + 0.5) / 10
end

local function pctDelta(before, after)
  local b = num(before, 0)
  local a = num(after, 0)
  if b <= 1e-6 then
    if a > 1e-6 then return 100.0 end
    return 0.0
  end
  return round1(((a - b) / b) * 100)
end

-- Extract raw unrounded single-skill offensive numbers (NEVER mixes FullDPS across groups!)
local function extractSkillScore(out)
  out = out or {}
  local rawDps = num(out.CombinedDPS, 0)
  if rawDps <= 0 then rawDps = num(out.TotalDPS, 0) end
  if rawDps <= 0 and type(out.Minion) == "table" then
    rawDps = num(out.Minion.CombinedDPS, 0)
    if rawDps <= 0 then rawDps = num(out.Minion.TotalDPS, 0) end
  end
  local rawAvg = num(out.AverageDamage, 0)
  if rawAvg <= 0 and type(out.Minion) == "table" then
    rawAvg = num(out.Minion.AverageDamage, 0)
  end
  return { rawDps = rawDps, rawAvg = rawAvg }
end

-- Consistent before/after single-skill delta on raw floats (falls back to AverageDamage cleanly for low-trigger Meta skills like Cast on Elemental Ailment -> Comet)
local function computeSkillDelta(beforeOut, afterOut)
  local b = extractSkillScore(beforeOut)
  local a = extractSkillScore(afterOut)
  if b.rawDps >= 1.0 then
    return {
      pct = round1(((a.rawDps - b.rawDps) / b.rawDps) * 100),
      absDelta = round1(a.rawDps - b.rawDps),
      beforeVal = round1(b.rawDps),
      afterVal = round1(a.rawDps),
      rawBefore = b.rawDps,
      rawAfter = a.rawDps,
      metricLabel = "DPS",
      fromZero = false,
    }
  elseif b.rawAvg >= 1.0 then
    return {
      pct = round1(((a.rawAvg - b.rawAvg) / b.rawAvg) * 100),
      absDelta = round1(a.rawAvg - b.rawAvg),
      beforeVal = round1(b.rawAvg),
      afterVal = round1(a.rawAvg),
      rawBefore = b.rawAvg,
      rawAfter = a.rawAvg,
      metricLabel = "Avg Hit",
      fromZero = false,
    }
  elseif b.rawDps > 1e-6 then
    return {
      pct = round1(((a.rawDps - b.rawDps) / b.rawDps) * 100),
      absDelta = round1(a.rawDps - b.rawDps),
      beforeVal = round1(b.rawDps),
      afterVal = round1(a.rawDps),
      rawBefore = b.rawDps,
      rawAfter = a.rawDps,
      metricLabel = "DPS",
      fromZero = false,
    }
  elseif a.rawDps >= 1.0 then
    return {
      pct = nil,
      absDelta = round1(a.rawDps),
      beforeVal = 0,
      afterVal = round1(a.rawDps),
      rawBefore = 0,
      rawAfter = a.rawDps,
      metricLabel = "DPS",
      fromZero = true,
    }
  elseif a.rawAvg >= 1.0 then
    return {
      pct = nil,
      absDelta = round1(a.rawAvg),
      beforeVal = 0,
      afterVal = round1(a.rawAvg),
      rawBefore = 0,
      rawAfter = a.rawAvg,
      metricLabel = "Avg Hit",
      fromZero = true,
    }
  else
    return {
      pct = 0.0,
      absDelta = 0,
      beforeVal = 0,
      afterVal = 0,
      rawBefore = 0,
      rawAfter = 0,
      metricLabel = "DPS",
      fromZero = false,
    }
  end
end

local function abbreviateTriggerName(triggerName)
  local tl = tostring(triggerName or ""):lower()
  if tl:find("elemental ailment") then return "CoEA" end
  if tl:find("critical") then return "CoC" end
  if tl:find("freeze") then return "CoF" end
  if tl:find("shock") then return "CoS" end
  if tl:find("ignite") then return "CoI" end
  if tl:find("minion death") then return "CoMD" end
  if tl:find("dodge") then return "CoD" end
  if tl:find("cast on") or tl:find("cast when") or tl:find("barrier invocation") or tl:find("invocation") then
    return "Meta"
  end
  return ""
end

local function formatGroupSkillLabels(grp, activeIdx)
  if not grp or not grp.gemList or not grp.gemList[1] then
    return "Main Skill", "Main Skill"
  end
  local firstName = (grp.gemList[1].gemData and grp.gemList[1].gemData.name) or grp.gemList[1].nameSpec or "Main Skill"
  local subName = nil
  if grp.displaySkillList and activeIdx and grp.displaySkillList[activeIdx] then
    local ae = grp.displaySkillList[activeIdx].activeEffect
    subName = (ae and ae.grantedEffect and ae.grantedEffect.name)
      or (ae and ae.srcInstance and ae.srcInstance.nameSpec)
      or nil
  end
  if subName and subName ~= "" and subName:lower() ~= firstName:lower() then
    local abbr = abbreviateTriggerName(firstName)
    local shortName = abbr ~= "" and (subName .. " (" .. abbr .. ")") or subName
    return firstName .. " → " .. subName, shortName
  end
  return firstName, firstName
end

local function playerHasKeystoneOrFlag(keystoneLower, modFlags)
  if build and build.spec and build.spec.allocNodes then
    for _, node in pairs(build.spec.allocNodes) do
      local dn = tostring(node and node.dn or ""):lower()
      if dn == keystoneLower or dn:gsub("'", "") == keystoneLower:gsub("'", "") then
        return true
      end
    end
  end
  local modDB = build and build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.player and build.calcsTab.mainEnv.player.modDB
  if modDB and modDB.Flag and type(modFlags) == "table" then
    for _, fl in ipairs(modFlags) do
      local okF, hasF = pcall(function() return modDB:Flag(nil, fl) end)
      if okF and hasF then return true end
    end
  end
  return false
end

local function isTwoHandedNoOffhand(itemObj)
  if not itemObj then return false end
  local t = tostring(itemObj.type or (itemObj.base and itemObj.base.type) or ""):lower()
  local tags = (itemObj.base and itemObj.base.tags) or {}
  -- Bows ALWAYS keep Quivers in Weapon 2!
  if t == "bow" or tags.bow then return false end

  local isStaff = (t == "staff" or tags.staff) and not (t == "quarterstaff" or t == "warstaff" or tags.warstaff)
  if isStaff then
    -- Respect PoE 2's Instruments of Power (allows equipping a Focus alongside a Staff!)
    local w2Slot = build and build.itemsTab and build.itemsTab.slots and build.itemsTab.slots["Weapon 2"]
    local w2Item = w2Slot and w2Slot.selItemId and build.itemsTab.items and build.itemsTab.items[w2Slot.selItemId]
    local w2Type = tostring((w2Item and (w2Item.type or (w2Item.base and w2Item.base.type))) or ""):lower()
    if w2Type == "focus" and playerHasKeystoneOrFlag("instruments of power", { "InstrumentsOfPower", "KeystoneInstrumentsOfPower", "StaffWithFocus" }) then
      return false
    end
    return true
  end

  -- Quarterstaves, Warstaves, Crossbows, Talismans NEVER allow an offhand
  if t == "quarterstaff" or t == "warstaff" or t == "crossbow" or t == "talisman" or tags.crossbow or tags.warstaff then
    return true
  end

  if tags.twohand or t:find("two hand") or t:find("2h") then
    -- Check Giant's Blood from passive tree OR unique items (allows 2H Axe/Mace/Sword in 1 hand)
    if playerHasKeystoneOrFlag("giant's blood", { "GiantsBlood", "KeystoneGiantsBlood", "CanDualWieldTwoHandedWeapons" }) then
      return false
    end
    return true
  end
  return false
end

local function extractOutput(out)
  out = out or {}
  local dps = num(out.CombinedDPS, 0)
  if dps <= 0 then dps = num(out.FullDPS, 0) end
  if dps <= 0 then dps = num(out.TotalDPS, 0) end
  if dps <= 0 and type(out.Minion) == "table" then
    dps = num(out.Minion.CombinedDPS, num(out.Minion.TotalDPS, num(out.Minion.AverageDamage, 0)))
  end
  if dps <= 0 then dps = num(out.AverageDamage, 0) end
  local speed = round1(num(out.Speed, 0))
  local manaCost = round1(num(out.ManaCost, 0))
  local manaCostPerSec = round1(num(out.ManaCostPerSecond, manaCost * speed))
  local manaRegen = round1(num(out.ManaRegenRecovery, num(out.ManaRegen, 0)))
  local manaLeech = round1(num(out.ManaLeechGainRate, 0))
  local netManaRegen = round1(num(out.NetManaRegen, manaRegen + manaLeech - manaCostPerSec))
  local life = math.floor(num(out.Life, 0) + 0.5)
  local es = math.floor(num(out.EnergyShield, 0) + 0.5)
  return {
    combinedDps = round1(dps),
    totalDps = round1(num(out.TotalDPS, dps)),
    fullDps = round1(num(out.FullDPS, 0)),
    averageDamage = round1(num(out.AverageDamage, 0)),
    speed = speed,
    hitChance = round1(num(out.HitChance, 100)),
    critChance = round1(num(out.CritChance, 0)),
    critMulti = round1(num(out.CritMultiplier, 100)),
    manaCost = manaCost,
    manaCostPerSec = manaCostPerSec,
    manaRegen = manaRegen,
    manaLeech = manaLeech,
    netManaRegen = netManaRegen,
    totalEhp = math.floor(num(out.TotalEHP, 0) + 0.5),
    life = life,
    energyShield = es,
    lifeRegen = round1(num(out.LifeRegenRecovery, num(out.LifeRegen, 0))),
    lifeLeech = round1(num(out.LifeLeechGainRate, 0)),
    esRecharge = round1(num(out.EnergyShieldRecharge, 0)),
    esRechargeDelay = round1(num(out.EnergyShieldRechargeDelay, 0)),
    esRegen = round1(num(out.EnergyShieldRegenRecovery, 0)),
    esLeech = round1(num(out.EnergyShieldLeechGainRate, 0)),
    ward = math.floor(num(out.Ward, 0) + 0.5),
    wardRegen = round1(num(out.WardRegenRecovery, 0)),
    mana = math.floor(num(out.Mana, 0) + 0.5),
    spirit = math.floor(num(out.Spirit, 0) + 0.5),
    spiritUnreserved = math.floor(num(out.SpiritUnreserved, 0) + 0.5),
    armour = math.floor(num(out.Armour, 0) + 0.5),
    armourToEle = round1(num(out.ArmourAppliesToElemental, 0)),
    evasion = math.floor(num(out.Evasion, 0) + 0.5),
    evadeChance = round1(num(out.MeleeEvadeChance, num(out.EvadeChance, 0))),
    projectileEvadeChance = round1(num(out.ProjectileEvadeChance, 0)),
    deflectChance = round1(num(out.DeflectChance, 0)),
    deflectEffect = round1(num(out.DeflectEffect, 0)),
    blockChance = round1(num(out.BlockChance, 0)),
    stunThreshold = math.floor(num(out.StunThreshold, 0) + 0.5),
    ailmentThreshold = math.floor(num(out.AilmentThreshold, 0) + 0.5),
    moveSpeedPct = math.floor((num(out.EffectiveMovementSpeedMod, 1) - 1) * 100 + 0.5),
    chaosInoculation = (out.ChaosInoculation == true) or (life == 1 and es > 50),
    fireRes = math.floor(num(out.FireResist, 0) + 0.5),
    coldRes = math.floor(num(out.ColdResist, 0) + 0.5),
    lightningRes = math.floor(num(out.LightningResist, 0) + 0.5),
    chaosRes = math.floor(num(out.ChaosResist, 0) + 0.5),
    fireResMax = math.floor(num(out.FireResistMax, 75) + 0.5),
    coldResMax = math.floor(num(out.ColdResistMax, 75) + 0.5),
    lightningResMax = math.floor(num(out.LightningResistMax, 75) + 0.5),
    chaosResMax = math.floor(num(out.ChaosResistMax, 75) + 0.5),
    enemyFireRes = (out.EnemyFireResist ~= nil or out.FireResistEnemy ~= nil) and math.floor(num(out.EnemyFireResist, num(out.FireResistEnemy, 0)) + 0.5) or nil,
    enemyColdRes = (out.EnemyColdResist ~= nil or out.ColdResistEnemy ~= nil) and math.floor(num(out.EnemyColdResist, num(out.ColdResistEnemy, 0)) + 0.5) or nil,
    enemyLightningRes = (out.EnemyLightningResist ~= nil or out.LightningResistEnemy ~= nil) and math.floor(num(out.EnemyLightningResist, num(out.LightningResistEnemy, 0)) + 0.5) or nil,
    physMaxHit = math.floor(num(out.PhysicalMaximumHitTaken, 0) + 0.5),
    fireMaxHit = math.floor(num(out.FireMaximumHitTaken, 0) + 0.5),
    coldMaxHit = math.floor(num(out.ColdMaximumHitTaken, 0) + 0.5),
    lightningMaxHit = math.floor(num(out.LightningMaximumHitTaken, 0) + 0.5),
    chaosMaxHit = math.floor(num(out.ChaosMaximumHitTaken, 0) + 0.5),
    str = math.floor(num(out.Str, 0) + 0.5),
    dex = math.floor(num(out.Dex, 0) + 0.5),
    int = math.floor(num(out.Int, 0) + 0.5),
  }
end

local function inferCampaignActFromLevel(lvl)
  lvl = num(lvl, 1)
  if lvl <= 16 then return 1, 0 end
  if lvl <= 31 then return 2, -10 end
  if lvl <= 44 then return 3, -20 end
  if lvl <= 54 then return 4, -30 end
  if lvl <= 60 then return 5, -40 end
  if lvl <= 65 then return 6, -50 end
  return 7, -60
end

local function inferEnemyLevel(waystoneTier, charLevel)
  local wt = tostring(waystoneTier or "auto"):lower()
  if wt == "t1-5" then return 68 end
  if wt == "t6-10" then return 73 end
  if wt == "t11-15" then return 78 end
  if wt == "t16+" or wt == "pinnacle" then return 82 end
  if wt == "campaign" then return math.max(1, math.min(65, math.floor(num(charLevel, 1)))) end
  local lvl = num(charLevel, 1)
  if lvl >= 66 then return math.min(82, math.floor(lvl)) end
  return math.max(1, math.floor(lvl))
end

local function rebuildCalcs()
  if build and build.configTab and build.configTab.BuildModList then
    pcall(function() build.configTab:BuildModList() end)
  end
  if build and build.calcsTab and build.calcsTab.BuildOutput then
    pcall(function() build.calcsTab:BuildOutput() end)
  end
  runCallback("OnFrame")
end

local function applyScenario(scenario, opts)
  opts = opts or {}
  if not build or not build.configTab or not build.configTab.input then return end
  local cfg = build.configTab.input
  local importedLvl = num(build.characterLevel, 1)
  local liveLvl = num(opts.liveCharLevel, 0)
  local charLvl = (liveLvl > importedLvl) and liveLvl or importedLvl
  local _, autoResPen = inferCampaignActFromLevel(charLvl)
  local wt = tostring(opts.waystoneTier or "auto"):lower()
  local campAct = math.floor(num(opts.campaignAct, 0))
  local resPen = autoResPen
  if wt == "t1-5" or wt == "t6-10" or wt == "t11-15" or wt == "t16+" or wt == "pinnacle" then
    resPen = -60
  elseif opts.resistancePenalty ~= nil then
    resPen = num(opts.resistancePenalty, autoResPen)
  elseif wt == "campaign" and campAct >= 1 and campAct <= 6 then
    resPen = -10 * (campAct - 1)
  end

  if scenario == "unbuffed" then
    cfg.enemyIsBoss = "None"
    cfg.enemyLevel = inferEnemyLevel(wt, charLvl)
    cfg.resistancePenalty = resPen
    cfg.conditionKilledRecently = false
    cfg.conditionUsingFlask = false
    cfg.conditionUsingLifeFlask = false
    cfg.conditionUsingManaFlask = false
  elseif scenario == "mapping" then
    cfg.enemyIsBoss = "None"
    cfg.enemyLevel = inferEnemyLevel(wt, charLvl)
    cfg.resistancePenalty = resPen
    -- Consistent mapping assumptions only (never fake rare-proc PoB-warrior checkboxes!)
    cfg.conditionKilledRecently = true
    cfg.conditionUsingFlask = false
  elseif scenario == "bossing" then
    local bossType = (wt == "t16+" or wt == "pinnacle") and "Pinnacle" or "Boss"
    cfg.enemyIsBoss = bossType
    cfg.enemyLevel = math.max(inferEnemyLevel(wt, charLvl), bossType == "Pinnacle" and 82 or math.floor(charLvl))
    cfg.resistancePenalty = resPen
    -- Bossing: NEVER assume "killed recently" or rare mapping-only procs!
    cfg.conditionKilledRecently = false
    cfg.conditionUsingFlask = false
  end
  rebuildCalcs()
end

-- Save/restore helpers for active socket group & sub-skill selection (handles Meta Trigger groups like Cast on Elemental Ailment -> Comet!)
local function saveSkillSelectionState()
  local state = {
    mainSocketGroup = build and build.mainSocketGroup or 1,
    activeSkills = {},
  }
  if build and build.skillsTab and build.skillsTab.socketGroupList then
    for i, grp in ipairs(build.skillsTab.socketGroupList) do
      if grp then
        state.activeSkills[i] = {
          mainActiveSkill = grp.mainActiveSkill,
          mainActiveSkillCalcs = grp.mainActiveSkillCalcs,
        }
      end
    end
  end
  return state
end

local function restoreSkillSelectionState(state, skipRebuild)
  if not state or not build then return end
  if build.skillsTab and build.skillsTab.socketGroupList then
    for i, saved in pairs(state.activeSkills or {}) do
      local grp = build.skillsTab.socketGroupList[i]
      if grp then
        grp.mainActiveSkill = saved.mainActiveSkill
        grp.mainActiveSkillCalcs = saved.mainActiveSkillCalcs
      end
    end
  end
  build.mainSocketGroup = state.mainSocketGroup
  if not skipRebuild then
    rebuildCalcs()
  end
end

-- Activates socket group gIdx and auto-resolves Meta Trigger groups to their damaging sub-skill (e.g. Cast on Elemental Ailment -> Comet).
local function activateBestSubSkillForGroup(gIdx)
  if not build or not build.skillsTab or not build.skillsTab.socketGroupList then
    return nil, 1, "Main Skill", "Main Skill"
  end
  local grp = build.skillsTab.socketGroupList[gIdx]
  if not grp then return nil, 1, "Main Skill", "Main Skill" end
  build.mainSocketGroup = gIdx
  pcall(function() build.skillsTab:ProcessSocketGroup(grp) end)
  rebuildCalcs()

  local bestIdx = num(grp.mainActiveSkill, 1)
  local curScore = extractSkillScore(build.calcsTab and build.calcsTab.mainOutput)
  if (curScore.rawDps < 1.0 and curScore.rawAvg < 1.0) and grp.displaySkillList and #grp.displaySkillList > 1 then
    local bestDps = curScore.rawDps
    local bestAvg = curScore.rawAvg
    for i = 1, #grp.displaySkillList do
      grp.mainActiveSkill = i
      grp.mainActiveSkillCalcs = i
      rebuildCalcs()
      local sc = extractSkillScore(build.calcsTab and build.calcsTab.mainOutput)
      if (sc.rawDps > bestDps + 0.01) or (bestDps < 1.0 and sc.rawDps < 1.0 and sc.rawAvg > bestAvg + 0.01) then
        bestDps = sc.rawDps
        bestAvg = sc.rawAvg
        bestIdx = i
      end
    end
    grp.mainActiveSkill = bestIdx
    grp.mainActiveSkillCalcs = bestIdx
    rebuildCalcs()
  end

  local fullLabel, shortLabel = formatGroupSkillLabels(grp, bestIdx)
  return grp, bestIdx, fullLabel, shortLabel
end

-- Find a 1-based socketGroupList index by active skill name or group label (exact match first, then substring)
local function findSocketGroupByName(skillName)
  local sgList = build and build.skillsTab and build.skillsTab.socketGroupList
  if not sgList or not skillName or tostring(skillName) == "" then return nil end
  local target = tostring(skillName):lower():gsub("^%s+", ""):gsub("%s+$", "")
  if target == "" then return nil end
  local partialIdx = nil
  for i, grp in ipairs(sgList) do
    if grp and grp.gemList and grp.gemList[1] then
      local lbl = tostring(grp.label or ""):lower()
      if lbl == target then return i end
      for _, g in ipairs(grp.gemList) do
        local isSupp = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support
        if not isSupp then
          local gn = tostring((g.gemData and g.gemData.name) or g.nameSpec or ""):lower()
          if gn == target then return i end
          if not partialIdx and gn ~= "" and (gn:find(target, 1, true) or target:find(gn, 1, true)) then
            partialIdx = i
          end
        end
      end
      if not partialIdx and lbl ~= "" and lbl:find(target, 1, true) then
        partialIdx = i
      end
    end
  end
  return partialIdx
end

-- Resolve which socket group indices to evaluate (explicit user-selected group indices OR skill names up to 4, else best damaging group fallback)
local function resolveTargetSkillGroups(selectedSkillGroups)
  local list = {}
  local seen = {}
  local sgList = build and build.skillsTab and build.skillsTab.socketGroupList
  if not sgList or #sgList == 0 then return list end

  if type(selectedSkillGroups) == "table" and #selectedSkillGroups > 0 then
    for _, rawEntry in ipairs(selectedSkillGroups) do
      local gIdx = tonumber(rawEntry)
      if not gIdx and type(rawEntry) == "string" then
        gIdx = findSocketGroupByName(rawEntry)
      end
      if gIdx and not seen[gIdx] and sgList[gIdx] and sgList[gIdx].enabled ~= false and sgList[gIdx].gemList and sgList[gIdx].gemList[1] then
        seen[gIdx] = true
        table.insert(list, gIdx)
        if #list >= 4 then break end
      end
    end
    -- When explicit target groups are provided, never silently fall back to an unrelated group!
    return list
  end

  -- Fallback when no explicit selection provided: check current mainSocketGroup first; if 0 dmg, find best damaging enabled group
  local curIdx = num(build.mainSocketGroup, 1)
  if sgList[curIdx] and sgList[curIdx].gemList and sgList[curIdx].gemList[1] then
    local saved = saveSkillSelectionState()
    local bestG = curIdx
    local bestDps = 0
    local bestAvg = 0
    pcall(function()
      activateBestSubSkillForGroup(curIdx)
      local sc = extractSkillScore(build.calcsTab and build.calcsTab.mainOutput)
      bestDps = sc.rawDps
      bestAvg = sc.rawAvg
      if bestDps < 1.0 and bestAvg < 1.0 then
        for i, grp in ipairs(sgList) do
          if grp and grp.enabled ~= false and grp.gemList and grp.gemList[1] and i ~= curIdx then
            activateBestSubSkillForGroup(i)
            local gsc = extractSkillScore(build.calcsTab and build.calcsTab.mainOutput)
            if (gsc.rawDps > bestDps + 0.01) or (bestDps < 1.0 and gsc.rawDps < 1.0 and gsc.rawAvg > bestAvg + 0.01) then
              bestDps = gsc.rawDps
              bestAvg = gsc.rawAvg
              bestG = i
            end
          end
        end
      end
    end)
    restoreSkillSelectionState(saved)
    return { bestG }
  end

  for i, grp in ipairs(sgList) do
    if grp and grp.enabled ~= false and grp.gemList and grp.gemList[1] then
      return { i }
    end
  end
  return list
end

-- Shallow copy of numeric offensive & defensive fields from build.calcsTab.mainOutput
local function snapshotRawMainOutput()
  local out = (build and build.calcsTab and build.calcsTab.mainOutput) or {}
  local minTbl = type(out.Minion) == "table" and {
    CombinedDPS = out.Minion.CombinedDPS,
    TotalDPS = out.Minion.TotalDPS,
    AverageDamage = out.Minion.AverageDamage,
  } or nil
  return {
    CombinedDPS = out.CombinedDPS,
    FullDPS = out.FullDPS,
    TotalDPS = out.TotalDPS,
    AverageDamage = out.AverageDamage,
    Minion = minTbl,
    Speed = out.Speed,
    HitChance = out.HitChance,
    CritChance = out.CritChance,
    CritMultiplier = out.CritMultiplier,
    ManaCost = out.ManaCost,
    ManaCostPerSecond = out.ManaCostPerSecond,
    ManaRegenRecovery = out.ManaRegenRecovery,
    ManaRegen = out.ManaRegen,
    ManaLeechGainRate = out.ManaLeechGainRate,
    NetManaRegen = out.NetManaRegen,
    TotalEHP = out.TotalEHP,
    Life = out.Life,
    EnergyShield = out.EnergyShield,
    LifeRegenRecovery = out.LifeRegenRecovery,
    LifeRegen = out.LifeRegen,
    LifeLeechGainRate = out.LifeLeechGainRate,
    EnergyShieldRecharge = out.EnergyShieldRecharge,
    EnergyShieldRechargeDelay = out.EnergyShieldRechargeDelay,
    EnergyShieldRegenRecovery = out.EnergyShieldRegenRecovery,
    EnergyShieldLeechGainRate = out.EnergyShieldLeechGainRate,
    Ward = out.Ward,
    WardRegenRecovery = out.WardRegenRecovery,
    Mana = out.Mana,
    Spirit = out.Spirit,
    SpiritUnreserved = out.SpiritUnreserved,
    Armour = out.Armour,
    ArmourAppliesToElemental = out.ArmourAppliesToElemental,
    Evasion = out.Evasion,
    MeleeEvadeChance = out.MeleeEvadeChance,
    EvadeChance = out.EvadeChance,
    ProjectileEvadeChance = out.ProjectileEvadeChance,
    DeflectChance = out.DeflectChance,
    DeflectEffect = out.DeflectEffect,
    BlockChance = out.BlockChance,
    StunThreshold = out.StunThreshold,
    AilmentThreshold = out.AilmentThreshold,
    EffectiveMovementSpeedMod = out.EffectiveMovementSpeedMod,
    ChaosInoculation = out.ChaosInoculation,
    FireResist = out.FireResist,
    ColdResist = out.ColdResist,
    LightningResist = out.LightningResist,
    ChaosResist = out.ChaosResist,
    EnemyFireResist = out.EnemyFireResist,
    FireResistEnemy = out.FireResistEnemy,
    EnemyColdResist = out.EnemyColdResist,
    ColdResistEnemy = out.ColdResistEnemy,
    EnemyLightningResist = out.EnemyLightningResist,
    LightningResistEnemy = out.LightningResistEnemy,
    PhysicalMaximumHitTaken = out.PhysicalMaximumHitTaken,
    FireMaximumHitTaken = out.FireMaximumHitTaken,
    ColdMaximumHitTaken = out.ColdMaximumHitTaken,
    LightningMaximumHitTaken = out.LightningMaximumHitTaken,
    ChaosMaximumHitTaken = out.ChaosMaximumHitTaken,
    Str = out.Str,
    Dex = out.Dex,
    Int = out.Int,
  }
end

-- Pin each target group's exact active sub-skill ONCE before item mutations (prevents comparing two different sub-skills & cuts recalcs by 50%+!)
local function pinTargetSkillGroups(targetGroups)
  local pinned = {}
  local beforeSnaps = {}
  local primaryRaw = nil
  for _, gIdx in ipairs(targetGroups) do
    local grp, activeIdx, fullLabel, shortLabel = activateBestSubSkillForGroup(gIdx)
    if grp then
      local rawOut = snapshotRawMainOutput()
      if not primaryRaw then primaryRaw = rawOut end
      local score = extractSkillScore(rawOut)
      local metricLabel = (score.rawDps >= 1.0 or score.rawAvg < 1.0) and "DPS" or "Avg Hit"
      local displayVal = metricLabel == "DPS" and round1(score.rawDps) or round1(score.rawAvg)
      table.insert(pinned, {
        gIdx = gIdx,
        activeIdx = activeIdx,
        skillName = fullLabel,
        shortName = shortLabel,
      })
      table.insert(beforeSnaps, {
        socketGroupIndex = gIdx,
        activeIdx = activeIdx,
        skillName = fullLabel,
        shortName = shortLabel,
        metricLabel = metricLabel,
        displayVal = displayVal,
        rawDps = score.rawDps,
        rawAvg = score.rawAvg,
        rawOut = rawOut,
      })
    end
  end
  if not primaryRaw then primaryRaw = snapshotRawMainOutput() end
  return pinned, beforeSnaps, primaryRaw
end

-- Fast pinned measurement after equipping candidate gear: uses the EXACT pinned {gIdx, activeIdx} without re-selecting sub-skills!
local function measurePinnedGroups(pinned)
  local snaps = {}
  local primaryRaw = nil
  local sgList = build and build.skillsTab and build.skillsTab.socketGroupList
  if not sgList then return snaps, snapshotRawMainOutput() end
  for _, p in ipairs(pinned) do
    local grp = sgList[p.gIdx]
    if grp then
      build.mainSocketGroup = p.gIdx
      grp.mainActiveSkill = p.activeIdx
      grp.mainActiveSkillCalcs = p.activeIdx
      rebuildCalcs()
      local rawOut = snapshotRawMainOutput()
      if not primaryRaw then primaryRaw = rawOut end
      local score = extractSkillScore(rawOut)
      local metricLabel = (score.rawDps >= 1.0 or score.rawAvg < 1.0) and "DPS" or "Avg Hit"
      local displayVal = metricLabel == "DPS" and round1(score.rawDps) or round1(score.rawAvg)
      table.insert(snaps, {
        socketGroupIndex = p.gIdx,
        activeIdx = p.activeIdx,
        skillName = p.skillName,
        shortName = p.shortName,
        metricLabel = metricLabel,
        displayVal = displayVal,
        rawDps = score.rawDps,
        rawAvg = score.rawAvg,
        rawOut = rawOut,
      })
    end
  end
  if not primaryRaw then primaryRaw = snapshotRawMainOutput() end
  return snaps, primaryRaw
end

-- Measure all target skill groups under the current equipped state & scenario (caller handles save/restore!)
local function measureSelectedGroups(targetGroups)
  local _, snaps, primaryRaw = pinTargetSkillGroups(targetGroups)
  return snaps, primaryRaw
end

local function buildScenarioStatsWithPerSkill(targetGroups)
  local saved = saveSkillSelectionState()
  local snaps, primaryRaw = nil, nil
  local okM = pcall(function()
    snaps, primaryRaw = measureSelectedGroups(targetGroups)
  end)
  restoreSkillSelectionState(saved)
  local out = extractOutput(primaryRaw or (build.calcsTab and build.calcsTab.mainOutput))
  if okM and snaps and #snaps > 0 then
    local perSkill = {}
    local sumDps = 0
    local hasDpsSkill = false
    local sumAvg = 0
    for _, s in ipairs(snaps) do
      if s.metricLabel == "DPS" and s.rawDps >= 1.0 then
        sumDps = sumDps + s.rawDps
        hasDpsSkill = true
      elseif s.rawAvg >= 1.0 then
        sumAvg = sumAvg + s.rawAvg
      end
      table.insert(perSkill, {
        socketGroupIndex = s.socketGroupIndex,
        skillName = s.skillName,
        shortName = s.shortName,
        metricLabel = s.metricLabel,
        value = s.displayVal,
        dps = round1(s.rawDps),
        averageDamage = round1(s.rawAvg),
      })
    end
    out.perSkill = perSkill
    if hasDpsSkill then
      out.combinedDps = round1(sumDps)
      out.primaryMetricLabel = "DPS"
    elseif sumAvg >= 1.0 then
      out.combinedDps = round1(sumAvg)
      out.primaryMetricLabel = "Avg Hit"
    else
      out.primaryMetricLabel = "DPS"
    end
  end
  return out
end

-- Compare beforeSnaps vs afterSnaps across all selected skill groups and compute headline + per-skill deltas
local function compareMultiSkillSnaps(beforeSnaps, afterSnaps)
  local perSkill = {}
  local sumBeforeDps, sumAfterDps = 0, 0
  local hasDpsBefore, hasDpsAfter = false, false
  local sumBeforeAvg, sumAfterAvg = 0, 0
  local hasAvgBefore = false

  for i, bSnap in ipairs(beforeSnaps) do
    local aSnap = afterSnaps[i]
    if aSnap then
      local delta = computeSkillDelta(bSnap.rawOut, aSnap.rawOut)
      if delta.metricLabel == "DPS" then
        sumBeforeDps = sumBeforeDps + delta.rawBefore
        sumAfterDps = sumAfterDps + delta.rawAfter
        if delta.rawBefore >= 1.0 then hasDpsBefore = true end
        if delta.rawAfter >= 1.0 then hasDpsAfter = true end
      else
        sumBeforeAvg = sumBeforeAvg + delta.rawBefore
        sumAfterAvg = sumAfterAvg + delta.rawAfter
        if delta.rawBefore >= 1.0 then hasAvgBefore = true end
      end
      table.insert(perSkill, {
        socketGroupIndex = bSnap.socketGroupIndex,
        skillName = bSnap.skillName,
        shortName = bSnap.shortName,
        metricLabel = delta.metricLabel,
        before = delta.beforeVal,
        after = delta.afterVal,
        dpsDeltaPct = delta.pct,
        absDelta = delta.absDelta,
        fromZero = delta.fromZero,
      })
    end
  end

  local headlinePct = 0.0
  local headlineMetric = "DPS"
  local headlineFromZero = false
  if hasDpsBefore and sumBeforeDps > 1e-6 then
    headlinePct = round1(((sumAfterDps - sumBeforeDps) / sumBeforeDps) * 100)
    headlineMetric = "DPS"
  elseif hasAvgBefore and sumBeforeAvg > 1e-6 then
    headlinePct = round1(((sumAfterAvg - sumBeforeAvg) / sumBeforeAvg) * 100)
    headlineMetric = "Avg Hit"
  elseif sumBeforeDps > 1e-6 then
    headlinePct = round1(((sumAfterDps - sumBeforeDps) / sumBeforeDps) * 100)
    headlineMetric = "DPS"
  elseif hasDpsAfter then
    headlinePct = nil
    headlineFromZero = true
    headlineMetric = "DPS"
  elseif #perSkill == 1 and perSkill[1].dpsDeltaPct ~= nil then
    headlinePct = perSkill[1].dpsDeltaPct
    headlineMetric = perSkill[1].metricLabel
  end

  return perSkill, headlinePct, headlineMetric, headlineFromZero
end

local function detectManualBuffs()
  local buffs = {}
  local seen = {}
  if not build or not build.skillsTab or not build.skillsTab.socketGroupList then return buffs end
  for _, grp in ipairs(build.skillsTab.socketGroupList) do
    if grp.enabled ~= false and grp.gemList and grp.gemList[1] then
      local g = grp.gemList[1]
      local name = (g.gemData and g.gemData.name) or g.nameSpec or ""
      local lower = name:lower()
      if name ~= "" and not seen[lower] then
        local isManual =
          lower:find("mark") or lower:find("curse") or lower:find("conductivity") or
          lower:find("flammability") or lower:find("hypothermia") or lower:find("despair") or
          lower:find("vulnerability") or lower:find("enfeeble") or lower:find("temporal chains") or
          lower:find("cry") or lower:find("parry") or lower:find("barrage") or
          lower:find("offering") or lower:find("sigil") or lower:find("exposure") or
          lower:find("banner") or lower:find("blood") or lower:find("berserk")
        if isManual then
          seen[lower] = true
          table.insert(buffs, name)
        end
      end
    end
  end
  return buffs
end

local function extractPassiveTreeOutline()
  local okOut, resOut = pcall(function()
    if not build or not build.spec or not build.spec.allocNodes then return nil end
    local rawNodes = {}
    local idToIdx = {}
    local minX, maxX, minY, maxY = nil, nil, nil, nil

    for id, node in pairs(build.spec.allocNodes) do
      if type(node) == "table" and type(node.x) == "number" and type(node.y) == "number" and not node.ascendancyName then
        local kind = "p"
        if node.type == "Keystone" then kind = "k"
        elseif node.type == "Notable" then kind = "n"
        elseif node.type == "ClassStart" then kind = "s"
        end
        table.insert(rawNodes, { id = id, x = node.x, y = node.y, k = kind, linked = node.linked })
        idToIdx[id] = #rawNodes
        if not minX or node.x < minX then minX = node.x end
        if not maxX or node.x > maxX then maxX = node.x end
        if not minY or node.y < minY then minY = node.y end
        if not maxY or node.y > maxY then maxY = node.y end
      end
    end

    if #rawNodes == 0 or not minX then return nil end
    local spanX = maxX - minX
    local spanY = maxY - minY
    local span = math.max(1, spanX, spanY)
    local padX = (1 - (spanX / span)) * 45 + 5
    local padY = (1 - (spanY / span)) * 43 + 7
    local points = {}
    local edges = {}
    local seenEdge = {}

    for i, rn in ipairs(rawNodes) do
      local nx = math.floor((((rn.x - minX) / span) * 90 + padX) * 10 + 0.5) / 10
      local ny = math.floor((((rn.y - minY) / span) * 86 + padY) * 10 + 0.5) / 10
      table.insert(points, { x = nx, y = ny, k = rn.k })
      if type(rn.linked) == "table" then
        for _, lnk in ipairs(rn.linked) do
          local lid = type(lnk) == "table" and lnk.id or lnk
          local j = lid and idToIdx[lid] or nil
          if j and j > i then
            local key = tostring(i) .. ":" .. tostring(j)
            if not seenEdge[key] then
              seenEdge[key] = true
              table.insert(edges, { i - 1, j - 1 })
            end
          end
        end
      end
    end

    return {
      count = #points,
      points = points,
      edges = edges,
    }
  end)
  return okOut and resOut or nil
end

local function loadBuildXml(xmlText, name, opts)
  if not xmlText or type(xmlText) ~= "string" or xmlText == "" then
    currentRawXml = nil
    return { ok = false, error = "Empty PoB2 XML" }
  end
  if not xmlText:find("<PathOfBuilding", 1, true) then
    currentRawXml = nil
    return { ok = false, error = "Invalid build XML (missing <PathOfBuilding> root tag)" }
  end
  if GlobalCache and GlobalCache.cachedData then
    pcall(wipeGlobalCache)
  end
  -- Clear prior build state BEFORE loading so a failed load can NEVER return ok=true with previous build stats!
  local prevModeBuild = __mainObject__.main.modes and __mainObject__.main.modes["BUILD"]
  currentRawXml = nil
  build = nil
  local nextCharName = name or "Exile"
  local okLoad, loadErr = pcall(function()
    __mainObject__.main:SetMode("BUILD", false, nextCharName, xmlText, true)
    -- PoB2 needs 2 frames to finish Init -> load xmlSectionList (Skills/Items/Tree) -> BuildOutput!
    runCallback("OnFrame")
    runCallback("OnFrame")
  end)
  if not okLoad then
    currentRawXml = nil
    build = nil
    return { ok = false, error = "PoB2 failed to load build XML: " .. tostring(loadErr) }
  end
  build = __mainObject__.main.modes["BUILD"]
  if not build or not build.calcsTab or not build.calcsTab.mainOutput then
    currentRawXml = nil
    build = nil
    return { ok = false, error = "PoB2 failed to initialize build state" }
  end
  -- Verify a genuinely new build object or matching character loaded (reject silent fallback to stale build)
  if prevModeBuild and build == prevModeBuild and build.dbFileName and build.dbFileName ~= nextCharName and xmlText:find("characterName=", 1, true) == nil then
    -- Non-fatal if same table reused in-place; verify XML had at least <Build> section
    if not xmlText:find("<Build", 1, true) then
      currentRawXml = nil
      return { ok = false, error = "Malformed PoB2 XML (missing <Build> section)" }
    end
  end
  -- Commit active state ONLY after PoB2 validates & computes the build cleanly!
  currentRawXml = xmlText
  currentCharName = nextCharName
  -- Snapshot the player's ORIGINAL build.configTab.input & main skill selection BEFORE any scenario mutates them!
  originalConfigInput = {}
  if build.configTab and build.configTab.input then
    for k, v in pairs(build.configTab.input) do
      originalConfigInput[k] = v
    end
  end
  originalSkillSelection = saveSkillSelectionState()
  originalSkillSelection.calcsSkillNumber = build.calcsTab and build.calcsTab.input and build.calcsTab.input.skill_number or nil

  local hasExplicitSkills = opts and type(opts.selectedSkillGroups) == "table" and #opts.selectedSkillGroups > 0
  local targetGroups = resolveTargetSkillGroups(opts and opts.selectedSkillGroups)
  if hasExplicitSkills and #targetGroups == 0 then
    return { ok = false, error = "Requested skill group not found in loaded PoB2 build" }
  end
  local rawUnbuffed = buildScenarioStatsWithPerSkill(targetGroups)
  local liveLvl = opts and num(opts.liveCharLevel or opts.liveCharacterLevel or opts.characterLevelOverride, 0) or 0
  activeScenarioLiveLevel = (liveLvl >= 1 and liveLvl <= 100) and liveLvl or nil
  local charLvl = activeScenarioLiveLevel or num(build.characterLevel, 1)
  local actGuess, actResPen = inferCampaignActFromLevel(charLvl)

  applyScenario("unbuffed", opts)
  local unbuffedActAdjusted = buildScenarioStatsWithPerSkill(targetGroups)

  applyScenario("mapping", opts)
  local mappingStats = buildScenarioStatsWithPerSkill(targetGroups)

  applyScenario("bossing", opts)
  local bossingStats = buildScenarioStatsWithPerSkill(targetGroups)

  -- Default active state to the requested farming goal (or balanced -> bossing for honest single-target math)
  local goal = tostring((opts and opts.farmingGoal) or "balanced"):lower()
  if goal == "mapping" or goal == "mobs" then
    applyScenario("mapping", opts)
  else
    applyScenario("bossing", opts)
  end

  return {
    ok = true,
    characterLevel = charLvl,
    inferredAct = actGuess,
    appliedResPenalty = actResPen,
    selectedSkillGroups = targetGroups,
    rawUnbuffed = rawUnbuffed,
    unbuffed = unbuffedActAdjusted,
    mapping = mappingStats,
    bossing = bossingStats,
    manualBuffs = detectManualBuffs(),
    passiveTreeOutline = extractPassiveTreeOutline(),
  }
end

-- Deterministic PoE 2 1.0 Mechanics Profiler:
-- Inspects PoB2 SkillType flags, constant conversion/projectile restrictions, generators on bar/tree,
-- dual charge uptime impact, ranged distance accuracy, and defense/sustain diagnostic flags.
local function buildMechanicProfile(calcBase, opts)
  local prof = {
    mainSkill = "",
    consumesFrenzy = false,
    consumesPower = false,
    consumesEndurance = false,
    consumesAnyCharge = false,
    usesInfusions = false,
    usesCombo = false,
    consumesAilment = false,
    barrageable = false,
    isRangedAttack = false,
    isAttack = false,
    isSpell = false,
    isMinion = false,
    cannotPierce = false,
    cannotFork = false,
    cannotChain = false,
    cannotSplit = false,
    conversion = {},
    hasResonance = false,
    hasRakiataFlow = false,
    hasCurseOrExposure = false,
    hasEsRecoverySkill = false,
    detectedGenerators = {},
    passiveGenerators = {},
    manualGenerators = {},
    chargePayoffLines = {},
    chargeProbe = nil,
    rangedAccuracyProbe = nil,
    diagnostics = {},
  }

  local okProf = pcall(function()
    local mainSkill = build and build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.player and build.calcsTab.mainEnv.player.mainSkill
    local ge = mainSkill and mainSkill.activeEffect and mainSkill.activeEffect.grantedEffect
    prof.mainSkill = (ge and ge.name) or (mainSkill and mainSkill.activeEffect and mainSkill.activeEffect.srcInstance and mainSkill.activeEffect.srcInstance.nameSpec) or ""

    local st = (mainSkill and mainSkill.skillTypes) or (ge and ge.skillTypes) or {}
    local ST = SkillType or {}
    local function hasType(name)
      local tid = ST[name]
      return tid ~= nil and st[tid] == true
    end

    prof.consumesFrenzy = hasType("SkillConsumesFrenzyChargesOnUse")
    prof.consumesPower = hasType("SkillConsumesPowerChargesOnUse")
    prof.consumesEndurance = hasType("SkillConsumesEnduranceChargesOnUse")
    prof.consumesAnyCharge = prof.consumesFrenzy or prof.consumesPower or prof.consumesEndurance or hasType("ConsumesCharges")
    prof.usesInfusions = hasType("GeneratesInfusion") or hasType("GeneratesRemnants") or hasType("ConsumesInfusion")
    prof.usesCombo = hasType("ComboStacking") or hasType("SkillConsumesCombo")
    prof.consumesAilment = hasType("SkillConsumesShock") or hasType("SkillConsumesFreeze") or hasType("SkillConsumesIgnite") or hasType("SkillConsumesBleed") or hasType("SkillConsumesPoison") or hasType("SkillConsumesParried") or hasType("ConsumesFullyBrokenArmour")
    prof.barrageable = hasType("Barrageable")
    prof.isAttack = hasType("Attack")
    prof.isSpell = hasType("Spell")
    prof.isMinion = hasType("Minion") or hasType("CreatesMinion")
    prof.isRangedAttack = prof.isAttack and (hasType("Projectile") or hasType("RangedAttack"))

    -- Inspect statSets for conversion %, cannot_pierce/fork/chain, and infusion/charge hints + exact Charge Payoff text!
    if ge and type(ge.statSets) == "table" then
      local seenPayoff = {}
      for _, ss in ipairs(ge.statSets) do
        if type(ss) == "table" then
          local chargeStatVals = {}
          local hasChargeStat = false
          local function checkStatName(sName, sVal)
            local sl = tostring(sName or ""):lower()
            if sl == "cannot_pierce" then prof.cannotPierce = true end
            if sl == "projectiles_cannot_fork" then prof.cannotFork = true end
            if sl == "base_projectiles_cannot_chain" then prof.cannotChain = true end
            if sl == "projectiles_cannot_split" then prof.cannotSplit = true end
            if sl:find("frenzy_charge") or sl:find("power_charge") or sl:find("endurance_charge") or sl:find("per_charge") then
              chargeStatVals[sName] = (sVal ~= nil) and sVal or 1
              hasChargeStat = true
            end
            if sl:find("consume_frenzy_charge") or sl:find("frenzy_charge_to_") then
              prof.consumesFrenzy = true
              prof.consumesAnyCharge = true
            end
            if sl:find("consume_power_charge") or sl:find("power_charge_to_") then
              prof.consumesPower = true
              prof.consumesAnyCharge = true
            end
            if sl:find("consume_endurance_charge") or sl:find("endurance_charge_to_") then
              prof.consumesEndurance = true
              prof.consumesAnyCharge = true
            end
            if sl:find("infusion") or sl:find("remnant") then
              prof.usesInfusions = true
            end
            local conv = sl:match("physical_damage_%%_to_convert_to_(%a+)")
            if conv and num(sVal, 0) > 0 then
              prof.conversion[conv] = math.max(num(prof.conversion[conv], 0), num(sVal, 0))
            end
          end
          if type(ss.constantStats) == "table" then
            for _, cs in ipairs(ss.constantStats) do
              if type(cs) == "table" then checkStatName(cs[1], cs[2]) end
            end
          end
          if type(ss.stats) == "table" then
            local lvl1 = (ss.levels and ss.levels[1]) or {}
            for i, sName in ipairs(ss.stats) do
              checkStatName(sName, lvl1[i])
            end
          end
          if hasChargeStat and build.data and build.data.describeStats then
            local scope = ss.statDescriptionScope or "skill_stat_descriptions"
            local okD, dLines = pcall(build.data.describeStats, chargeStatVals, scope, 0)
            if okD and type(dLines) == "table" then
              for _, ln in ipairs(dLines) do
                if type(ln) == "string" and ln ~= "" then
                  local clean = ln:gsub("%^%x%x%x%x%x%x", ""):gsub("%^%d", ""):gsub("%[[^|%]]+|([^%]]+)%]", "%1"):gsub("%[([^%]]+)%]", "%1"):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")
                  if clean ~= "" and not seenPayoff[clean] and #prof.chargePayoffLines < 4 then
                    seenPayoff[clean] = true
                    table.insert(prof.chargePayoffLines, clean)
                  end
                end
              end
            end
          end
        end
      end
    end

    -- Check allocated Keystones (e.g. Resonance, Chaos Inoculation, Eternal Youth, Zealot's Oath)
    if build and build.spec and build.spec.allocNodes then
      for _, node in pairs(build.spec.allocNodes) do
        local dn = tostring(node and node.dn or ""):lower()
        if dn == "resonance" then prof.hasResonance = true end
        if dn == "eternal youth" or dn == "zealot's oath" then prof.hasEsRecoverySkill = true end
      end
    end

    -- Scan ALL enabled socket groups for charge/infusion generators, Rakiata's Flow, curses/exposure, ES recovery buffs
    local seenGen = {}
    local function addGen(name, kind)
      local k = name:lower()
      if seenGen[k] then return end
      seenGen[k] = true
      table.insert(prof.detectedGenerators, name)
      if kind == "passive" then table.insert(prof.passiveGenerators, name)
      else table.insert(prof.manualGenerators, name) end
    end

    if build and build.skillsTab and build.skillsTab.socketGroupList then
      for _, grp in ipairs(build.skillsTab.socketGroupList) do
        if grp and grp.enabled ~= false and type(grp.gemList) == "table" then
          for _, g in ipairs(grp.gemList) do
            if g and g.enabled ~= false then
              local gName = tostring((g.gemData and g.gemData.name) or g.nameSpec or "")
              local gl = gName:lower()
              if gl:find("rakiata") then prof.hasRakiataFlow = true end
              if gl:find("conductivity") or gl:find("flammability") or gl:find("hypothermia") or gl:find("elemental weakness") or gl:find("exposure") or gl:find("frost bomb") then
                prof.hasCurseOrExposure = true
              end
              if gl:find("ghost dance") or gl:find("grim feast") or gl:find("convalescence") then
                prof.hasEsRecoverySkill = true
              end
              -- Charge & Infusion generators
              if gl:find("combat frenzy") then addGen(gName, "passive")
              elseif gl:find("sniper's mark") or gl:find("snipers mark") then addGen(gName, "manual")
              elseif gl:find("parry") or gl:find("disengage") or gl:find("cull the weak") then addGen(gName, "manual")
              elseif gl:find("killing palm") or gl:find("power siphon") or gl:find("profane ritual") or gl:find("siphoning strike") or gl:find("lingering illusion") then addGen(gName, "manual")
              elseif gl:find("armour break") or gl:find("enduring impact") or gl:find("magma barrier") or gl:find("perfected endurance") then addGen(gName, "passive")
              elseif gl:find("orb of storms") or gl:find("frost bomb") or gl:find("living bomb") or gl:find("siphon elements") or gl:find("snap") then addGen(gName, "manual")
              end
            end
          end
        end
      end
    end

    -- Dual Charge Probe (0 charges vs active charges) with guaranteed state restoration!
    local ABSENT = {}
    local cfg = build and build.configTab and build.configTab.input
    if cfg and prof.consumesAnyCharge then
      local key = prof.consumesFrenzy and "useFrenzyCharges" or (prof.consumesPower and "usePowerCharges" or (prof.consumesEndurance and "useEnduranceCharges" or nil))
      local chargeLabel = prof.consumesFrenzy and "Frenzy" or (prof.consumesPower and "Power" or "Endurance")
      if key then
        local prevVal = cfg[key]
        if prevVal == nil then prevVal = ABSENT end
        local okProbe, probeRes = pcall(function()
          cfg[key] = false
          rebuildCalcs()
          local outOff = extractOutput(build.calcsTab and build.calcsTab.mainOutput)
          cfg[key] = true
          rebuildCalcs()
          local outOn = extractOutput(build.calcsTab and build.calcsTab.mainOutput)
          return {
            chargeType = chargeLabel,
            dpsWithoutCharges = outOff.combinedDps,
            dpsWithCharges = outOn.combinedDps,
            dpsGainPct = pctDelta(outOff.combinedDps, outOn.combinedDps),
            alreadyEnabledInConfig = (prevVal == true),
          }
        end)
        pcall(function()
          if prevVal == ABSENT then cfg[key] = nil else cfg[key] = prevVal end
          rebuildCalcs()
        end)
        if okProbe and probeRes then prof.chargeProbe = probeRes end
      end
    end

    -- Ranged Accuracy Distance Probe (close 1m = 10 vs long-range 12m = 120 units in PoE 2!) with guaranteed restore!
    if cfg and prof.isRangedAttack then
      local prevDist = cfg.enemyDistance
      if prevDist == nil then prevDist = ABSENT end
      local okDist, distRes = pcall(function()
        cfg.enemyDistance = 10
        rebuildCalcs()
        local closeHit = round1(num(build.calcsTab and build.calcsTab.mainOutput and build.calcsTab.mainOutput.HitChance, 100))
        cfg.enemyDistance = 120
        rebuildCalcs()
        local rangedHit = round1(num(build.calcsTab and build.calcsTab.mainOutput and build.calcsTab.mainOutput.HitChance, 100))
        return {
          closeHitChance = closeHit,
          rangedHitChance = rangedHit,
          dropPct = round1(closeHit - rangedHit),
        }
      end)
      pcall(function()
        if prevDist == ABSENT then cfg.enemyDistance = nil else cfg.enemyDistance = prevDist end
        rebuildCalcs()
      end)
      if okDist and distRes then prof.rangedAccuracyProbe = distRes end
    end

    -- Build Deterministic Diagnostic Flags
    local o = extractOutput(calcBase or (build.calcsTab and build.calcsTab.mainOutput))
    local function addDiag(code, severity, title, detail)
      table.insert(prof.diagnostics, { code = code, severity = severity, title = title, detail = detail })
    end

    if prof.consumesAnyCharge then
      local cType = prof.consumesFrenzy and "Frenzy" or (prof.consumesPower and "Power" or "Endurance")
      if #prof.passiveGenerators == 0 then
        local genNote = #prof.manualGenerators > 0
          and ("Only manual gem generators detected on your skill bar (" .. table.concat(prof.manualGenerators, ", ") .. ") — no automatic Spirit/passive gem generator (ignore if you generate charges via tree/gear/ascendancy).")
          or ("No " .. cType .. " Charge generator gem detected on your skill bar (ignore if generated via passives/gear/ascendancy).")
        local suggest = prof.consumesFrenzy
          and "Consider Combat Frenzy (30 Spirit + Electrocute/Freeze/Pin), Sniper's Mark, or Perpetual Charge / Profusion supports to keep empowered uptime high."
          or (prof.consumesPower
            and "Consider Combat Frenzy + Resonance, Profane Ritual, Killing Palm, or Lingering Illusion + Perpetual Charge for consistent boss uptime."
            or "Consider Armour Break II/III, Enduring Impact, or Resonance to sustain Endurance Charges on bosses.")
        addDiag(
          "CHARGE_LOOP_GAP",
          "medium",
          prof.mainSkill .. " Consumes " .. cType .. " Charges — Check Sustain Source",
          genNote .. " " .. suggest
        )
      elseif prof.chargeProbe and prof.chargeProbe.dpsGainPct >= 15 then
        addDiag(
          "CHARGE_SYNERGY_CORE",
          "info",
          prof.mainSkill .. " Gains +" .. tostring(prof.chargeProbe.dpsGainPct) .. "% DPS When Empowered By " .. cType .. " Charges",
          "Passive generator(s) active (" .. table.concat(prof.passiveGenerators, ", ") .. "). Weigh charge-retention supports (Perpetual Charge / Profusion) against pure paper-DPS supports!"
        )
      end
    end

    local manaSustain = o.manaRegen + o.manaLeech
    if o.manaCostPerSec >= 10 and manaSustain < o.manaCostPerSec * 0.88 and (o.manaCostPerSec - manaSustain) >= 2.5 then
      addDiag(
        "MANA_UNSUSTAINABLE",
        "high",
        string.format("Mana Sustain Deficit (%.1f/s cost vs %.1f/s regen+leech)", o.manaCostPerSec, manaSustain),
        "You will run out of mana during sustained boss fights! Avoid +Gem Level or high-multiplier supports until you add Mana Regen, Mana Leech, Inspiration, or lower mana cost."
      )
    end

    if prof.rangedAccuracyProbe and prof.rangedAccuracyProbe.rangedHitChance < 90 then
      addDiag(
        "RANGED_ACCURACY_DROP",
        "high",
        string.format("Ranged Accuracy Drops to %.1f%% at Distance (vs %.1f%% close)", prof.rangedAccuracyProbe.rangedHitChance, prof.rangedAccuracyProbe.closeHitChance),
        "PoE 2 ranged attacks lose up to 90% Accuracy at long range! Prioritize Accuracy Rating on Gloves/Rings/Weapon, Dexterity, Precision (Spirit), or Far Reach."
      )
    end

    if prof.hasRakiataFlow and prof.hasCurseOrExposure then
      addDiag(
        "RAKIATA_CONFLICT",
        "high",
        "Rakiata's Flow Anti-Synergy With Curses / Exposure",
        "Rakiata's Flow INVERTS enemy elemental resistances! Lowering enemy resistance with Curses, Exposure, or Penetration actively REDUCES your DPS with Rakiata's Flow."
      )
    elseif prof.hasCurseOrExposure and ((o.enemyFireRes ~= nil and o.enemyFireRes <= 0) or (o.enemyColdRes ~= nil and o.enemyColdRes <= 0) or (o.enemyLightningRes ~= nil and o.enemyLightningRes <= 0)) then
      addDiag(
        "PENETRATION_WASTED",
        "medium",
        "Enemy Resistance Already <= 0% (Penetration Gives 0% Extra Damage)",
        "In PoE 2, Penetration applies LAST and floors at 0%. Since your Curse/Exposure already pushes enemy res to 0% or negative, avoid Elemental Penetration supports/stats!"
      )
    end

    if o.energyShield >= 250 and o.energyShield >= o.life * 0.5 and not o.chaosInoculation and o.chaosRes < 15 then
      addDiag(
        "CHAOS_2X_ES_DANGER",
        "high",
        string.format("Chaos Deals 2x Damage to Your Energy Shield (Chaos Res: %d%%)", o.chaosRes),
        "In PoE 2, Chaos hits strip Energy Shield at DOUBLE rate (and Poison bypasses ES to Life)! Prioritize Chaos Resistance on Rings/Belt/Amethyst Charm or path toward CI."
      )
    end

    local totalPool = o.life + o.energyShield
    if o.energyShield >= 300 and totalPool > 0 and (o.energyShield / totalPool) >= 0.35 and o.esRechargeDelay >= 3.5 and o.esLeech <= 0 and not prof.hasEsRecoverySkill then
      addDiag(
        "ES_RECHARGE_TRAP",
        "medium",
        string.format("Slow ES Recharge Delay (%.1fs) Without Active ES Recovery", o.esRechargeDelay),
        "A ~4s Energy Shield recharge delay is lethal in sustained fights! Add Ghost Dance, Grim Feast, Faster Start of ES Recharge, Eternal Youth, or ES Leech."
      )
    end

    if o.energyShield > o.life * 1.1 and o.life < 1400 and o.stunThreshold > 0 and totalPool > 0 and o.stunThreshold < totalPool * 0.45 then
      addDiag(
        "STUN_OR_AILMENT_LOCK_RISK",
        "high",
        string.format("Low Stun/Ailment Threshold (%d Stun / %d Ailment vs %d ES)", o.stunThreshold, o.ailmentThreshold, o.energyShield),
        "Stun & Ailment Threshold scale off Life by default — ES builds get chain-frozen/stun-locked! Grab 'Additional Stun/Ailment Threshold based on % of ES' passives + Thawing/Stone Charms."
      )
    end

    if o.evasion >= 1500 and o.deflectChance < 15 and o.physMaxHit > 0 and o.physMaxHit < 4500 then
      addDiag(
        "EVASION_NO_DEFLECTION",
        "medium",
        string.format("High Evasion (%d) With Low Deflection (%.1f%%) & Phys Max Hit (%d)", o.evasion, o.deflectChance, o.physMaxHit),
        "Pure Evasion without Deflection feels great until a random hit gets through and 1-shots you. Stack Deflection Rating (40% less hit + ailment dmg on deflect!) and Life/ES."
      )
    end

    if o.spiritUnreserved >= 30 then
      addDiag(
        "UNUSED_SPIRIT",
        "medium",
        string.format("%d Unused Spirit Available!", o.spiritUnreserved),
        "You have free unreserved Spirit — consider slotting a 30-Spirit buff like Combat Frenzy, Ghost Dance, Wind Dancer, Herald of Thunder/Ice/Ash, Precision, Clarity, or Cannibalism!"
      )
    end
  end)

  if not okProf then
    prof.diagnostics = prof.diagnostics or {}
  end
  return prof
end

-- Anti-PoB-warrior mechanical trap & utility tags for PoE 2 1.0 support gems
local function analyzeSupportTraps(gemName, descText, statLines, baseOut, newOut, mechanicProfile)
  local n = tostring(gemName or ""):lower()
  local d = tostring(descText or ""):lower()
  local stJoined = type(statLines) == "table" and table.concat(statLines, " "):lower() or ""
  local full = d .. " " .. stJoined
  local warnings = {}
  local tags = {}

  if n:find("elemental focus") or full:find("cannot inflict elemental ailments") then
    table.insert(warnings, "Disables Shock, Freeze & Ignite on this skill — hurts Herald / Combat Frenzy / Shock synergies!")
    table.insert(tags, "no-ailments")
  end
  if n:find("brutality") or full:find("deal no elemental") or full:find("deal no chaos") then
    table.insert(warnings, "Removes ALL Elemental & Chaos damage — only use on pure Physical builds.")
    table.insert(tags, "pure-phys-only")
  end
  if n:find("concentrated effect") or full:find("less area of effect") then
    table.insert(warnings, "Shrinks AoE — strong for Bossing, feels worse for fast map clearing.")
    table.insert(tags, "boss-only-aoe")
  end
  if n:find("ambrosia") or full:find("consumes charges from your mana flask") or full:find("mana flask charges") then
    table.insert(warnings, "PoB-Warrior Trap: Drains Mana Flask charges every attack — bricks mana sustain in long fights!")
    table.insert(tags, "flask-drain")
  end
  if n:find("concoct") or full:find("consumes charges from your life flask") or full:find("life flask charges") then
    table.insert(warnings, "PoB-Warrior Trap: Drains Life Flask charges on use — leaves you with no emergency heal!")
    table.insert(tags, "flask-drain")
  end
  if n:find("hit and run") or n:find("volt") or n:find("perfection") or n:find("fresh clip") or n:find("ambush") or n:find("execute") or full:find("on low life") or full:find("on full life") then
    table.insert(warnings, "Conditional uptime bonus — paper DPS assumes 100% ideal condition/movement/timing.")
    table.insert(tags, "conditional")
  end
  if n:find("close combat") and mechanicProfile and mechanicProfile.isRangedAttack then
    table.insert(warnings, "Requires point-blank melee range — risky & inflated on a ranged skill!")
    table.insert(tags, "conditional")
  end
  if n:find("controlled destruction") or full:find("less critical") then
    table.insert(warnings, "Reduces Crit Chance — avoid if your build scales Crit or Cast on Crit.")
    table.insert(tags, "anti-crit")
  end
  if n:find("inhibitor") and mechanicProfile and mechanicProfile.consumesAnyCharge then
    table.insert(warnings, "Prevents Charge consumption — breaks " .. (mechanicProfile.mainSkill or "this skill") .. "'s empowered charge payoff!")
    table.insert(tags, "anti-charge")
  end
  if n:find("rakiata") and mechanicProfile and mechanicProfile.hasCurseOrExposure then
    table.insert(warnings, "Inverts enemy Elemental Res — drop Curses, Exposure & Penetration if you equip this!")
    table.insert(tags, "rakiata-invert")
  end
  if n:find("penetration") and mechanicProfile then
    if mechanicProfile.hasRakiataFlow then
      table.insert(warnings, "Anti-synergy with Rakiata's Flow (hurts inverted resistance!).")
      table.insert(tags, "pen-conflict")
    elseif mechanicProfile.hasCurseOrExposure then
      table.insert(warnings, "In PoE 2 Penetration floors at 0% — wasted if your Curse/Exposure already pushes enemy res <= 0%.")
      table.insert(tags, "pen-floor")
    end
  end
  if mechanicProfile then
    if (n:find("pierce") and mechanicProfile.cannotPierce) then
      table.insert(warnings, (mechanicProfile.mainSkill or "This skill") .. " cannot Pierce — dead projectile support!")
      table.insert(tags, "dead-proj")
    end
    if (n:find("fork") and mechanicProfile.cannotFork) then
      table.insert(warnings, (mechanicProfile.mainSkill or "This skill") .. " cannot Fork — dead projectile support!")
      table.insert(tags, "dead-proj")
    end
    if (n:find("chain") and mechanicProfile.cannotChain) then
      table.insert(warnings, (mechanicProfile.mainSkill or "This skill") .. " cannot Chain — dead projectile support!")
      table.insert(tags, "dead-proj")
    end
  end

  if n:find("perpetual charge") or n:find("profusion") or n:find("potential") or n:find("culmination") or n:find("harmonic remnants") or n:find("remnant potency") or n:find("magnetic remnants") or full:find("chance not to consume") or full:find("additional charge") then
    table.insert(tags, "charge-synergy")
  end
  if n:find("electrocute") or n:find("freeze") or n:find("glaciation") or n:find("blind") or n:find("pin") or n:find("maim") or n:find("overpower") or n:find("ruthless") or n:find("hinder") then
    table.insert(tags, "cc-utility")
  end
  if n:find("chain") or n:find("fork") or n:find("scattershot") or n:find("pierce") or n:find("magnified") or n:find("martial tempo") or n:find("rapid") then
    table.insert(tags, "clear-feel")
  end

  local manaBefore = num(baseOut.ManaCost, 0)
  local manaAfter = num(newOut.ManaCost, 0)
  local baseMps = num(baseOut.ManaCostPerSecond, manaBefore * num(baseOut.Speed, 0))
  local newMps = num(newOut.ManaCostPerSecond, manaAfter * num(newOut.Speed, 0))
  local sustain = num(newOut.ManaRegenRecovery, num(newOut.ManaRegen, 0)) + num(newOut.ManaLeechGainRate, 0)
  if newMps >= 15 and sustain > 0 and newMps > sustain * 1.05 and (baseMps <= sustain or (newMps - baseMps) >= 6) then
    table.insert(warnings, string.format("Breaks Mana sustain (%.1f/s cost vs %.1f/s regen+leech)!", newMps, sustain))
    table.insert(tags, "mana-break")
  elseif manaBefore > 0 and (manaAfter - manaBefore) / manaBefore >= 0.35 and manaAfter >= 25 then
    table.insert(warnings, string.format("High Mana cost jump (+%d%% → %d mana/use).", math.floor(((manaAfter - manaBefore) / manaBefore) * 100 + 0.5), math.floor(manaAfter + 0.5)))
  end

  return warnings, tags
end

local function isLineageSupport(gemData)
  if not gemData then return false end
  if gemData.lineage or gemData.isLineage then return true end
  local tags = gemData.tags or {}
  if tags.lineage then return true end
  local id = tostring(gemData.id or ""):lower()
  local name = tostring(gemData.name or ""):lower()
  if id:find("lineage") or name:find("'s ") or name:find("’s ") then
    return true
  end
  local ge = gemData.grantedEffect
  if ge and ge.isLineage then return true end
  return false
end

local fallbackAnointRecipes = nil
local function getFallbackAnointRecipes()
  if fallbackAnointRecipes ~= nil then return fallbackAnointRecipes end
  fallbackAnointRecipes = {}
  local fPath = pobDir .. "\\TreeData\\0_5\\tree.lua"
  local okLoad, tree05 = pcall(dofile, fPath)
  if okLoad and type(tree05) == "table" and type(tree05.nodes) == "table" then
    for _, n in pairs(tree05.nodes) do
      if type(n) == "table" and n.name and type(n.recipe) == "table" and #n.recipe > 0 then
        local list = {}
        for _, em in ipairs(n.recipe) do
          table.insert(list, tostring(em))
        end
        fallbackAnointRecipes[tostring(n.name):lower()] = list
      end
    end
  end
  return fallbackAnointRecipes
end

local function findMainSocketGroup()
  if not build or not build.skillsTab or not build.skillsTab.socketGroupList then return nil, 1 end
  local idx = num(build.mainSocketGroup, 1)
  local grp = build.skillsTab.socketGroupList[idx]
  if grp and grp.gemList and grp.gemList[1] then
    return grp, idx
  end
  for i, g in ipairs(build.skillsTab.socketGroupList) do
    if g.enabled ~= false and g.gemList and g.gemList[1] then
      return g, i
    end
  end
  return nil, 1
end

local function extractSupportTooltipInfo(gemData)
  local ge = gemData and gemData.grantedEffect
  local desc = (ge and ge.description) or ""
  local tagStr = (gemData and gemData.tagString) or ""
  local colorIdx = (ge and ge.color) or (gemData and gemData.color) or 0
  local colorName = colorIdx == 1 and "Strength" or colorIdx == 2 and "Dexterity" or colorIdx == 3 and "Intelligence" or ""
  local costMult = nil
  if ge and ge.levels and ge.levels[1] then
    costMult = tonumber(ge.levels[1].manaMultiplier or ge.levels[1].costMultiplier)
  end
  if not costMult and ge and ge.statSets and ge.statSets[1] and ge.statSets[1].levels and ge.statSets[1].levels[1] then
    costMult = tonumber(ge.statSets[1].levels[1].manaMultiplier or ge.statSets[1].levels[1].costMultiplier)
  end
  local statLines = {}
  if ge and ge.statSets and ge.statSets[1] and build.data and build.data.describeStats then
    local ss = ge.statSets[1]
    local statMapVals = {}
    if type(ss.constantStats) == "table" then
      for _, st in ipairs(ss.constantStats) do
        if type(st) == "table" and st[1] and st[2] ~= nil then
          statMapVals[st[1]] = st[2]
        end
      end
    end
    if type(ss.stats) == "table" then
      local lvl = (ss.levels and ss.levels[1]) or {}
      for i, sName in ipairs(ss.stats) do
        if sName then
          if lvl[i] ~= nil then
            statMapVals[sName] = lvl[i]
          elseif statMapVals[sName] == nil then
            statMapVals[sName] = 1
          end
        end
      end
    end
    local scope = ss.statDescriptionScope or "gem_stat_descriptions"
    local okDesc, lines = pcall(build.data.describeStats, statMapVals, scope, 0)
    if okDesc and type(lines) == "table" then
      for _, ln in ipairs(lines) do
        if type(ln) == "string" and ln ~= "" then
          local clean = ln:gsub("%^%x%x%x%x%x%x", ""):gsub("%^%d", ""):gsub("%[[^|%]]+|([^%]]+)%]", "%1"):gsub("%[([^%]]+)%]", "%1")
          table.insert(statLines, clean)
          if #statLines >= 8 then break end
        end
      end
    end
  end
  return {
    description = tostring(desc),
    tagString = tostring(tagStr),
    color = colorName,
    costMultiplier = costMult,
    statLines = statLines,
  }
end

local function runSupportGemScan(calcFunc, calcBase, mechanicProfile)
  local grp = findMainSocketGroup()
  if not grp then
    return { mainSkill = "", availableNow = {}, lineageSupports = {}, utilityOptions = {}, synergySupports = {}, currentSupports = {} }
  end
  pcall(function() build.skillsTab:ProcessSocketGroup(grp) end)
  local activeSkills = grp.displaySkillList
  if (not activeSkills or not activeSkills[1]) and build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.player and build.calcsTab.mainEnv.player.mainSkill then
    activeSkills = { build.calcsTab.mainEnv.player.mainSkill }
  end
  if not activeSkills or not activeSkills[1] then
    return { mainSkill = "", availableNow = {}, lineageSupports = {}, utilityOptions = {}, synergySupports = {}, currentSupports = {} }
  end

  local activeIdx = num(grp.mainActiveSkill, 1)
  local mainSkillName, mainShortName = formatGroupSkillLabels(grp, activeIdx)
  local equippedNames = {}
  local currentSupports = {}
  for i = 2, #grp.gemList do
    local g = grp.gemList[i]
    local gName = (g.gemData and g.gemData.name) or g.nameSpec or ""
    if gName ~= "" then
      equippedNames[gName:lower()] = true
      local isSup = (g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support)
      if isSup or not (g.gemData and g.gemData.grantedEffect) then
        table.insert(currentSupports, gName)
      end
    end
  end

  local availableNow = {}
  local lineageSupports = {}
  local utilityOptions = {}
  local synergySupports = {}
  local slotIdx = #grp.gemList + 1

  for gemId, gemData in pairs(build.data.gems or {}) do
    if gemData and gemData.grantedEffect and gemData.grantedEffect.support then
      local gName = gemData.name or ""
      if gName ~= "" and not equippedNames[gName:lower()] then
        local okSupport = false
        for _, activeSkill in ipairs(activeSkills) do
          local sOk, canSup = pcall(calcLib.canGrantedEffectSupportActiveSkill, gemData.grantedEffect, activeSkill)
          if sOk and canSup then
            okSupport = true
            break
          end
        end

        if okSupport then
          grp.gemList[slotIdx] = {
            level = build.skillsTab:ProcessGemLevel(gemData) or gemData.naturalMaxLevel or 1,
            quality = 0,
            count = 1,
            enabled = true,
            enableGlobal1 = true,
            enableGlobal2 = true,
            gemId = gemData.id,
            nameSpec = gemData.name,
            skillId = gemData.grantedEffectId,
            gemData = gemData,
          }
          local cOk, out = pcall(calcFunc, nil, false, nil, true)
          grp.gemList[slotIdx] = nil

          if cOk and out then
            local sDelta = computeSkillDelta(calcBase, out)
            local dPct = num(sDelta.pct, 0)
            local tip = extractSupportTooltipInfo(gemData)
            local desc = tip.description
            local warnings, tags = analyzeSupportTraps(gName, desc, tip.statLines, calcBase, out, mechanicProfile)
            local entry = {
              name = gName,
              dpsDeltaPct = dPct,
              metricLabel = sDelta.metricLabel,
              dpsAbs = sDelta.absDelta,
              manaCostDelta = round1(num(out.ManaCost, 0) - num(calcBase.ManaCost, 0)),
              lineage = isLineageSupport(gemData),
              tier = num(gemData.Tier, 0),
              reqLevel = num(gemData.reqLevel, 1),
              warnings = warnings,
              tags = tags,
              description = desc,
              tagString = tip.tagString,
              color = tip.color,
              costMultiplier = tip.costMultiplier,
              statLines = tip.statLines,
            }
            if entry.lineage then
              table.insert(lineageSupports, entry)
            else
              table.insert(availableNow, entry)
              local isChargeSyn = false
              local isUtil = false
              for _, t in ipairs(tags) do
                if t == "charge-synergy" then isChargeSyn = true end
                if t == "cc-utility" or t == "clear-feel" then isUtil = true end
              end
              if isChargeSyn and mechanicProfile and (mechanicProfile.consumesAnyCharge or mechanicProfile.usesInfusions or mechanicProfile.usesCombo) then
                entry.synergyReason = mechanicProfile.consumesAnyCharge
                  and ("Boosts empowered Charge uptime on " .. mainSkillName .. " — worth weighing even if PoB2 paper DPS shows +0%!")
                  or ("Enhances Infusion/Combo loop on " .. mainSkillName .. "!")
                table.insert(synergySupports, entry)
              end
              if isUtil then
                table.insert(utilityOptions, entry)
              end
            end
          end
        end
      end
    end
  end

  table.sort(availableNow, function(a, b) return a.dpsDeltaPct > b.dpsDeltaPct end)
  table.sort(lineageSupports, function(a, b) return a.dpsDeltaPct > b.dpsDeltaPct end)
  table.sort(utilityOptions, function(a, b) return a.dpsDeltaPct > b.dpsDeltaPct end)
  table.sort(synergySupports, function(a, b) return a.dpsDeltaPct > b.dpsDeltaPct end)

  local function takeTop(list, n)
    local out = {}
    for i = 1, math.min(#list, n) do out[i] = list[i] end
    return out
  end

  -- Guarantee per-tier coverage (top 8 for each Tier 1..5 + top 20 overall) so Tier 1/2 players are never starved!
  local function takeBalancedByTier(list, globalN, perTierN)
    local out = {}
    local seen = {}
    local tierCounts = {}
    for _, item in ipairs(list) do
      local key = tostring(item.name or ""):lower()
      local t = num(item.tier, 0)
      local takeGlobal = #out < globalN
      local takeTier = (t >= 1 and t <= 5) and (num(tierCounts[t], 0) < perTierN)
      if key ~= "" and not seen[key] and (takeGlobal or takeTier) then
        seen[key] = true
        table.insert(out, item)
        if t >= 1 and t <= 5 then
          tierCounts[t] = num(tierCounts[t], 0) + 1
        end
      end
    end
    table.sort(out, function(a, b) return a.dpsDeltaPct > b.dpsDeltaPct end)
    return out
  end

  return {
    mainSkill = mainSkillName,
    currentSupports = currentSupports,
    availableNow = takeBalancedByTier(availableNow, 20, 8),
    lineageSupports = takeTop(lineageSupports, 10),
    utilityOptions = takeBalancedByTier(utilityOptions, 10, 4),
    synergySupports = takeTop(synergySupports, 10),
  }
end

local function scoreMetric(dpsPct, ehpPct, focusTick)
  -- focusTick 1 = max damage, 4 = balanced, 7 = max defense
  local t = num(focusTick, 4)
  local defW = (t - 1) / 6.0 -- 0.0 at tick 1, 0.5 at tick 4, 1.0 at tick 7
  local offW = 1.0 - defW
  return dpsPct * offW + ehpPct * defW
end

local function runPassiveAndAnointScan(calcFunc, calcBase, focusTick, includeAnoints)
  if not build or not build.spec or not build.spec.nodes then
    return { nextPassives = {}, respecCandidates = {}, ascendancyOrder = {}, anointments = {} }
  end

  local baseDps = num(calcBase.CombinedDPS, num(calcBase.TotalDPS, num(calcBase.AverageDamage, 0)))
  local baseEhp = num(calcBase.TotalEHP, 0)
  local baseLife = num(calcBase.Life, 0)
  local baseEs = num(calcBase.EnergyShield, 0)

  local nextPassives = {}
  local respecCandidates = {}
  local ascendancyOrder = {}
  local anointments = {}

  local curAsc = tostring(build.spec.curAscendClassName or ""):lower()
  local curClass = tostring(build.spec.curClassName or ""):lower()

  -- 1. Reachable unallocated Notables & Keystones (real path-cost DPS/pt & EHP/pt!)
  for id, node in pairs(build.spec.nodes) do
    if node and node.dn and node.dn ~= "" then
      local isAlloc = build.spec.allocNodes[id] ~= nil
      local isNotableOrKeystone = (node.type == "Notable" or node.type == "Keystone")

      if not isAlloc and isNotableOrKeystone and not node.ascendancyName and node.path and node.pathDist and node.pathDist >= 1 and node.pathDist <= 8 then
        local addSet = {}
        for _, pNode in ipairs(node.path) do
          addSet[pNode] = true
        end
        addSet[node] = true
        local cOk, out = pcall(calcFunc, { addNodes = addSet }, false, nil, false)
        if cOk and out then
          local dPct = num(computeSkillDelta(calcBase, out).pct, 0)
          local newEhp = num(out.TotalEHP, 0)
          local ePct = pctDelta(baseEhp, newEhp)
          local pts = math.max(1, num(node.pathDist, 1))
          if dPct > 0.5 or ePct > 0.5 then
            table.insert(nextPassives, {
              id = tostring(id),
              name = node.dn,
              type = node.type,
              points = pts,
              dpsDeltaPct = dPct,
              ehpDeltaPct = ePct,
              dpsPerPoint = round1(dPct / pts),
              ehpPerPoint = round1(ePct / pts),
              scorePerPoint = round1(scoreMetric(dPct, ePct, focusTick) / pts),
              lifeDelta = math.floor(num(out.Life, 0) - baseLife + 0.5),
              esDelta = math.floor(num(out.EnergyShield, 0) - baseEs + 0.5),
              stats = node.sd or {},
            })
          end
        end
      end

      -- 2. Allocated notables check for Respec Wins (find weak allocated notables!)
      if isAlloc and node.type == "Notable" and not node.ascendancyName then
        local remSet = { [node] = true }
        local cOk, out = pcall(calcFunc, { removeNodes = remSet }, false, nil, false)
        if cOk and out then
          local newEhp = num(out.TotalEHP, 0)
          local lossDps = round1(-num(computeSkillDelta(calcBase, out).pct, 0))
          local lossEhp = round1(-pctDelta(baseEhp, newEhp))
          table.insert(respecCandidates, {
            id = tostring(id),
            name = node.dn,
            dpsLossPct = lossDps,
            ehpLossPct = lossEhp,
            combinedValue = round1(scoreMetric(lossDps, lossEhp, focusTick)),
            stats = node.sd or {},
          })
        end
      end

      -- 3. Unallocated Ascendancy Notables (current Ascendancy, or all class Ascendancies if not yet ascended!)
      if not isAlloc and node.ascendancyName and node.type == "Notable" then
        local ascLower = tostring(node.ascendancyName):lower()
        local matchAsc = (curAsc ~= "" and curAsc ~= "none" and ascLower == curAsc)
        if not matchAsc and (curAsc == "" or curAsc == "none") and build.spec.tree and build.spec.tree.classes then
          local cls = build.spec.tree.classes[build.spec.curClassId]
          if cls and cls.ascendancies then
            for _, aInfo in pairs(cls.ascendancies) do
              if aInfo and tostring(aInfo.name or ""):lower() == ascLower then
                matchAsc = true
                break
              end
            end
          end
        end
        if matchAsc then
          local addSet = { [node] = true }
          local cOk, out = pcall(calcFunc, { addNodes = addSet }, false, nil, false)
          if cOk and out then
            local dPct = num(computeSkillDelta(calcBase, out).pct, 0)
            local newEhp = num(out.TotalEHP, 0)
            local ePct = pctDelta(baseEhp, newEhp)
            table.insert(ascendancyOrder, {
              id = tostring(id),
              name = node.dn,
              ascendancy = node.ascendancyName,
              dpsDeltaPct = dPct,
              ehpDeltaPct = ePct,
              score = round1(scoreMetric(dPct, ePct, focusTick)),
              stats = node.sd or {},
            })
          end
        end
      end

      -- 4. All Anointable Notables (prefer native 1.0 tree recipe; fall back to 0.5 recipe table by Notable name!)
      local treeNode = build.spec.tree and build.spec.tree.nodes and build.spec.tree.nodes[id]
      local recipe = node.recipe or (treeNode and treeNode.recipe)
      if (not recipe or #recipe == 0) and includeAnoints and not node.ascendancyName and node.type == "Notable" then
        local fb = getFallbackAnointRecipes()
        recipe = fb[tostring(node.dn):lower()]
      end
      local canAnoint = (recipe and #recipe > 0)
      if includeAnoints and not isAlloc and node.type == "Notable" and not node.ascendancyName and canAnoint then
        local addSet = { [node] = true }
        local cOk, out = pcall(calcFunc, { addNodes = addSet }, false, nil, false)
        if cOk and out then
          local dPct = num(computeSkillDelta(calcBase, out).pct, 0)
          local newEhp = num(out.TotalEHP, 0)
          local ePct = pctDelta(baseEhp, newEhp)
          if dPct > 0.8 or ePct > 0.8 then
            local emotions = {}
            if recipe and #recipe > 0 then
              for _, em in ipairs(recipe) do
                table.insert(emotions, tostring(em))
              end
            end
            table.insert(anointments, {
              id = tostring(id),
              name = node.dn,
              emotions = emotions,
              dpsDeltaPct = dPct,
              ehpDeltaPct = ePct,
              score = round1(scoreMetric(dPct, ePct, focusTick)),
              lifeDelta = math.floor(num(out.Life, 0) - baseLife + 0.5),
              esDelta = math.floor(num(out.EnergyShield, 0) - baseEs + 0.5),
              stats = node.sd or {},
            })
          end
        end
      end
    end
  end

  table.sort(nextPassives, function(a, b) return a.scorePerPoint > b.scorePerPoint end)
  table.sort(respecCandidates, function(a, b) return a.combinedValue < b.combinedValue end)
  table.sort(ascendancyOrder, function(a, b) return a.score > b.score end)
  table.sort(anointments, function(a, b) return a.score > b.score end)

  local function takeTop(list, n)
    local out = {}
    for i = 1, math.min(#list, n) do out[i] = list[i] end
    return out
  end

  -- Only flag real respec wins where the weakest allocated notable is clearly weaker than the top unallocated per-point gain!
  local bestGainPerPt = (nextPassives[1] and nextPassives[1].scorePerPoint) or 0
  local respecWins = {}
  for _, rc in ipairs(respecCandidates) do
    if bestGainPerPt > 1.0 and rc.combinedValue < bestGainPerPt * 0.65 then
      table.insert(respecWins, rc)
      if #respecWins >= 5 then break end
    end
  end

  return {
    nextPassives = takeTop(nextPassives, 15),
    respecWins = respecWins,
    ascendancyOrder = takeTop(ascendancyOrder, 8),
    anointments = takeTop(anointments, 20),
  }
end

local function runStatWeights(calcFunc, calcBase, mechanicProfile)
  local baseDps = num(calcBase.CombinedDPS, num(calcBase.TotalDPS, num(calcBase.AverageDamage, 0)))
  local baseEhp = num(calcBase.TotalEHP, 0)
  local probes = {
    { label = "+1 to Level of all Skill Gems", mod = "+1 to Level of all Skill Gems", jewelMod = false },
    { label = "+10% Attack Speed", mod = "10% increased Attack Speed", jewelMod = true },
    { label = "+10% Cast Speed", mod = "10% increased Cast Speed", jewelMod = true },
    { label = "+20% Increased Damage", mod = "20% increased Damage", jewelMod = true },
    { label = "+40% Critical Hit Chance", mod = "40% increased Critical Hit Chance", jewelMod = true },
    { label = "+20% Critical Damage Bonus", mod = "+20% to Critical Damage Bonus", jewelMod = true },
    { label = "+100 Maximum Life", mod = "+100 to maximum Life", jewelMod = false },
    { label = "+15% Maximum Energy Shield", mod = "15% increased maximum Energy Shield", jewelMod = true },
    { label = "+20% Armour / Evasion", mod = "20% increased Armour and Evasion", jewelMod = true },
    { label = "+15% All Elemental Resistances", mod = "+15% to all Elemental Resistances", jewelMod = true },
    { label = "+15% Chaos Resistance", mod = "+15% to Chaos Resistance", jewelMod = false },
  }
  if mechanicProfile and mechanicProfile.isAttack then
    table.insert(probes, { label = "Adds 10 to 20 Physical Damage to Attacks", mod = "Adds 10 to 20 Physical Damage to Attacks", jewelMod = false })
    table.insert(probes, { label = "Adds 10 to 20 Lightning Damage to Attacks", mod = "Adds 10 to 20 Lightning Damage to Attacks", jewelMod = false })
    table.insert(probes, { label = "+250 Accuracy Rating", mod = "+250 to Accuracy Rating", jewelMod = true })
  end
  if mechanicProfile and not mechanicProfile.hasRakiataFlow then
    table.insert(probes, { label = "Damage Penetrates 10% Elemental Resistances", mod = "Damage Penetrates 10% Elemental Resistances", jewelMod = true })
  end
  if num(calcBase.Evasion, 0) >= 300 then
    table.insert(probes, { label = "+200 Deflection Rating", mod = "+200 to Deflection Rating", jewelMod = true })
  end
  if num(calcBase.EnergyShield, 0) >= 200 then
    table.insert(probes, { label = "+15% Faster Start of ES Recharge", mod = "15% faster start of Energy Shield Recharge", jewelMod = true })
  end

  local weights = {}
  local jewelPriority = {}
  local customTextBase = (build.configTab and build.configTab.input and build.configTab.input.customMods) or ""

  for _, p in ipairs(probes) do
    if build.configTab and build.configTab.input then
      build.configTab.input.customMods = (customTextBase ~= "" and (customTextBase .. "\n") or "") .. p.mod
      pcall(function() build.configTab:BuildModList() end)
      local cOk, out = pcall(function()
        build.calcsTab:BuildOutput()
        return build.calcsTab.mainOutput
      end)
      build.configTab.input.customMods = customTextBase
      if cOk and out then
        local dPct = num(computeSkillDelta(calcBase, out).pct, 0)
        local newEhp = num(out.TotalEHP, 0)
        local ePct = pctDelta(baseEhp, newEhp)
        if math.abs(dPct) >= 0.2 or math.abs(ePct) >= 0.2 then
          local row = { label = p.label, dpsDeltaPct = dPct, ehpDeltaPct = ePct }
          table.insert(weights, row)
          if p.jewelMod then
            table.insert(jewelPriority, row)
          end
        end
      end
    end
  end

  if build.configTab and build.configTab.input then
    build.configTab.input.customMods = customTextBase
    pcall(function() build.configTab:BuildModList() end)
    pcall(function() build.calcsTab:BuildOutput() end)
  end

  table.sort(weights, function(a, b) return (a.dpsDeltaPct + a.ehpDeltaPct) > (b.dpsDeltaPct + b.ehpDeltaPct) end)
  table.sort(jewelPriority, function(a, b) return (a.dpsDeltaPct + a.ehpDeltaPct) > (b.dpsDeltaPct + b.ehpDeltaPct) end)
  return weights, jewelPriority
end

local function normalizeSlotName(slotRaw)
  local raw = tostring(slotRaw or "")
  local s = raw:lower()
  if build and build.itemsTab and build.itemsTab.slots and build.itemsTab.slots[raw] then
    return raw
  end
  if s:find("weapon 2 swap") then return "Weapon 2 Swap" end
  if s:find("weapon 1 swap") then return "Weapon 1 Swap" end
  if s:find("weapon 2") or s:find("offhand") or s:find("shield") or s:find("quiver") or s:find("focus") then return "Weapon 2" end
  if s:find("weapon") or s:find("bow") or s:find("spear") or s:find("staff") or s:find("wand") or s:find("crossbow") or s:find("mace") or s:find("quarterstaff") or s:find("sword") or s:find("axe") or s:find("sceptre") then return "Weapon 1" end
  if s:find("helm") then return "Helmet" end
  if s:find("body") or s:find("chest") then return "Body Armour" end
  if s:find("glove") then return "Gloves" end
  if s:find("boot") then return "Boots" end
  if s:find("amulet") then return "Amulet" end
  if s:find("ring 3") then return "Ring 3" end
  if s:find("ring 2") then return "Ring 2" end
  if s:find("ring") then return "Ring 1" end
  if s:find("belt") then return "Belt" end
  return raw
end

local function collectItemWarnings(itemObj, b, a, charLvl)
  local warnings = {}
  local fCap = num(a.fireResMax, 75)
  local cCap = num(a.coldResMax, 75)
  local lCap = num(a.lightningResMax, 75)
  local chCap = num(a.chaosResMax, 75)
  if a.fireRes < fCap and a.fireRes < b.fireRes then table.insert(warnings, string.format("Fire Res -%d%% (%d%% → %d%%)", b.fireRes - a.fireRes, b.fireRes, a.fireRes)) end
  if a.coldRes < cCap and a.coldRes < b.coldRes then table.insert(warnings, string.format("Cold Res -%d%% (%d%% → %d%%)", b.coldRes - a.coldRes, b.coldRes, a.coldRes)) end
  if a.lightningRes < lCap and a.lightningRes < b.lightningRes then table.insert(warnings, string.format("Lightning Res -%d%% (%d%% → %d%%)", b.lightningRes - a.lightningRes, b.lightningRes, a.lightningRes)) end
  if (not a.chaosInoculation) and a.chaosRes < chCap and a.chaosRes < b.chaosRes then table.insert(warnings, string.format("Chaos Res -%d%% (%d%% → %d%%)", b.chaosRes - a.chaosRes, b.chaosRes, a.chaosRes)) end
  if itemObj and itemObj.requirements then
    local reqLvl = num(itemObj.requirements.level, 0)
    if reqLvl > num(charLvl, 1) then
      table.insert(warnings, string.format("Requires Level %d (you are Lvl %d)", reqLvl, math.floor(num(charLvl, 1))))
    end
    if num(itemObj.requirements.str, 0) > a.str then table.insert(warnings, string.format("Short %d Strength", num(itemObj.requirements.str, 0) - a.str)) end
    if num(itemObj.requirements.dex, 0) > a.dex then table.insert(warnings, string.format("Short %d Dexterity", num(itemObj.requirements.dex, 0) - a.dex)) end
    if num(itemObj.requirements.int, 0) > a.int then table.insert(warnings, string.format("Short %d Intelligence", num(itemObj.requirements.int, 0) - a.int)) end
  end
  return warnings
end

local function resGainBelowCap(beforeRes, afterRes)
  return math.min(75, num(afterRes, 0)) - math.min(75, num(beforeRes, 0))
end

local function scoreSlotCandidate(cand)
  local dpsScore = num(cand.dpsDeltaPct, 0)
  local ehpScore = num(cand.ehpDeltaPct, 0)
  local rGap = resGainBelowCap(cand.before.fireRes, cand.after.fireRes)
             + resGainBelowCap(cand.before.coldRes, cand.after.coldRes)
             + resGainBelowCap(cand.before.lightningRes, cand.after.lightningRes)
  return dpsScore + (ehpScore * 0.65) + (rGap * 0.25)
end

local function evalSingleSlotWithBefore(slotName, itemObj, pinnedGroups, beforeSnaps, beforeOut, charLvl)
  local slotObj = build.itemsTab and build.itemsTab.slots and build.itemsTab.slots[slotName]
  if not slotObj then
    return nil, "Slot not found: " .. tostring(slotName)
  end
  local savedSlots = {}
  local addedId = nil
  local offhandCleared = false
  local afterSnaps, afterPrimaryRaw = nil, nil

  local okEval, evalErr = pcall(function()
    savedSlots[slotName] = slotObj.selItemId or 0
    -- Also preserve Weapon 2 unconditionally when replacing Weapon 1 in case PoB2 auto-clears offhand!
    if slotName == "Weapon 1" and build.itemsTab.slots["Weapon 2"] then
      savedSlots["Weapon 2"] = build.itemsTab.slots["Weapon 2"].selItemId or 0
    end
    build.itemsTab:AddItem(itemObj, true)
    if not itemObj.id then error("PoB2 AddItem did not assign item id") end
    addedId = itemObj.id
    slotObj:SetSelItemId(addedId)

    -- Accurate 2H Weapon simulation: clear Weapon 2 (Focus/Shield) when equipping a non-Bow 2H weapon in Weapon 1!
    if slotName == "Weapon 1" and isTwoHandedNoOffhand(itemObj) then
      local w2Slot = build.itemsTab.slots["Weapon 2"]
      if w2Slot and (w2Slot.selItemId or 0) ~= 0 then
        w2Slot:SetSelItemId(0)
        offhandCleared = true
      end
    end

    afterSnaps, afterPrimaryRaw = measurePinnedGroups(pinnedGroups)
  end)

  -- Unconditional slot + temporary item cleanup
  pcall(function()
    for sName, prevId in pairs(savedSlots) do
      if build.itemsTab.slots[sName] then
        build.itemsTab.slots[sName]:SetSelItemId(prevId)
      end
    end
    if addedId then
      if build.itemsTab.items then build.itemsTab.items[addedId] = nil end
      if build.itemsTab.itemOrderList then
        for i = #build.itemsTab.itemOrderList, 1, -1 do
          if build.itemsTab.itemOrderList[i] == addedId then
            table.remove(build.itemsTab.itemOrderList, i)
          end
        end
      end
    end
  end)

  if not okEval or not afterSnaps then
    return nil, tostring(evalErr or "Simulation failed")
  end

  local afterOut = extractOutput(afterPrimaryRaw)
  local perSkill, headlinePct, headlineMetric, headlineFromZero = compareMultiSkillSnaps(beforeSnaps, afterSnaps)
  local warnings = collectItemWarnings(itemObj, beforeOut, afterOut, charLvl)
  local unrecognizedMods = {}
  pcall(function()
    local function scanModList(list)
      if type(list) ~= "table" then return end
      for _, m in ipairs(list) do
        if type(m) == "table" and type(m.line) == "string" and m.line ~= "" then
          local parsedCount = (type(m.modList) == "table" and #m.modList) or 0
          if parsedCount == 0 and not m.line:match("^%s*Requires") and not m.line:match("^%s*Item Level") and not m.line:match("^%s*Sockets") and not m.line:match("^%s*Corrupted") then
            table.insert(unrecognizedMods, m.line)
          end
        end
      end
    end
    scanModList(itemObj.explicitModLines)
    scanModList(itemObj.implicitModLines)
    scanModList(itemObj.enchantModLines)
    scanModList(itemObj.runeModLines)
  end)
  return {
    ok = true,
    slot = slotName,
    itemName = itemObj.name or itemObj.baseName or "Simulated Item",
    dpsDeltaPct = headlinePct,
    dpsMetricLabel = headlineMetric,
    fromZero = headlineFromZero,
    perSkill = perSkill,
    offhandCleared = offhandCleared,
    ehpDeltaPct = pctDelta(beforeOut.totalEhp, afterOut.totalEhp),
    lifeDelta = afterOut.life - beforeOut.life,
    esDelta = afterOut.energyShield - beforeOut.energyShield,
    manaDelta = {
      costBefore = beforeOut.manaCost,
      costAfter = afterOut.manaCost,
      costDiff = round1(afterOut.manaCost - beforeOut.manaCost),
      regenBefore = beforeOut.manaRegen,
      regenAfter = afterOut.manaRegen,
      netBefore = beforeOut.netManaRegen,
      netAfter = afterOut.netManaRegen,
    },
    unrecognizedMods = unrecognizedMods,
    resDeltas = {
      fire = afterOut.fireRes - beforeOut.fireRes,
      cold = afterOut.coldRes - beforeOut.coldRes,
      lightning = afterOut.lightningRes - beforeOut.lightningRes,
      chaos = afterOut.chaosRes - beforeOut.chaosRes,
    },
    before = beforeOut,
    after = afterOut,
    warnings = warnings,
  }, nil
end

local function simulateSingleItem(slotRaw, itemText, selectedSkillGroups)
  if not build or not build.calcsTab or not build.itemsTab then return { ok = false, error = "No build loaded" } end
  if not itemText or itemText == "" then return { ok = false, error = "Empty item text" } end
  local okItem, itemObj = pcall(function() return new("Item"):Item(itemText) end)
  if not okItem or not itemObj or not itemObj.base then
    return { ok = false, error = "PoB2 could not parse item text" }
  end

  local rawTrim = tostring(slotRaw or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
  local primaryAuto = (itemObj.GetPrimarySlot and itemObj:GetPrimarySlot()) or "Weapon 1"
  local slot = normalizeSlotName(rawTrim ~= "" and slotRaw or primaryAuto)
  local isGenericRing = (rawTrim == "ring") or (rawTrim == "" and normalizeSlotName(primaryAuto) == "Ring 1")

  local targetGroups = resolveTargetSkillGroups(selectedSkillGroups)
  if type(selectedSkillGroups) == "table" and #selectedSkillGroups > 0 and #targetGroups == 0 then
    return { ok = false, error = "Requested skill group not found or disabled in this build" }
  end
  local savedSel = saveSkillSelectionState()
  local charLvl = (type(activeScenarioLiveLevel) == "number" and activeScenarioLiveLevel >= 1 and activeScenarioLiveLevel <= 100) and activeScenarioLiveLevel or num(build.characterLevel, 1)
  local bestRes, errMsg = nil, nil

  local okOuter, outerErr = pcall(function()
    local pinnedGroups, beforeSnaps, beforePrimaryRaw = pinTargetSkillGroups(targetGroups)
    local beforeOut = extractOutput(beforePrimaryRaw)

    if isGenericRing and build.itemsTab.slots["Ring 1"] and build.itemsTab.slots["Ring 2"] then
      local r1, e1 = evalSingleSlotWithBefore("Ring 1", itemObj, pinnedGroups, beforeSnaps, beforeOut, charLvl)
      -- Re-parse a fresh Item instance for Ring 2 so PoB2 AddItem never reuses deleted item metadata
      local okI2, itemObj2 = pcall(function() return new("Item"):Item(itemText) end)
      local r2, e2 = nil, nil
      if okI2 and itemObj2 and itemObj2.base then
        r2, e2 = evalSingleSlotWithBefore("Ring 2", itemObj2, pinnedGroups, beforeSnaps, beforeOut, charLvl)
      end
      if r1 and r2 then
        if scoreSlotCandidate(r2) > scoreSlotCandidate(r1) + 0.05 then
          bestRes = r2
        else
          bestRes = r1
        end
        bestRes.testedBothRings = true
      elseif r1 then
        bestRes = r1
      elseif r2 then
        bestRes = r2
      else
        errMsg = e1 or e2 or "Ring simulation failed"
      end
    else
      bestRes, errMsg = evalSingleSlotWithBefore(slot, itemObj, pinnedGroups, beforeSnaps, beforeOut, charLvl)
    end
  end)

  -- Unconditionally restore original skill selection & full calcs!
  restoreSkillSelectionState(savedSel)

  if not okOuter then
    return { ok = false, error = "PoB2 simulation failed: " .. tostring(outerErr) }
  end
  if not bestRes then
    return { ok = false, error = "PoB2 simulation failed for slot " .. tostring(slot) .. (errMsg and (": " .. tostring(errMsg)) or "") }
  end
  return bestRes
end

local function simulateBundle(itemsList, selectedSkillGroups)
  if not build or not build.itemsTab or not build.calcsTab then return { ok = false, error = "No build loaded" } end
  if type(itemsList) ~= "table" or #itemsList == 0 then return { ok = false, error = "Empty bundle" } end

  local targetGroups = resolveTargetSkillGroups(selectedSkillGroups)
  if type(selectedSkillGroups) == "table" and #selectedSkillGroups > 0 and #targetGroups == 0 then
    return { ok = false, error = "Requested skill group not found or disabled in this build" }
  end
  local savedSel = saveSkillSelectionState()
  local charLvl = (type(activeScenarioLiveLevel) == "number" and activeScenarioLiveLevel >= 1 and activeScenarioLiveLevel <= 100) and activeScenarioLiveLevel or num(build.characterLevel, 1)

  -- Reserve explicit Ring 1 / Ring 2 slots FIRST so generic "Ring" never steals an explicit ring slot!
  local explicitRing1, explicitRing2 = false, false
  local genericRingCount = 0
  local genericRingIdx = nil
  for idx, entry in ipairs(itemsList) do
    local rl = tostring(entry.slot or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
    if rl == "ring 1" then explicitRing1 = true
    elseif rl == "ring 2" then explicitRing2 = true
    elseif rl == "ring" then
      genericRingCount = genericRingCount + 1
      genericRingIdx = idx
    end
  end
  local preferredRingSlot = nil
  if genericRingCount == 1 and genericRingIdx and build.itemsTab.slots["Ring 1"] and build.itemsTab.slots["Ring 2"] then
    if explicitRing1 and not explicitRing2 then
      preferredRingSlot = "Ring 2"
    elseif explicitRing2 and not explicitRing1 then
      preferredRingSlot = "Ring 1"
    elseif not explicitRing1 and not explicitRing2 then
      local ringProbe = simulateSingleItem("Ring", itemsList[genericRingIdx].itemText or "", selectedSkillGroups)
      if ringProbe and ringProbe.ok and (ringProbe.slot == "Ring 1" or ringProbe.slot == "Ring 2") then
        preferredRingSlot = ringProbe.slot
      end
    end
  end

  local savedSlots = {}
  local addedIds = {}
  local simulatedSlots = {}
  local skippedItems = {}
  local parsedItems = {}
  local usedSlots = {}
  local equipped2hNoOffhand = false
  local pinnedGroups, beforeSnaps, beforePrimaryRaw = nil, nil, nil
  local afterSnaps, afterPrimaryRaw = nil, nil

  local okSim, simErr = pcall(function()
    pinnedGroups, beforeSnaps, beforePrimaryRaw = pinTargetSkillGroups(targetGroups)

    -- Always process Weapon 1 before Weapon 2 so 2H weapons cleanly guard against conflicting offhands!
    local orderedIdxs = {}
    for idx = 1, #itemsList do table.insert(orderedIdxs, idx) end
    table.sort(orderedIdxs, function(a, b)
      local sa = normalizeSlotName(itemsList[a].slot or "")
      local sb = normalizeSlotName(itemsList[b].slot or "")
      local pa = sa == "Weapon 1" and 1 or (sa == "Weapon 2" and 3 or 2)
      local pb = sb == "Weapon 1" and 1 or (sb == "Weapon 2" and 3 or 2)
      if pa ~= pb then return pa < pb end
      return a < b
    end)

    for _, idx in ipairs(orderedIdxs) do
      local entry = itemsList[idx]
      local okItem, itemObj = pcall(function() return new("Item"):Item(entry.itemText or "") end)
      if not okItem or not itemObj or not itemObj.base then
        table.insert(skippedItems, { index = idx, slot = tostring(entry.slot or ""), reason = "Unparseable item text" })
      else
        local rl = tostring(entry.slot or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
        local slotName = (idx == genericRingIdx and preferredRingSlot)
          or normalizeSlotName(entry.slot or (itemObj.GetPrimarySlot and itemObj:GetPrimarySlot()) or "")
        if (slotName == "Ring 1" or rl == "ring") and usedSlots["Ring 1"] and not usedSlots["Ring 2"] and build.itemsTab.slots["Ring 2"] then
          slotName = "Ring 2"
        elseif slotName == "Ring 2" and usedSlots["Ring 2"] and not usedSlots["Ring 1"] and build.itemsTab.slots["Ring 1"] then
          slotName = "Ring 1"
        end
        local slotObj = build.itemsTab.slots and build.itemsTab.slots[slotName]
        if not slotObj then
          table.insert(skippedItems, { index = idx, slot = slotName, reason = "Unknown PoB2 slot" })
        elseif slotName == "Weapon 2" and equipped2hNoOffhand then
          table.insert(skippedItems, { index = idx, slot = slotName, reason = "Cannot equip offhand with 2-handed weapon" })
        elseif usedSlots[slotName] then
          table.insert(skippedItems, { index = idx, slot = slotName, reason = "Duplicate slot in bundle" })
        else
          usedSlots[slotName] = true
          if savedSlots[slotName] == nil then
            savedSlots[slotName] = slotObj.selItemId or 0
          end
          if slotName == "Weapon 1" and build.itemsTab.slots["Weapon 2"] and savedSlots["Weapon 2"] == nil then
            savedSlots["Weapon 2"] = build.itemsTab.slots["Weapon 2"].selItemId or 0
          end
          build.itemsTab:AddItem(itemObj, true)
          if itemObj.id then
            table.insert(addedIds, itemObj.id)
            table.insert(parsedItems, itemObj)
            slotObj:SetSelItemId(itemObj.id)
            table.insert(simulatedSlots, slotName)
            if slotName == "Weapon 1" and isTwoHandedNoOffhand(itemObj) then
              equipped2hNoOffhand = true
              local w2Slot = build.itemsTab.slots["Weapon 2"]
              if w2Slot and (w2Slot.selItemId or 0) ~= 0 then
                w2Slot:SetSelItemId(0)
              end
            end
          end
        end
      end
    end

    if #simulatedSlots > 0 then
      afterSnaps, afterPrimaryRaw = measurePinnedGroups(pinnedGroups)
    end
  end)

  -- ALWAYS restore exact original equipped state (clean both items map AND itemOrderList even on error)!
  pcall(function()
    for slotName, prevId in pairs(savedSlots) do
      if build.itemsTab.slots[slotName] then
        build.itemsTab.slots[slotName]:SetSelItemId(prevId)
      end
    end
    local removedSet = {}
    for _, id in ipairs(addedIds) do
      removedSet[id] = true
      if build.itemsTab.items then build.itemsTab.items[id] = nil end
    end
    if build.itemsTab.itemOrderList then
      for i = #build.itemsTab.itemOrderList, 1, -1 do
        if removedSet[build.itemsTab.itemOrderList[i]] then
          table.remove(build.itemsTab.itemOrderList, i)
        end
      end
    end
  end)
  restoreSkillSelectionState(savedSel)

  if not okSim or #simulatedSlots == 0 or not beforeSnaps or not afterSnaps then
    return {
      ok = false,
      error = #simulatedSlots == 0 and "No bundle items could be simulated" or ("Bundle simulation failed: " .. tostring(simErr)),
      skippedItems = skippedItems,
    }
  end

  local before = extractOutput(beforePrimaryRaw)
  local after = extractOutput(afterPrimaryRaw)
  local perSkill, headlinePct, headlineMetric, headlineFromZero = compareMultiSkillSnaps(beforeSnaps, afterSnaps)

  local warnings = {}
  local seenWarn = {}
  local function pushWarn(w)
    if not seenWarn[w] then
      seenWarn[w] = true
      table.insert(warnings, w)
    end
  end
  local fCap = num(after.fireResMax, 75)
  local cCap = num(after.coldResMax, 75)
  local lCap = num(after.lightningResMax, 75)
  local chCap = num(after.chaosResMax, 75)
  if after.fireRes < fCap and after.fireRes < before.fireRes then pushWarn(string.format("Fire Res -%d%% (%d%% → %d%%)", before.fireRes - after.fireRes, before.fireRes, after.fireRes)) end
  if after.coldRes < cCap and after.coldRes < before.coldRes then pushWarn(string.format("Cold Res -%d%% (%d%% → %d%%)", before.coldRes - after.coldRes, before.coldRes, after.coldRes)) end
  if after.lightningRes < lCap and after.lightningRes < before.lightningRes then pushWarn(string.format("Lightning Res -%d%% (%d%% → %d%%)", before.lightningRes - after.lightningRes, before.lightningRes, after.lightningRes)) end
  if (not after.chaosInoculation) and after.chaosRes < chCap and after.chaosRes < before.chaosRes then pushWarn(string.format("Chaos Res -%d%% (%d%% → %d%%)", before.chaosRes - after.chaosRes, before.chaosRes, after.chaosRes)) end
  for _, pItem in ipairs(parsedItems) do
    for _, w in ipairs(collectItemWarnings(pItem, before, after, charLvl)) do
      pushWarn(w)
    end
  end

  return {
    ok = true,
    slots = simulatedSlots,
    skippedItems = skippedItems,
    dpsDeltaPct = headlinePct,
    dpsMetricLabel = headlineMetric,
    fromZero = headlineFromZero,
    perSkill = perSkill,
    ehpDeltaPct = pctDelta(before.totalEhp, after.totalEhp),
    lifeDelta = after.life - before.life,
    esDelta = after.energyShield - before.energyShield,
    before = before,
    after = after,
    warnings = warnings,
  }
end

local function restoreCleanBuildXmlLight(opts)
  if not currentRawXml or currentRawXml == "" then return false end
  local okR = pcall(function()
    if GlobalCache and GlobalCache.cachedData then pcall(wipeGlobalCache) end
    __mainObject__.main:SetMode("BUILD", false, currentCharName or "Exile", currentRawXml, true)
    runCallback("OnFrame")
    runCallback("OnFrame")
    build = __mainObject__.main.modes["BUILD"]
  end)
  if not okR or not build or not build.calcsTab or not build.calcsTab.mainOutput then
    currentRawXml = nil
    return false
  end
  local goal = tostring((opts and opts.farmingGoal) or "balanced"):lower()
  pcall(applyScenario, (goal == "mapping" or goal == "mobs") and "mapping" or "bossing", opts or {})
  return true
end

local function findGemByName(nameStr, preferSupport)
  if not build or not build.data or not build.data.gems or not nameStr then return nil end
  local targetLower = tostring(nameStr):lower():gsub("^%s+", ""):gsub("%s+$", "")
  if targetLower == "" then return nil end
  local best = nil
  local bestScore = -1
  for id, gd in pairs(build.data.gems) do
    if gd and gd.grantedEffect then
      local isSupp = (gd.grantedEffect.support == true)
      local gn = tostring(gd.name or ""):lower()
      local exact = (gn == targetLower)
      local partial = (not exact) and (gn:find(targetLower, 1, true) ~= nil)
      if exact or partial then
        local isItemVariant = tostring(id or ""):lower():find("unique", 1, true) ~= nil
          or tostring(gd.gameId or ""):lower():find("item", 1, true) ~= nil
          or (gd.grantedEffect.fromItem == true)
        local score = 0
        if exact then score = score + 100 end
        if preferSupport == nil or isSupp == preferSupport then score = score + 40 end
        if not isItemVariant then score = score + 20 end
        -- Prefer lowest tier / base gem when partial-matching (so "Lightning Penetration" doesn't pick arbitrary high-tier variant first)
        score = score - (num(gd.Tier, 0) * 0.1)
        if score > bestScore then
          bestScore = score
          best = gd
        end
      end
    end
  end
  return best
end

local function findTreeNodeByName(targetName, opts)
  if not build or not build.spec or not build.spec.nodes or not targetName then return nil end
  local tl = tostring(targetName):lower():gsub("^%s+", ""):gsub("%s+$", "")
  if tl == "" then return nil end
  local anointOnly = opts and opts.anointOnly == true
  local myAsc = build.spec.curAscendClassName and tostring(build.spec.curAscendClassName):lower() or ""
  local partial = nil
  for _, node in pairs(build.spec.nodes) do
    if node and node.dn then
      local allowed = true
      if anointOnly then
        allowed = (node.type == "Notable") and (not node.ascendancyName or node.ascendancyName == "")
      elseif node.ascendancyName and node.ascendancyName ~= "" and myAsc ~= "" then
        allowed = (tostring(node.ascendancyName):lower() == myAsc)
      end
      if allowed then
        local nl = tostring(node.dn):lower()
        if nl == tl then return node end
        if not partial and nl:find(tl, 1, true) then partial = node end
      end
    end
  end
  return partial
end

local function simulateWhatIf(req)
  if not build or not build.calcsTab then return { ok = false, error = "No build loaded" } end
  local savedSel = saveSkillSelectionState()
  local explicitGroups = {}
  local hasExplicitTarget = false
  if type(req.selectedSkillGroups) == "table" and #req.selectedSkillGroups > 0 then
    explicitGroups = req.selectedSkillGroups
    hasExplicitTarget = true
  elseif req.skillGroupIndex then
    explicitGroups = { tonumber(req.skillGroupIndex) }
    hasExplicitTarget = true
  elseif req.skillGroupName and tostring(req.skillGroupName):gsub("^%s+", ""):gsub("%s+$", "") ~= "" then
    explicitGroups = { tostring(req.skillGroupName) }
    hasExplicitTarget = true
  end

  local targetGroups = {}
  if hasExplicitTarget then
    local sgListCheck = build.skillsTab and build.skillsTab.socketGroupList or {}
    local seenExplicit = {}
    for _, rawEntry in ipairs(explicitGroups) do
      local gIdx = tonumber(rawEntry)
      if not gIdx and type(rawEntry) == "string" then gIdx = findSocketGroupByName(rawEntry) end
      if gIdx and not seenExplicit[gIdx] and sgListCheck[gIdx] and sgListCheck[gIdx].enabled ~= false and sgListCheck[gIdx].gemList and sgListCheck[gIdx].gemList[1] then
        seenExplicit[gIdx] = true
        table.insert(targetGroups, gIdx)
        if #targetGroups >= 4 then break end
      end
    end
    if #targetGroups == 0 then
      restoreSkillSelectionState(savedSel)
      return { ok = false, error = "Requested skill group not found or disabled in this build" }
    end
  else
    targetGroups = resolveTargetSkillGroups(nil)
  end
  if #targetGroups == 0 then
    restoreSkillSelectionState(savedSel)
    return { ok = false, error = "No enabled skill group found to simulate" }
  end

  local notes = {}
  local parsedItems = {}
  local cfg = build.configTab and build.configTab.input
  local pinnedGroups, beforeSnaps, beforePrimaryRaw = nil, nil, nil
  local afterSnaps, afterPrimaryRaw = nil, nil
  local exportedXml = nil
  local exportErr = nil
  local liveLvlWhatIf = num(req and (req.liveCharLevel or req.liveCharacterLevel or req.characterLevelOverride), 0)
  if liveLvlWhatIf >= 1 and liveLvlWhatIf <= 100 then
    activeScenarioLiveLevel = liveLvlWhatIf
  end
  local charLvl = (liveLvlWhatIf >= 1 and liveLvlWhatIf <= 100) and liveLvlWhatIf or ((type(activeScenarioLiveLevel) == "number" and activeScenarioLiveLevel >= 1 and activeScenarioLiveLevel <= 100) and activeScenarioLiveLevel or num(build.characterLevel, 1))

  local okSim, simErr = pcall(function()
    pinnedGroups, beforeSnaps, beforePrimaryRaw = pinTargetSkillGroups(targetGroups)

    -- 1. Verified PoB2 Config overrides (mapped to real ConfigOptions.lua keys; unsupported keys reported honestly!)
    if cfg and type(req.configOverrides) == "table" then
      local keyAliases = {
        conditionEnemyElectrocute = "conditionEnemyElectrocuted",
        enemyPhysicalDamageReduction = "enemyPhysicalReduction",
        multiplierFrenzyCharges = "overrideFrenzyCharges",
        multiplierPowerCharges = "overridePowerCharges",
        multiplierEnduranceCharges = "overrideEnduranceCharges",
      }
      local boolKeys = {
        useFrenzyCharges = true,
        usePowerCharges = true,
        useEnduranceCharges = true,
        conditionEnemyShocked = true,
        conditionEnemyFrozen = true,
        conditionEnemyIgnited = true,
        conditionEnemyArmourBroken = true,
        conditionEnemyChilled = true,
        conditionEnemyBleeding = true,
        conditionEnemyPoisoned = true,
        conditionEnemyElectrocuted = true,
        conditionEnemyBlinded = true,
        conditionEnemyIntimidated = true,
        conditionEnemyPinned = true,
        conditionEnemyFireExposure = true,
        conditionEnemyColdExposure = true,
        conditionEnemyLightningExposure = true,
        conditionLeeching = true,
        conditionLowLife = true,
        conditionFullLife = true,
        conditionMoving = true,
        conditionUsingFlask = true,
      }
      local numBounds = {
        enemyDistance = { 0, 150 },
        enemyLevel = { 1, 85 },
        enemyFireResist = { -100, 90 },
        enemyColdResist = { -100, 90 },
        enemyLightningResist = { -100, 90 },
        enemyChaosResist = { -100, 90 },
        enemyPhysicalReduction = { 0, 90 },
        overrideFrenzyCharges = { 0, 15 },
        overridePowerCharges = { 0, 15 },
        overrideEnduranceCharges = { 0, 15 },
      }
      for rawK, v in pairs(req.configOverrides) do
        local k = keyAliases[rawK] or rawK
        if boolKeys[k] then
          local bVal = (v == true or tostring(v):lower() == "true" or v == 1)
          cfg[k] = bVal
          table.insert(notes, "Config " .. tostring(k) .. "=" .. tostring(bVal))
        elseif numBounds[k] then
          local nVal = tonumber(v)
          if nVal then
            nVal = math.max(numBounds[k][1], math.min(numBounds[k][2], math.floor(nVal + 0.5)))
            cfg[k] = nVal
            table.insert(notes, "Config " .. tostring(k) .. "=" .. tostring(nVal))
            -- Auto-toggle matching use*Charges flag so override*Charges actually activates in PoB2 (e.g. Lightning Spear Frenzy)!
            local chargeToggleMap = {
              overrideFrenzyCharges = "useFrenzyCharges",
              overridePowerCharges = "usePowerCharges",
              overrideEnduranceCharges = "useEnduranceCharges",
            }
            local toggleKey = chargeToggleMap[k]
            if toggleKey and req.configOverrides[toggleKey] == nil then
              cfg[toggleKey] = (nVal > 0)
              table.insert(notes, "Config " .. toggleKey .. "=" .. tostring(nVal > 0))
            end
          end
        elseif k == "enemyIsBoss" then
          local sVal = tostring(v or "")
          if sVal == "None" or sVal == "Boss" or sVal == "Pinnacle" or sVal == "Uber" then
            cfg[k] = sVal
            table.insert(notes, "Config enemyIsBoss=" .. sVal)
          else
            table.insert(notes, "Ignored unsupported enemyIsBoss=" .. sVal)
          end
        else
          table.insert(notes, "Ignored unsupported PoB2 config key: " .. tostring(rawK))
        end
      end
    end

    -- 2. Single support gem add/swap (backwards compatible)
    local sgList = build.skillsTab and build.skillsTab.socketGroupList
    local primaryTargetGrp = (sgList and sgList[targetGroups[1]]) or findMainSocketGroup()
    if req.addSupportName and tostring(req.addSupportName):gsub("^%s+", ""):gsub("%s+$", "") ~= "" and primaryTargetGrp and primaryTargetGrp.gemList then
      local matchedGem = findGemByName(req.addSupportName, true)
      if matchedGem then
        local targetSlot = #primaryTargetGrp.gemList + 1
        local replaced = false
        if req.removeSupportName and tostring(req.removeSupportName):gsub("^%s+", ""):gsub("%s+$", "") ~= "" then
          local remLower = tostring(req.removeSupportName):lower():gsub("^%s+", ""):gsub("%s+$", "")
          for idx = 2, #primaryTargetGrp.gemList do
            local gn = tostring((primaryTargetGrp.gemList[idx].gemData and primaryTargetGrp.gemList[idx].gemData.name) or primaryTargetGrp.gemList[idx].nameSpec or ""):lower()
            if gn == remLower or gn:find(remLower, 1, true) then
              targetSlot = idx
              replaced = true
              break
            end
          end
        end
        primaryTargetGrp.gemList[targetSlot] = {
          level = build.skillsTab:ProcessGemLevel(matchedGem) or matchedGem.naturalMaxLevel or 1,
          quality = 0,
          count = 1,
          enabled = true,
          enableGlobal1 = true,
          enableGlobal2 = true,
          gemId = matchedGem.id,
          nameSpec = matchedGem.name,
          skillId = matchedGem.grantedEffectId,
          gemData = matchedGem,
        }
        table.insert(notes, replaced and ("Swap Support -> " .. matchedGem.name) or ("+Support: " .. matchedGem.name))
      else
        table.insert(notes, "Support gem not found in PoB2: " .. tostring(req.addSupportName))
      end
    elseif req.removeSupportName and tostring(req.removeSupportName):gsub("^%s+", ""):gsub("%s+$", "") ~= "" and primaryTargetGrp and primaryTargetGrp.gemList then
      local remLower = tostring(req.removeSupportName):lower():gsub("^%s+", ""):gsub("%s+$", "")
      for idx = #primaryTargetGrp.gemList, 2, -1 do
        local gn = tostring((primaryTargetGrp.gemList[idx].gemData and primaryTargetGrp.gemList[idx].gemData.name) or primaryTargetGrp.gemList[idx].nameSpec or ""):lower()
        if gn == remLower or gn:find(remLower, 1, true) then
          table.remove(primaryTargetGrp.gemList, idx)
          table.insert(notes, "-Support: " .. tostring(req.removeSupportName))
          break
        end
      end
    end

    -- 3. General gemChanges array (add / remove / swap / toggle / setLevel on explicit or target skill group)
    if type(req.gemChanges) == "table" and sgList then
      for _, ch in ipairs(req.gemChanges) do
        if type(ch) == "table" then
          local gIdx = nil
          if ch.skillGroupIndex ~= nil then
            gIdx = tonumber(ch.skillGroupIndex)
          elseif ch.skillGroupName and tostring(ch.skillGroupName):gsub("^%s+", ""):gsub("%s+$", "") ~= "" then
            gIdx = findSocketGroupByName(ch.skillGroupName)
          else
            gIdx = targetGroups[1]
          end
          local grp = gIdx and sgList[gIdx] or nil
          if not grp or not grp.gemList then
            table.insert(notes, "Skill group not found for gemChange: " .. tostring(ch.skillGroupName or ch.skillGroupIndex or "?"))
          else
            local act = tostring(ch.action or "add"):lower()
            local cleanGemName = tostring(ch.gemName or ""):gsub("^%s+", ""):gsub("%s+$", "")
            local gl = cleanGemName:lower()
            if act == "toggle" then
              if gl ~= "" then
                local foundGem = false
                for _, g in ipairs(grp.gemList) do
                  local gn = tostring((g.gemData and g.gemData.name) or g.nameSpec or ""):lower()
                  if gn == gl or gn:find(gl, 1, true) then
                    g.enabled = (ch.enabled == nil) and (not (g.enabled ~= false)) or (ch.enabled == true)
                    table.insert(notes, "Gem " .. (g.nameSpec or gn) .. " enabled=" .. tostring(g.enabled))
                    foundGem = true
                    break
                  end
                end
                if not foundGem then table.insert(notes, "Gem not found to toggle: " .. cleanGemName) end
              else
                grp.enabled = (ch.enabled == nil) and (not (grp.enabled ~= false)) or (ch.enabled == true)
                table.insert(notes, "Group #" .. tostring(gIdx) .. " enabled=" .. tostring(grp.enabled))
              end
            elseif act == "setlevel" and gl ~= "" then
              local foundGem = false
              for _, g in ipairs(grp.gemList) do
                local gn = tostring((g.gemData and g.gemData.name) or g.nameSpec or ""):lower()
                if gn == gl or gn:find(gl, 1, true) then
                  if tonumber(ch.level) then g.level = math.max(1, math.min(40, math.floor(tonumber(ch.level)))) end
                  if tonumber(ch.quality) then g.quality = math.max(0, math.min(30, math.floor(tonumber(ch.quality)))) end
                  table.insert(notes, "Set " .. (g.nameSpec or gl) .. " Lv" .. tostring(g.level) .. "/" .. tostring(g.quality or 0) .. "q")
                  foundGem = true
                  break
                end
              end
              if not foundGem then table.insert(notes, "Gem not found for setLevel: " .. cleanGemName) end
            elseif act == "remove" and gl ~= "" then
              local foundGem = false
              for idx = #grp.gemList, 1, -1 do
                local gn = tostring((grp.gemList[idx].gemData and grp.gemList[idx].gemData.name) or grp.gemList[idx].nameSpec or ""):lower()
                if gn == gl or gn:find(gl, 1, true) then
                  table.remove(grp.gemList, idx)
                  table.insert(notes, "-Gem: " .. cleanGemName)
                  foundGem = true
                  break
                end
              end
              if not foundGem then table.insert(notes, "Gem not found to remove: " .. cleanGemName) end
            elseif (act == "add" or act == "swap") and gl ~= "" then
              local matchedGem = findGemByName(cleanGemName, nil)
              if matchedGem then
                local slotIdx = #grp.gemList + 1
                local didReplace = false
                if act == "swap" then
                  local rl = tostring(ch.replaceGemName or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
                  if rl ~= "" then
                    for idx = 1, #grp.gemList do
                      local gn = tostring((grp.gemList[idx].gemData and grp.gemList[idx].gemData.name) or grp.gemList[idx].nameSpec or ""):lower()
                      if gn == rl or gn:find(rl, 1, true) then
                        slotIdx = idx
                        didReplace = true
                        break
                      end
                    end
                  end
                  if not didReplace then
                    table.insert(notes, "Target gem '" .. tostring(ch.replaceGemName or "") .. "' not found; appended " .. matchedGem.name .. " instead")
                  end
                end
                local safeLvl = tonumber(ch.level)
                  and math.max(1, math.min(40, math.floor(tonumber(ch.level))))
                  or (build.skillsTab:ProcessGemLevel(matchedGem) or matchedGem.naturalMaxLevel or 1)
                local safeQual = tonumber(ch.quality) and math.max(0, math.min(30, math.floor(tonumber(ch.quality)))) or 0
                grp.gemList[slotIdx] = {
                  level = safeLvl,
                  quality = safeQual,
                  count = 1,
                  enabled = (ch.enabled ~= false),
                  enableGlobal1 = true,
                  enableGlobal2 = true,
                  gemId = matchedGem.id,
                  nameSpec = matchedGem.name,
                  skillId = matchedGem.grantedEffectId,
                  gemData = matchedGem,
                }
                table.insert(notes, (didReplace and "Swap -> " or "+Gem: ") .. matchedGem.name)
              else
                table.insert(notes, "Gem not found in PoB2: " .. cleanGemName)
              end
            end
          end
        end
      end
    end

    -- 4. Single item OR multi-item bundle equipment swaps
    local itemsToEquip = {}
    if type(req.items) == "table" and #req.items > 0 then
      for _, it in ipairs(req.items) do
        if type(it) == "table" and it.itemText and tostring(it.itemText) ~= "" then
          table.insert(itemsToEquip, { slot = it.slot or "", itemText = tostring(it.itemText) })
        end
      end
    elseif req.itemText and tostring(req.itemText) ~= "" then
      table.insert(itemsToEquip, { slot = req.slot or "", itemText = tostring(req.itemText) })
    end
    local usedSlots = {}
    local equippedItemCount = 0
    local failedItemCount = 0
    for _, entry in ipairs(itemsToEquip) do
      local okItem, itemObj = pcall(function() return new("Item"):Item(entry.itemText) end)
      if okItem and itemObj and itemObj.base and build.itemsTab and build.itemsTab.slots then
        local slot = normalizeSlotName((entry.slot and entry.slot ~= "") and entry.slot or (itemObj.GetPrimarySlot and itemObj:GetPrimarySlot()) or "Weapon 1")
        if slot == "Ring 1" and usedSlots["Ring 1"] and not usedSlots["Ring 2"] and build.itemsTab.slots["Ring 2"] then
          slot = "Ring 2"
        end
        local slotObj = build.itemsTab.slots[slot]
        if slotObj then
          usedSlots[slot] = true
          build.itemsTab:AddItem(itemObj, true)
          if itemObj.id then
            slotObj:SetSelItemId(itemObj.id)
            table.insert(parsedItems, itemObj)
            equippedItemCount = equippedItemCount + 1
            if slot == "Weapon 1" and isTwoHandedNoOffhand(itemObj) and build.itemsTab.slots["Weapon 2"] then
              build.itemsTab.slots["Weapon 2"]:SetSelItemId(0)
            end
            table.insert(notes, "Equip " .. slot .. ": " .. (itemObj.name or itemObj.baseName or "Item"))
          else
            failedItemCount = failedItemCount + 1
          end
        else
          failedItemCount = failedItemCount + 1
          table.insert(notes, "Slot not found in PoB2: " .. tostring(slot))
        end
      else
        failedItemCount = failedItemCount + 1
        table.insert(notes, "Could not parse item for " .. tostring(entry.slot or "slot"))
      end
    end
    req._appliedItemCount = equippedItemCount
    req._failedItemCount = failedItemCount
    req._requestedItemCount = #itemsToEquip

    -- 5. Legal passive tree allocations/removals (using PoB2 AllocNode/DeallocNode) + legal Amulet Anoint enchant!
    local touchedTree = false
    if type(req.addNodeNames) == "table" and #req.addNodeNames > 0 and build.spec then
      for _, targetName in ipairs(req.addNodeNames) do
        local node = findTreeNodeByName(targetName, { anointOnly = false })
        if node then
          if build.spec.AllocNode and node.path then
            pcall(function() build.spec:AllocNode(node) end)
            touchedTree = true
            table.insert(notes, "+Node: " .. node.dn .. (node.pathDist and (" (" .. tostring(node.pathDist) .. " pts)") or ""))
          elseif node.path and build.spec.allocNodes then
            for _, pNode in ipairs(node.path) do build.spec.allocNodes[pNode.id] = pNode end
            build.spec.allocNodes[node.id] = node
            touchedTree = true
            table.insert(notes, "+Node: " .. node.dn .. (node.pathDist and (" (" .. tostring(node.pathDist) .. " pts)") or ""))
          else
            table.insert(notes, "Node not reachable from current tree: " .. tostring(node.dn))
          end
        else
          table.insert(notes, "Node not found: " .. tostring(targetName))
        end
      end
    end
    if req.anointNotable and tostring(req.anointNotable):gsub("^%s+", ""):gsub("%s+$", "") ~= "" then
      local aNode = findTreeNodeByName(req.anointNotable, { anointOnly = true })
      if aNode and build.itemsTab and build.itemsTab.slots and build.itemsTab.slots["Amulet"] then
        local amSlot = build.itemsTab.slots["Amulet"]
        local curAm = (amSlot.selItemId and amSlot.selItemId ~= 0) and build.itemsTab.items and build.itemsTab.items[amSlot.selItemId] or nil
        local rawAm = (curAm and curAm.raw) and tostring(curAm.raw) or "Rarity: NORMAL\nAmber Amulet\n--------\n"
        -- Replace existing Allocates enchant or prepend new enchant line
        local cleanLines = {}
        for ln in rawAm:gmatch("[^\r\n]+") do
          if not ln:match("^Allocates ") and not ln:match("^%{crafted%}Allocates ") then
            table.insert(cleanLines, ln)
          end
        end
        table.insert(cleanLines, "{crafted}Allocates " .. aNode.dn)
        local okAm, newAm = pcall(function() return new("Item"):Item(table.concat(cleanLines, "\n")) end)
        if okAm and newAm and newAm.base then
          build.itemsTab:AddItem(newAm, true)
          if newAm.id then
            amSlot:SetSelItemId(newAm.id)
            table.insert(notes, "Amulet Anoint: Allocates " .. aNode.dn)
          end
        else
          table.insert(notes, "Could not apply amulet anoint for: " .. aNode.dn)
        end
      else
        table.insert(notes, "Valid anointable Notable not found: " .. tostring(req.anointNotable))
      end
    end
    if type(req.removeNodeNames) == "table" and #req.removeNodeNames > 0 and build.spec then
      for _, targetName in ipairs(req.removeNodeNames) do
        local node = findTreeNodeByName(targetName, { anointOnly = false })
        if node then
          if build.spec.DeallocNode then
            pcall(function() build.spec:DeallocNode(node) end)
          elseif build.spec.allocNodes then
            build.spec.allocNodes[node.id] = nil
          end
          touchedTree = true
          table.insert(notes, "-Node: " .. node.dn)
        else
          table.insert(notes, "Node not found: " .. tostring(targetName))
        end
      end
    end
    if touchedTree and build.spec.BuildAllDependsAndPaths then
      pcall(function() build.spec:BuildAllDependsAndPaths() end)
    end

    -- 6. Rebuild & measure ALL pinned target skill groups cleanly!
    afterSnaps, afterPrimaryRaw = measurePinnedGroups(pinnedGroups)

    -- 7. Optional full PoB2 share code XML export before cleanup:
    -- Refuse export if requested item swaps applied 0 items, and restore original build.configTab.input before SaveDB!
    if afterPrimaryRaw and req.exportXml and currentRawXml and build.SaveDB then
      if (req._requestedItemCount or 0) > 0 and (req._appliedItemCount or 0) == 0 then
        exportErr = "No valid PoE 2 item could be parsed and equipped into " .. tostring(req.slot or "the target slot")
      else
        if type(originalConfigInput) == "table" and build.configTab and build.configTab.input then
          local cfgTbl = build.configTab.input
          for k in pairs(cfgTbl) do
            if originalConfigInput[k] == nil then cfgTbl[k] = nil end
          end
          for k, v in pairs(originalConfigInput) do
            cfgTbl[k] = v
          end
          if type(originalSkillSelection) == "table" then
            restoreSkillSelectionState(originalSkillSelection, true)
            if build.calcsTab and build.calcsTab.input then
              build.calcsTab.input.skill_number = originalSkillSelection.calcsSkillNumber
            end
          end
          rebuildCalcs()
        end
        local okExp, expRes = pcall(function() return build:SaveDB("code") end)
        if okExp and type(expRes) == "string" and expRes:find("<PathOfBuilding") then
          exportedXml = expRes
        elseif not okExp then
          exportErr = tostring(expRes)
        end
      end
    end
  end)

  -- UNCONDITIONAL fast clean restore: reload XML without heavy multi-scenario rescan; FAIL & flag restart if restore ever fails!
  local restoredOk = restoreCleanBuildXmlLight(req)
  if not restoredOk then
    return {
      ok = false,
      needsRestart = true,
      error = "PoB2 state restore failed after what-if; restarting engine to keep build clean.",
    }
  end

  if not okSim or not beforeSnaps or not afterSnaps or not beforePrimaryRaw or not afterPrimaryRaw then
    return { ok = false, error = "PoB2 what-if calculation failed" .. (simErr and (": " .. tostring(simErr)) or "") }
  end

  local before = extractOutput(beforePrimaryRaw)
  local after = extractOutput(afterPrimaryRaw)
  local perSkill, headlinePct, headlineMetric, headlineFromZero = compareMultiSkillSnaps(beforeSnaps, afterSnaps)

  local warnings = {}
  local seenWarn = {}
  local function pushWarn(w)
    if not seenWarn[w] then
      seenWarn[w] = true
      table.insert(warnings, w)
    end
  end
  local fCap = num(after.fireResMax, 75)
  local cCap = num(after.coldResMax, 75)
  local lCap = num(after.lightningResMax, 75)
  local chCap = num(after.chaosResMax, 75)
  if after.fireRes < fCap and after.fireRes < before.fireRes then pushWarn(string.format("Fire Res -%d%% (%d%% → %d%%)", before.fireRes - after.fireRes, before.fireRes, after.fireRes)) end
  if after.coldRes < cCap and after.coldRes < before.coldRes then pushWarn(string.format("Cold Res -%d%% (%d%% → %d%%)", before.coldRes - after.coldRes, before.coldRes, after.coldRes)) end
  if after.lightningRes < lCap and after.lightningRes < before.lightningRes then pushWarn(string.format("Lightning Res -%d%% (%d%% → %d%%)", before.lightningRes - after.lightningRes, before.lightningRes, after.lightningRes)) end
  if (not after.chaosInoculation) and after.chaosRes < chCap and after.chaosRes < before.chaosRes then pushWarn(string.format("Chaos Res -%d%% (%d%% → %d%%)", before.chaosRes - after.chaosRes, before.chaosRes, after.chaosRes)) end
  for _, pItem in ipairs(parsedItems) do
    for _, w in ipairs(collectItemWarnings(pItem, before, after, charLvl)) do
      pushWarn(w)
    end
  end

  return {
    ok = true,
    notes = notes,
    dpsDeltaPct = headlinePct,
    dpsMetricLabel = headlineMetric,
    fromZero = headlineFromZero,
    perSkill = perSkill,
    ehpDeltaPct = pctDelta(before.totalEhp, after.totalEhp),
    lifeDelta = after.life - before.life,
    esDelta = after.energyShield - before.energyShield,
    manaDelta = (after.mana or 0) - (before.mana or 0),
    warnings = warnings,
    before = before,
    after = after,
    exportedXml = exportedXml,
    exportErr = exportErr,
    appliedItemCount = req._appliedItemCount or 0,
    failedItemCount = req._failedItemCount or 0,
  }
end

-- Read-only PoB2 database & live character inspector for Build Coach ("skills" | "gems" | "nodes" | "uniques" | "stats")
local function queryPobData(req)
  if not build or not build.calcsTab then return { ok = false, error = "No build loaded" } end
  local qType = tostring(req.queryType or "stats"):lower()
  local qStr = tostring(req.query or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
  local limit = math.max(1, math.min(25, tonumber(req.limit) or 15))

  if qType == "skills" then
    local sgList = build.skillsTab and build.skillsTab.socketGroupList or {}
    local savedSel = saveSkillSelectionState()
    local rows = {}
    pcall(function()
      for i, grp in ipairs(sgList) do
        if grp and grp.gemList and grp.gemList[1] then
          local activeName = ""
          local supports = {}
          local gemLevel = 0
          local searchBlob = tostring(grp.label or ""):lower()
          for _, g in ipairs(grp.gemList) do
            local isSupp = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support
            local gn = tostring((g.gemData and g.gemData.name) or g.nameSpec or "")
            searchBlob = searchBlob .. " " .. gn:lower()
            if isSupp then
              if g.enabled ~= false and gn ~= "" then table.insert(supports, gn) end
            elseif activeName == "" and gn ~= "" then
              activeName = gn
              gemLevel = num(g.level, 1)
            end
          end
          if qStr == "" or searchBlob:find(qStr, 1, true) then
            local dps, avgDmg, speed, manaCost = 0, 0, 0, 0
            local measuredSkill = activeName
            if grp.enabled ~= false and activeName ~= "" then
              activateBestSubSkillForGroup(i)
              local out = build.calcsTab and build.calcsTab.mainOutput or {}
              local sc = extractSkillScore(out)
              dps = math.floor(num(sc.rawDps, 0) + 0.5)
              avgDmg = math.floor(num(sc.rawAvg, 0) + 0.5)
              speed = math.floor(num(out.Speed, 0) * 100 + 0.5) / 100
              manaCost = math.floor(num(out.ManaCost, 0) + 0.5)
              local activeObj = build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.player and build.calcsTab.mainEnv.player.mainSkill
              if activeObj and activeObj.activeEffect and activeObj.activeEffect.grantedEffect and activeObj.activeEffect.grantedEffect.name then
                measuredSkill = tostring(activeObj.activeEffect.grantedEffect.name)
              end
            end
            table.insert(rows, {
              socketGroupIndex = i,
              enabled = (grp.enabled ~= false),
              activeSkill = activeName ~= "" and activeName or tostring(grp.label or ("Group #" .. i)),
              measuredSkill = measuredSkill,
              level = gemLevel,
              supports = supports,
              dps = dps,
              averageDamage = avgDmg,
              speed = speed,
              manaCost = manaCost,
            })
          end
        end
      end
    end)
    restoreSkillSelectionState(savedSel)
    table.sort(rows, function(a, b)
      if a.dps ~= b.dps then return a.dps > b.dps end
      return a.averageDamage > b.averageDamage
    end)
    while #rows > limit do table.remove(rows) end
    return { ok = true, queryType = "skills", query = req.query or "", skills = rows }
  elseif qType == "gems" then
    local results = {}
    local supportOnly = (req.supportOnly == true)
    local activeOnly = (req.activeOnly == true)
    for _, gd in pairs((build.data and build.data.gems) or {}) do
      if gd and gd.grantedEffect and gd.name then
        local isSupp = (gd.grantedEffect.support == true)
        if (not supportOnly or isSupp) and (not activeOnly or not isSupp) then
          local nameL = tostring(gd.name):lower()
          local tagList = {}
          local tagBlob = ""
          if type(gd.tags) == "table" then
            for tk, tv in pairs(gd.tags) do
              if tv then
                table.insert(tagList, tostring(tk))
                tagBlob = tagBlob .. " " .. tostring(tk):lower()
              end
            end
          end
          local descL = tostring(gd.grantedEffect.description or ""):lower()
          if qStr == "" or nameL:find(qStr, 1, true) or tagBlob:find(qStr, 1, true) or descL:find(qStr, 1, true) then
            table.insert(results, {
              name = gd.name,
              isSupport = isSupp,
              tier = num(gd.Tier, 0),
              lineage = isSupp and isLineageSupport(gd) or false,
              reqLevel = num(gd.reqLevel, 0),
              tags = tagList,
              description = tostring(gd.grantedEffect.description or ""):sub(1, 180),
            })
            if #results >= limit then break end
          end
        end
      end
    end
    return { ok = true, queryType = "gems", query = req.query or "", results = results }
  elseif qType == "nodes" then
    local results = {}
    local allocOnly = (req.allocatedOnly == true)
    local unallocOnly = (req.unallocatedOnly == true)
    local allocMap = (build.spec and build.spec.allocNodes) or {}
    for _, node in pairs((build.spec and build.spec.nodes) or {}) do
      if node and node.dn and (node.type == "Notable" or node.type == "Keystone" or node.ascendancyName or qStr ~= "") then
        local isAlloc = (allocMap[node.id] ~= nil)
        if (not allocOnly or isAlloc) and (not unallocOnly or not isAlloc) then
          local nameL = tostring(node.dn):lower()
          local stats = {}
          local statBlob = ""
          if type(node.sd) == "table" then
            for _, s in ipairs(node.sd) do
              table.insert(stats, tostring(s))
              statBlob = statBlob .. " " .. tostring(s):lower()
            end
          end
          if qStr == "" or nameL:find(qStr, 1, true) or statBlob:find(qStr, 1, true) then
            table.insert(results, {
              name = node.dn,
              type = node.ascendancyName and ("Ascendancy:" .. tostring(node.ascendancyName)) or tostring(node.type or "Normal"),
              allocated = isAlloc,
              pathDist = node.pathDist and tonumber(node.pathDist) or nil,
              stats = stats,
            })
          end
        end
      end
    end
    table.sort(results, function(a, b)
      local ra = (a.type == "Keystone" and 1) or (a.type == "Notable" and 2) or 3
      local rb = (b.type == "Keystone" and 1) or (b.type == "Notable" and 2) or 3
      if ra ~= rb then return ra < rb end
      local da = a.pathDist or 999
      local db = b.pathDist or 999
      if da ~= db then return da < db end
      return a.name < b.name
    end)
    while #results > limit do table.remove(results) end
    return { ok = true, queryType = "nodes", query = req.query or "", results = results }
  elseif qType == "uniques" then
    local results = {}
    local uRoot = (build.data and build.data.uniques) or (data and data.uniques)
    if type(uRoot) == "table" then
      for catName, list in pairs(uRoot) do
        if type(list) == "table" then
          for _, raw in ipairs(list) do
            if type(raw) == "string" then
              local rawL = raw:lower()
              if qStr == "" or rawL:find(qStr, 1, true) then
                local lines = {}
                for ln in raw:gmatch("[^\r\n]+") do
                  if #lines < 12 then table.insert(lines, ln) end
                end
                table.insert(results, {
                  category = tostring(catName),
                  name = lines[1] or "Unique",
                  base = lines[2] or "",
                  summary = table.concat(lines, " | "):sub(1, 320),
                })
                if #results >= limit then break end
              end
            end
          end
        end
        if #results >= limit then break end
      end
    end
    return { ok = true, queryType = "uniques", query = req.query or "", results = results }
  else
    local out = extractOutput(build.calcsTab and build.calcsTab.mainOutput or {})
    local equipped = {}
    if build.itemsTab and build.itemsTab.slots and build.itemsTab.items then
      for slotName, slotObj in pairs(build.itemsTab.slots) do
        if slotObj and slotObj.selItemId and slotObj.selItemId ~= 0 and build.itemsTab.items[slotObj.selItemId] then
          local it = build.itemsTab.items[slotObj.selItemId]
          equipped[slotName] = tostring(it.name or it.baseName or "Item")
        end
      end
    end
    return { ok = true, queryType = "stats", stats = out, equipped = equipped }
  end
end

local function stripMarkupBraces(s)
  return tostring(s or ""):gsub("[{}]", "")
end

local function exportPoe2BuildPayload(req)
  if not build or not build.spec then
    return { ok = false, error = "No build loaded in PoB2 engine" }
  end
  local okExp, expMod = pcall(require, "Modules/BuildExportPoE2")
  if not okExp or not expMod or type(expMod.BuildTable) ~= "function" then
    return { ok = false, error = "PoB2 BuildExportPoE2 module is unavailable in this PoB2 installation." }
  end

  local specIdx = (build.treeTab and build.treeTab.activeSpec) or 1
  local skillSetId = (build.skillsTab and build.skillsTab.activeSkillSetId) or 1
  local itemSetId = (build.itemsTab and build.itemsTab.activeItemSetId) or 1
  local buildTitle = tostring(req.buildName or currentCharName or "PoE2 Companion Build")
  local okTbl, baseObj = pcall(expMod.BuildTable, build, {
    name = buildTitle,
    author = "PoE2 Companion",
    description = "Generated by PoE2 Companion using Path of Building 2 calculations.",
    useGeneratedItemText = true,
  }, { specIndex = specIdx, skillSetId = skillSetId, itemSetId = itemSetId })

  if not okTbl or type(baseObj) ~= "table" then
    return { ok = false, error = "PoB2 BuildExportPoE2 failed: " .. tostring(baseObj) }
  end
  baseObj.passives = baseObj.passives or {}
  baseObj.skills = baseObj.skills or {}
  baseObj.inventory_slots = baseObj.inventory_slots or {}

  local treeVer = tostring((build.spec and build.spec.treeVersion) or "1_0"):gsub("_", ".")
  local addedPassives = {}
  local addedSupports = {}
  local addedItems = {}

  -- Lookup helpers for passive / ascendancy nodes (prefer exact nodeId first, fall back to display name)
  local nodeByLower = {}
  local treeNodes = (build.spec.tree and build.spec.tree.nodes) or {}
  for nodeId, node in pairs(treeNodes) do
    if type(node) == "table" and node.dn and node.stringId and type(nodeId) == "number" and nodeId < 65536 then
      local key = tostring(node.dn):lower()
      if not nodeByLower[key] then
        nodeByLower[key] = node
      end
    end
  end

  local function pushPassiveList(list, labelPrefix)
    if type(list) ~= "table" then return end
    for _, item in ipairs(list) do
      local nm = type(item) == "table" and tostring(item.name or "") or tostring(item or "")
      local note = type(item) == "table" and tostring(item.note or "") or ""
      local exactId = type(item) == "table" and tonumber(item.nodeId) or nil
      local node = (exactId and treeNodes[exactId]) or nodeByLower[nm:lower()]
      if node and node.stringId then
        table.insert(addedPassives, {
          id = node.stringId,
          weapon_set = 0,
          additional_text = stripMarkupBraces(note ~= "" and (labelPrefix .. ": " .. note) or labelPrefix),
        })
      end
    end
  end
  pushPassiveList(req.selectedPassives, "PoE2 Companion Recommended Passive")
  pushPassiveList(req.selectedAscendancy, "PoE2 Companion Recommended Ascendancy")

  -- Lookup support gem gameIds
  local gemByLower = {}
  if data and data.gems then
    for _, g in pairs(data.gems) do
      if type(g) == "table" and g.name and g.gameId then
        gemByLower[tostring(g.name):lower()] = g
      end
    end
  end
  -- Map ALL active skill names & socket group indices -> gameIds + occurrence indices so duplicate skill groups never collide!
  local mainSkillId = ""
  local skillIdByLower = {}
  local skillIdByGroupIndex = {}
  local skillOccurrenceByGroupIndex = {}
  local skillIdCounts = {}
  local skillIdByCompositeLabel = {}
  if build.skillsTab and build.skillsTab.socketGroupList then
    local mainIdx = tonumber(build.mainSocketGroup) or 1
    for grpIdx, grp in ipairs(build.skillsTab.socketGroupList) do
      if grp and grp.gemList then
        local firstActiveGid = ""
        local activeNames = {}
        for _, g in ipairs(grp.gemList) do
          if g.enabled ~= false and g.gemData and g.gemData.gameId and not (g.gemData.grantedEffect and g.gemData.grantedEffect.support) then
            local gid = tostring(g.gemData.gameId)
            local gname = tostring(g.nameSpec or g.gemData.name or ""):lower()
            if firstActiveGid == "" then
              firstActiveGid = gid
            end
            if gname ~= "" then
              table.insert(activeNames, gname)
              if not skillIdByLower[gname] then
                skillIdByLower[gname] = gid
              end
            end
            if grpIdx == mainIdx and mainSkillId == "" then
              mainSkillId = gid
            end
          end
        end
        if firstActiveGid ~= "" then
          skillIdCounts[firstActiveGid] = (skillIdCounts[firstActiveGid] or 0) + 1
          skillIdByGroupIndex[grpIdx] = firstActiveGid
          skillOccurrenceByGroupIndex[grpIdx] = skillIdCounts[firstActiveGid]
          if type(grp.label) == "string" and grp.label ~= "" then
            skillIdByCompositeLabel[grp.label:lower()] = firstActiveGid
          end
          if #activeNames >= 2 then
            skillIdByCompositeLabel[(activeNames[1] .. " -> " .. activeNames[2]):lower()] = firstActiveGid
            skillIdByCompositeLabel[(activeNames[1] .. " → " .. activeNames[2]):lower()] = firstActiveGid
          end
          if type(formatGroupSkillLabels) == "function" then
            local okLbl, fullLbl, shortLbl = pcall(formatGroupSkillLabels, grp, num(grp.mainActiveSkill, 1))
            if okLbl then
              if type(fullLbl) == "string" and fullLbl ~= "" then
                skillIdByCompositeLabel[fullLbl:lower()] = firstActiveGid
              end
              if type(shortLbl) == "string" and shortLbl ~= "" then
                skillIdByCompositeLabel[shortLbl:lower()] = firstActiveGid
              end
            end
          end
        end
      end
    end
  end

  if type(req.selectedSupports) == "table" then
    for _, item in ipairs(req.selectedSupports) do
      local nm = type(item) == "table" and tostring(item.name or "") or tostring(item or "")
      local note = type(item) == "table" and tostring(item.note or "") or ""
      local targetGroupIdx = type(item) == "table" and tonumber(item.targetSkillGroupIndex or item.socketGroupIndex) or nil
      local targetSkillName = type(item) == "table" and tostring(item.targetSkill or "") or ""
      local targetSkillId = ""
      local targetSkillOccurrence = nil
      local hasExplicitTarget = (targetGroupIdx ~= nil) or (targetSkillName ~= "")
      if targetGroupIdx ~= nil then
        targetSkillId = skillIdByGroupIndex[targetGroupIdx] or ""
        targetSkillOccurrence = skillOccurrenceByGroupIndex[targetGroupIdx]
      elseif targetSkillName ~= "" then
        local tl = targetSkillName:lower()
        targetSkillId = skillIdByLower[tl] or skillIdByCompositeLabel[tl] or ""
      else
        targetSkillId = mainSkillId
      end
      -- Never silently attach an explicitly targeted support to mainSkillId if its requested group/skill could not be resolved!
      local g = gemByLower[nm:lower()]
      if g and g.gameId and (not hasExplicitTarget or targetSkillId ~= "") then
        table.insert(addedSupports, {
          id = g.gameId,
          target_skill_id = targetSkillId ~= "" and targetSkillId or nil,
          target_skill_name = targetSkillName ~= "" and targetSkillName or nil,
          target_skill_group_index = targetGroupIdx or nil,
          target_skill_occurrence = targetSkillOccurrence or nil,
          additional_text = stripMarkupBraces(note ~= "" and ("PoE2 Companion: " .. note) or "PoE2 Companion Recommended Support"),
        })
      end
    end
  end

  -- Map selected gear upgrade items to PoE2 inventory_slots
  local slotMap = (data and data.buildFileInventorySlotMap) or {}
  if type(req.selectedItems) == "table" then
    for _, it in ipairs(req.selectedItems) do
      if type(it) == "table" then
        local normSlot = normalizeSlotName(it.slot or "Weapon 1")
        local mapping = slotMap[normSlot]
        if mapping and mapping.id then
          local title = stripMarkupBraces(it.title or it.name or "Recommended Upgrade")
          local note = stripMarkupBraces(it.note or "")
          local txt = "PoE2 Companion Upgrade Target: " .. title .. (note ~= "" and ("\n" .. note) or "")
          table.insert(addedItems, {
            inventory_id = mapping.id,
            slot_x = mapping.slot_x or 0,
            additional_text = txt,
          })
        end
      end
    end
  end

  return {
    ok = true,
    treeVersion = treeVer,
    fullBuildObj = baseObj,
    mainSkillId = mainSkillId,
    addedEntries = {
      passives = addedPassives,
      supports = addedSupports,
      items = addedItems,
    },
  }
end

emitJson({ ok = true, event = "ready", version = tostring(launch and launch.versionNumber or "unknown") })

-- Persistent JSON-RPC stdin loop
while true do
  local line = io.stdin:read("*l")
  if not line then break end
  if line ~= "" then
    local okDec, req = pcall(dkjson.decode, line)
    if not okDec or type(req) ~= "table" then
      emitJson({ ok = false, id = nil, error = "Invalid JSON command" })
    else
      local reqId = req.id
      local cmd = tostring(req.cmd or "")
      local okRun, resp = pcall(function()
        if cmd == "PING" then
          return { ok = true, pong = true, hasBuild = (currentRawXml ~= nil) }
        elseif cmd == "LOAD_XML" then
          return loadBuildXml(req.xml, req.characterName, req)
        elseif cmd == "LAB_REPORT" then
          if req.xml and req.xml ~= currentRawXml then
            local loaded = loadBuildXml(req.xml, req.characterName, req)
            if not loaded.ok then return loaded end
          end
          if not currentRawXml then return { ok = false, error = "No build XML loaded" } end
          local liveLvlLab = num(req and (req.liveCharLevel or req.liveCharacterLevel or req.characterLevelOverride), 0)
          if liveLvlLab >= 1 and liveLvlLab <= 100 then
            activeScenarioLiveLevel = liveLvlLab
          elseif req and (req.liveCharLevel == nil and req.liveCharacterLevel == nil and req.characterLevelOverride == nil) then
            activeScenarioLiveLevel = nil
          end
          local savedSel = saveSkillSelectionState()
          local sgList = build.skillsTab and build.skillsTab.socketGroupList or {}
          local reqGroup = tonumber(req.socketGroupIndex)
          if req.socketGroupIndex ~= nil and (not reqGroup or not sgList[reqGroup]) then
            restoreSkillSelectionState(savedSel)
            return { ok = false, error = "Requested socketGroupIndex not found in loaded PoB2 build" }
          end
          local hasExplicitLabGroups = type(req.selectedSkillGroups) == "table" and #req.selectedSkillGroups > 0
          local validExplicitGroups = {}
          if hasExplicitLabGroups then
            for _, rawG in ipairs(req.selectedSkillGroups) do
              local gIdx = tonumber(rawG)
              if gIdx and sgList[gIdx] then
                table.insert(validExplicitGroups, gIdx)
              else
                restoreSkillSelectionState(savedSel)
                return { ok = false, error = "Requested skill group not found in loaded PoB2 build" }
              end
            end
          end
          local targetGroups = hasExplicitLabGroups and validExplicitGroups or resolveTargetSkillGroups(nil)
          local primaryGroup = (reqGroup and sgList[reqGroup])
            and reqGroup
            or (targetGroups[1] or num(build.mainSocketGroup, 1))
          local labPayload = nil
          local okLab, labErr = pcall(function()
            local goal = tostring(req.farmingGoal or "balanced"):lower()
            applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
            activateBestSubSkillForGroup(primaryGroup)
            local mechanicProfile = buildMechanicProfile(build.calcsTab.mainOutput, req)
            local calcFunc, calcBase = build.calcsTab:GetMiscCalculator()
            local supports = runSupportGemScan(calcFunc, calcBase, mechanicProfile)
            local treeData = runPassiveAndAnointScan(calcFunc, calcBase, req.focusTick or 4, req.includeAnoints ~= false)
            local weights, jewelPriority = runStatWeights(calcFunc, calcBase, mechanicProfile)
            local outStats = extractOutput(calcBase)
            local activeGroupIdx = tonumber(build.mainSocketGroup) or primaryGroup

            -- Multi-skill rotation support scan (for 2nd-4th checked Main Damage Skills!)
            local additionalSkillSupports = {}
            if type(req.selectedSkillGroups) == "table" and build.skillsTab and build.skillsTab.socketGroupList then
              local seenGrp = { [activeGroupIdx] = true }
              for _, rawGIdx in ipairs(req.selectedSkillGroups) do
                local gIdx = tonumber(rawGIdx)
                if gIdx and not seenGrp[gIdx] and build.skillsTab.socketGroupList[gIdx] and #additionalSkillSupports < 3 then
                  seenGrp[gIdx] = true
                  activateBestSubSkillForGroup(gIdx)
                  local subProf = buildMechanicProfile(build.calcsTab.mainOutput, req)
                  local subCalc, subBase = build.calcsTab:GetMiscCalculator()
                  local subSupps = runSupportGemScan(subCalc, subBase, subProf)
                  if subSupps and subSupps.mainSkill ~= "" then
                    subSupps.socketGroupIndex = gIdx
                    subSupps.mechanicProfile = subProf
                    table.insert(additionalSkillSupports, subSupps)
                  end
                end
              end
            end

            -- Also compute fresh multi-skill unbuffed/mapping/bossing snapshot for the Character Snapshot card!
            applyScenario("unbuffed", req)
            local unbuffedSnap = buildScenarioStatsWithPerSkill(targetGroups)
            applyScenario("mapping", req)
            local mappingSnap = buildScenarioStatsWithPerSkill(targetGroups)
            applyScenario("bossing", req)
            local bossingSnap = buildScenarioStatsWithPerSkill(targetGroups)
            -- Leave active scenario matching the user's requested farming goal!
            applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)

            labPayload = {
              ok = true,
              scenario = (goal == "mapping" or goal == "mobs") and "mapping" or "bossing",
              socketGroupIndex = activeGroupIdx,
              selectedSkillGroups = targetGroups,
              stats = outStats,
              scenarios = {
                unbuffed = unbuffedSnap,
                mapping = mappingSnap,
                bossing = bossingSnap,
              },
              mechanicProfile = mechanicProfile,
              supportGems = supports,
              additionalSkillSupports = additionalSkillSupports,
              nextPassives = treeData.nextPassives,
              respecWins = treeData.respecWins,
              ascendancyOrder = treeData.ascendancyOrder,
              anointments = treeData.anointments,
              statWeights = weights,
              jewelPriority = jewelPriority,
              manualBuffs = detectManualBuffs(),
              passiveTreeOutline = extractPassiveTreeOutline(),
            }
          end)

          -- UNCONDITIONAL restoration of original mainSocketGroup + active sub-skills + calcs even if an error occurred mid-scan!
          restoreSkillSelectionState(savedSel)

          if not okLab or not labPayload then
            return { ok = false, error = "PoB2 Lab scan failed: " .. tostring(labErr) }
          end
          return labPayload
        elseif cmd == "SIMULATE_ITEM" then
          if req.xml and req.xml ~= currentRawXml then
            local loaded = loadBuildXml(req.xml, req.characterName, req)
            if not loaded.ok then return loaded end
          end
          if not currentRawXml then return { ok = false, error = "No build XML loaded" } end
          local goal = tostring(req.farmingGoal or "balanced"):lower()
          applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
          return simulateSingleItem(req.slot or "", req.itemText or "", req.selectedSkillGroups)
        elseif cmd == "SIMULATE_BUNDLE" then
          if req.xml and req.xml ~= currentRawXml then
            local loaded = loadBuildXml(req.xml, req.characterName, req)
            if not loaded.ok then return loaded end
          end
          if not currentRawXml then return { ok = false, error = "No build XML loaded" } end
          local goal = tostring(req.farmingGoal or "balanced"):lower()
          applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
          return simulateBundle(req.items or {}, req.selectedSkillGroups)
        elseif cmd == "SIMULATE_WHATIF" then
          if req.xml and req.xml ~= currentRawXml then
            local loaded = loadBuildXml(req.xml, req.characterName, req)
            if not loaded.ok then return loaded end
          end
          if not currentRawXml then return { ok = false, error = "No build XML loaded" } end
          local goal = tostring(req.farmingGoal or "balanced"):lower()
          applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
          return simulateWhatIf(req)
        elseif cmd == "QUERY_POB" then
          if req.xml and req.xml ~= currentRawXml then
            local loaded = loadBuildXml(req.xml, req.characterName, req)
            if not loaded.ok then return loaded end
          end
          if not currentRawXml then return { ok = false, error = "No build XML loaded" } end
          local goal = tostring(req.farmingGoal or "balanced"):lower()
          applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
          return queryPobData(req)
        elseif cmd == "EXPORT_POE2_BUILD" then
          if req.xml and req.xml ~= currentRawXml then
            local loaded = loadBuildXml(req.xml, req.characterName, req)
            if not loaded.ok then return loaded end
          end
          if not currentRawXml then return { ok = false, error = "No build XML loaded" } end
          return exportPoe2BuildPayload(req)
        elseif cmd == "QUIT" then
          return { ok = true, quitting = true }
        else
          return { ok = false, error = "Unknown cmd: " .. cmd }
        end
      end)
      if not okRun then
        emitJson({ ok = false, id = reqId, error = tostring(resp) })
      else
        resp.id = reqId
        emitJson(resp)
        if cmd == "QUIT" then break end
      end
    end
  end
end
