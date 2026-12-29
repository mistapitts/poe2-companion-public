-- PoE2 Companion Read-Only Headless Path of Building 2 Worker
-- Runs locally using the user's installed Path of Building Community (PoE2) LuaJIT runtime.
-- 100% read-only: never writes to PoB2's install folder, Settings.xml, or saved Builds/.

arg = {}
-- UTF-8 paths from the host. os.getenv returns them in the Windows code page, which this Lua cannot open.
local pobDir, headlessDir, workerProfile = ...
workerProfile = assert(workerProfile, "Headless worker profile is required"):gsub("\\", "/")

package.path = pobDir .. "\\lua\\?.lua;" .. pobDir .. "\\lua\\?\\init.lua;" .. pobDir .. "\\?.lua;" .. package.path
package.cpath = pobDir .. "\\?.dll;" .. package.cpath

dofile(headlessDir .. "\\_SimpleGraphic.def.lua")

-- Load in-memory PoB2 fixes safely without modifying the user's installed PoB2 folder.
do
  local _pathSep = headlessDir:find("\\") and "\\" or "/"
  local _coachFixesPath = headlessDir:gsub("[\\/]+$", "") .. _pathSep .. "coach_pob2_fixes.lua"
  local _okFixes, _loadedFixes = pcall(dofile, _coachFixesPath)
  if _okFixes and type(_loadedFixes) == "table" then
    COACH_FIXES = _loadedFixes
  else
    COACH_FIXES = { applied = {}, included = {}, skipped = {}, loadError = (not _okFixes) and tostring(_loadedFixes) or nil }
  end
end
local function copyCoachFixes()
  local function copyList(src)
    local out = {}
    if type(src) == "table" then
      for i = 1, #src do out[i] = tostring(src[i]) end
    end
    return out
  end
  return {
    applied = copyList(COACH_FIXES and COACH_FIXES.applied),
    included = copyList(COACH_FIXES and COACH_FIXES.included),
    skipped = copyList(COACH_FIXES and COACH_FIXES.skipped),
  }
end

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
_G.__coachSynergyState = { module = dofile(headlessDir .. "/coach_synergy.lua") }
_G.__coachSynergyState.pack = _G.__coachSynergyState.module.open(headlessDir)

local currentRawXml = nil
local currentCharName = "Exile"
-- True when a test has left something changed in the loaded build: then the next request loads the build again.
local buildChanged = false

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

local function trimmed(v)
  return (tostring(v or ""):gsub("^%s+", ""):gsub("%s+$", ""))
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
local function extractSkillScore(out, showsAverage)
  out = out or {}
  local calcs = build and build.calcsTab
  if showsAverage == nil then showsAverage = out._showAverage end
  if showsAverage == nil and calcs and out == calcs.mainOutput then
    local env = calcs.mainEnv
    local skill = env and env.player and env.player.mainSkill
    if skill and skill.skillData then showsAverage = not not skill.skillData.showAverage end
  end
  local function read(values, averageMode)
    local combined = num(values.CombinedDPS, 0)
    local combinedAvg = num(values.CombinedAvg, 0)
    local hit = math.max(num(values.AverageDamage, 0), averageMode and combinedAvg or 0)
    if hit <= 0 then hit = num(values.AverageHit, 0) end
    local hitDps = num(values.TotalDPS, 0)
    local dot = num(values.TotalDotDPS, 0)
    -- A pure DoT such as Incinerate has no hit to average.
    if num(values.AverageDamage, 0) <= 0 and num(values.AverageHit, 0) <= 0 and dot > 0 then
      return math.max(combined, dot), 0, false
    end
    -- On showAverage skills, PoB2 sets CombinedDPS = AverageDamage! Never treat that alias as DPS.
    -- Score real rate-based DPS (TotalDPS + TotalDotDPS >= 1 with Speed >= 0.001) so cast/attack speed
    -- scales accurately (e.g. Lightning Warp, Rolling Slam, Viper Strike); otherwise preserve CombinedAvg
    -- and label Avg Hit (e.g. Flameblast or zero-speed triggered skills).
    if averageMode then
      local rateDps = hitDps + dot
      if rateDps >= 1.0 and num(values.Speed, 0) >= 0.001 then
        return rateDps, (hit > 0 and hit or combinedAvg), false
      end
      return 0, (hit > 0 and hit or combinedAvg), true
    end
    -- CombinedDPS already includes DoT in DPS mode; never add the DoT again.
    local dps = combined > 0 and math.max(combined, dot) or hitDps + dot
    if dps >= 1.0 then
      return dps, hit, false
    end
    if hit > 0 or combinedAvg > 0 then
      return 0, hit > 0 and hit or combinedAvg, true
    end
    return dps, hit, false
  end
  local rawDps, rawAvg, averageMode = read(out, showsAverage)
  if rawDps <= 0 and not averageMode and type(out.Minion) == "table" then
    local minionDps, minionAvg, minionAverageMode = read(out.Minion)
    if minionDps > 0 or rawAvg <= 0 then rawDps, rawAvg, averageMode = minionDps, minionAvg, minionAverageMode end
  end
  return { rawDps = rawDps, rawAvg = rawAvg, averageMode = averageMode }
end

local function selectedSkillShowAverage()
  local env = build and build.calcsTab and build.calcsTab.mainEnv
  local skill = env and env.player and env.player.mainSkill
  return not not (skill and skill.skillData and skill.skillData.showAverage)
end

local function miscCalculatorForSelectedSkill()
  -- Store PoB2's raw skillData.showAverage flag (NOT the computed averageMode boolean)
  -- so rate-based showAverage skills stay consistent across dual-wield/item comparisons.
  local rawShowAverage = selectedSkillShowAverage()
  local calc, base = build.calcsTab:GetMiscCalculator()
  base._showAverage = rawShowAverage
  return function(...)
    local result = calc(...)
    if type(result) == "table" then result._showAverage = rawShowAverage end
    return result
  end, base
end

-- Consistent before/after single-skill delta on raw floats (falls back to AverageDamage cleanly for low-trigger Meta skills like Cast on Elemental Ailment -> Comet)
local function computeSkillDelta(beforeOut, afterOut, beforeAverage, afterAverage)
  local b = extractSkillScore(beforeOut, beforeAverage)
  local a = extractSkillScore(afterOut, afterAverage)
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

local function isSupportGem(gemData)
  return gemData ~= nil and gemData.grantedEffect ~= nil and gemData.grantedEffect.support == true
end

local function isTriggerGem(gem)
  local effect = gem and gem.gemData and gem.gemData.grantedEffect
  local tags = gem and gem.gemData and gem.gemData.tags or {}
  local name = tostring(effect and effect.name or "")
  -- A trigger tag on a trap or cry does not make it a container.
  return effect and not effect.support and ((effect.skillTypes or {})[SkillType.Meta]
    or tags.meta or name == "Spellslinger" or name:match("^Cast [oO]n "))
end

local function triggerOf(grp, includeDisabled)
  for _, gem in ipairs(grp.gemList or {}) do
    if (includeDisabled or gem.enabled ~= false) and isTriggerGem(gem) then return gem end
  end
end

local function namedGemMatches(gem, target)
  local data = gem and gem.gemData
  return gem and target ~= "" and (
    tostring((data and data.name) or gem.nameSpec or ""):lower() == target
    or tostring(data and data.baseTypeName or ""):lower() == target
    or tostring(data and data.grantedEffect and data.grantedEffect.name or ""):lower() == target)
end

local function hasActiveGem(grp)
  for _, gem in ipairs(grp.gemList or {}) do
    if gem.enabled ~= false and gem.gemData and not isSupportGem(gem.gemData) then return true end
  end
  -- Item-granted skills can have a calculated effect without a gem record.
  return grp.source and grp.displaySkillList and grp.displaySkillList[1] ~= nil
end

local function formatGroupSkillLabels(grp, activeIdx)
  if not grp or not grp.gemList or not grp.gemList[1] then
    return "Main Skill", "Main Skill"
  end
  local first = grp.gemList[1]
  for _, gem in ipairs(grp.gemList) do
    if gem.enabled ~= false and not isSupportGem(gem.gemData) then first = gem break end
  end
  local firstName = (first.gemData and first.gemData.name) or first.nameSpec or "Main Skill"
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
    return firstName .. " → " .. subName, shortName, subName
  end
  return firstName, firstName, firstName
end

local function extractDefenseDimensions(out)
  out = out or {}
  local chaosImmune = (out.ChaosMaximumHitTaken == math.huge) or (out.ChaosInoculation == true)
  local physMax = math.floor(num(out.PhysicalMaximumHitTaken, 0) + 0.5)
  local fireMax = math.floor(num(out.FireMaximumHitTaken, 0) + 0.5)
  local coldMax = math.floor(num(out.ColdMaximumHitTaken, 0) + 0.5)
  local lightMax = math.floor(num(out.LightningMaximumHitTaken, 0) + 0.5)
  local chaosMax = not chaosImmune and math.floor(num(out.ChaosMaximumHitTaken, 0) + 0.5) or nil
  local dmgCandidates = {
    { "Physical", physMax },
    { "Fire", fireMax },
    { "Cold", coldMax },
    { "Lightning", lightMax },
  }
  if not chaosImmune then table.insert(dmgCandidates, { "Chaos", chaosMax }) end
  local weakestType, weakestVal = "", 0
  for _, pair in ipairs(dmgCandidates) do
    if pair[2] > 0 and (weakestVal <= 0 or pair[2] < weakestVal or (pair[2] == weakestVal and pair[1] < weakestType)) then
      weakestType, weakestVal = pair[1], pair[2]
    end
  end
  return {
    totalEhp = math.floor(num(out.TotalEHP, 0) + 0.5),
    maxHit = {
      physical = physMax,
      fire = fireMax,
      cold = coldMax,
      lightning = lightMax,
      chaos = chaosMax,
      chaosImmune = chaosImmune,
      weakestDamageType = weakestType,
      weakestMaxHit = weakestVal,
    },
    avoidance = {
      meleeEvadeChance = round1(num(out.MeleeEvadeChance, num(out.EvadeChance, 0))),
      projectileEvadeChance = round1(num(out.ProjectileEvadeChance, 0)),
      spellEvadeChance = round1(num(out.SpellEvadeChance, 0)),
      spellProjectileEvadeChance = round1(num(out.SpellProjectileEvadeChance, 0)),
      deflectChance = round1(num(out.DeflectChance, 0)),
      effectiveBlockChance = round1(num(out.EffectiveBlockChance, num(out.BlockChance, 0))),
      effectiveSpellBlockChance = round1(num(out.EffectiveSpellBlockChance, 0)),
      effectiveProjectileBlockChance = round1(num(out.EffectiveProjectileBlockChance, 0)),
      attackDodgeChance = round1(num(out.AttackDodgeChance, 0)),
      spellDodgeChance = round1(num(out.SpellDodgeChance, 0)),
      totalHitsSurvived = round1(num(out.TotalNumberOfHits, 0)),
      damagingHitsSurvived = round1(num(out.NumberOfDamagingHits, 0)),
      ehpSurvivalTime = round1(num(out.EHPSurvivalTime, 0)),
      configuredNotHitChance = round1(num(out.ConfiguredNotHitChance, 0)),
    },
    recovery = {
      lifeRegen = round1(num(out.LifeRegenRecovery, num(out.LifeRegen, 0))),
      lifeLeech = round1(num(out.LifeLeechGainRate, 0)),
      lifeRecoup = round1(num(out.LifeRecoup, 0)),
      lifeRecoupAvg = round1(num(out.LifeRecoupRecoveryAvg, 0)),
      lifeRecoveryRateMod = round1(num(out.LifeRecoveryRateMod, 1)),
      lifeFlaskRecovery = round1(num(out.LifeFlaskRecovery, 0)),
      lifeOnKill = round1(num(out.LifeOnKill, 0)),
      lifeOnHit = round1(num(out.LifeOnHitRate, 0)),
      lifeOnBlock = round1(num(out.LifeOnBlock, 0)),
      esRegen = round1(num(out.EnergyShieldRegenRecovery, 0)),
      esLeech = round1(num(out.EnergyShieldLeechGainRate, 0)),
      esRecharge = round1(num(out.EnergyShieldRecharge, 0)),
      esRechargeDelay = round1(num(out.EnergyShieldRechargeDelay, 0)),
      esRecoupAvg = round1(num(out.EnergyShieldRecoupRecoveryAvg, 0)),
      esOnKill = round1(num(out.EnergyShieldOnKill, 0)),
      esOnBlock = round1(num(out.EnergyShieldOnBlock, 0)),
      manaRegen = round1(num(out.ManaRegenRecovery, num(out.ManaRegen, 0))),
      manaLeech = round1(num(out.ManaLeechGainRate, 0)),
      manaRecoup = round1(num(out.ManaRecoup, 0)),
      manaRecoupAvg = round1(num(out.ManaRecoupRecoveryAvg, 0)),
      wardRegen = round1(num(out.WardRegenRecovery, 0)),
      wardRechargeDelay = round1(num(out.WardRechargeDelay, 0)),
      sharedGuardAbsorb = round1(num(out.sharedGuardAbsorb, 0)),
      netRegen = round1(num(out.ComprehensiveTotalNetRegen, num(out.TotalNetRegen, 0))),
    },
    control = {
      stunThreshold = math.floor(num(out.StunThreshold, 0) + 0.5),
      stunAvoidChance = round1(num(out.StunAvoidChance, 0)),
      stunDuration = round1(num(out.StunDuration, 0)),
      selfStunChance = round1(num(out.SelfStunChance, 0)),
      blockDuration = round1(num(out.BlockDuration, 0)),
      ailmentThreshold = math.floor(num(out.AilmentThreshold, 0) + 0.5),
      movementSpeedMod = round1(num(out.EffectiveMovementSpeedMod, 1)),
      actionSpeedMod = round1(num(out.ActionSpeedMod, 1)),
      curseEffectOnSelf = round1(num(out.CurseEffectOnSelf, 1)),
      freezeAvoidChance = round1(num(out.FreezeAvoidChance, 0)),
      chillAvoidChance = round1(num(out.ChillAvoidChance, 0)),
      shockAvoidChance = round1(num(out.ShockAvoidChance, 0)),
      igniteAvoidChance = round1(num(out.IgniteAvoidChance, 0)),
      bleedAvoidChance = round1(num(out.BleedAvoidChance, 0)),
      poisonAvoidChance = round1(num(out.PoisonAvoidChance, 0)),
      debuffExpirationRate = round1(num(out.DebuffExpirationRate, 1)),
    },
  }
end

local function extractOutput(out, averageMode)
  out = out or {}
  local score = extractSkillScore(out, averageMode)
  local average = score.rawAvg
  local dps = score.rawDps
  if not score.averageMode and dps <= 0 and average <= 0 then dps = num(out.FullDPS, 0) end
  local showHit = score.averageMode or (dps <= 0 and average > 0)
  if showHit then dps = average end
  local speed = round1(num(out.Speed, 0))
  local manaCost = round1(num(out.ManaCost, 0))
  local manaCostPerSec = round1(num(out.ManaPerSecondCost, 0))
  local manaRegen = round1(num(out.ManaRegenRecovery, num(out.ManaRegen, 0)))
  local manaLeech = round1(num(out.ManaLeechGainRate, 0))
  local netManaRegen = round1(num(out.NetManaRegen, manaRegen) + manaLeech - manaCostPerSec)
  local life = math.floor(num(out.Life, 0) + 0.5)
  local es = math.floor(num(out.EnergyShield, 0) + 0.5)
  local chaosImmune = (out.ChaosMaximumHitTaken == math.huge) or (out.ChaosInoculation == true)
  -- PoB2 does not give the caps, only how much is missing up to them.
  local function resCap(element)
    local missing = tonumber(out["Missing" .. element .. "Resist"])
    return missing and math.floor(num(out[element .. "Resist"], 0) + missing + 0.5) or 75
  end
  return {
    combinedDps = round1(dps),
    totalDps = showHit and 0 or round1(num(out.TotalDPS, dps)),
    totalDotDps = round1(num(out.TotalDotDPS, 0)),
    fullDps = round1(num(out.FullDPS, 0)),
    averageDamage = round1(average),
    primaryMetricLabel = showHit and "Avg Hit" or "DPS",
    jewelLimitWarning = build and build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.itemWarnings
      and build.calcsTab.mainEnv.itemWarnings.jewelLimitWarning or nil,
    speed = speed,
    accuracy = round1(num(out.Accuracy, 0)),
    hitChance = round1(num(out.HitChance, 100)),
    critChance = round1(num(out.CritChance, 0)),
    critMulti = round1(num(out.CritMultiplier, 1) * 100), -- PoB2 has 2 for 200%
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
    fireResMax = resCap("Fire"),
    coldResMax = resCap("Cold"),
    lightningResMax = resCap("Lightning"),
    chaosResMax = resCap("Chaos"),
    physMaxHit = math.floor(num(out.PhysicalMaximumHitTaken, 0) + 0.5),
    fireMaxHit = math.floor(num(out.FireMaximumHitTaken, 0) + 0.5),
    coldMaxHit = math.floor(num(out.ColdMaximumHitTaken, 0) + 0.5),
    lightningMaxHit = math.floor(num(out.LightningMaximumHitTaken, 0) + 0.5),
    chaosMaxHit = not chaosImmune and math.floor(num(out.ChaosMaximumHitTaken, 0) + 0.5) or nil,
    chaosImmune = chaosImmune,
    str = math.floor(num(out.Str, 0) + 0.5),
    dex = math.floor(num(out.Dex, 0) + 0.5),
    int = math.floor(num(out.Int, 0) + 0.5),
    defense = extractDefenseDimensions(out),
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

-- PoB2 recalculates in its next frame, after dropping what it cached for the state before the change.
local function rebuildCalcs()
  local previous = build.calcsTab.mainOutput
  build.configTab:BuildModList()
  build.buildFlag = true
  runCallback("OnFrame")
  if build.calcsTab.mainOutput == previous then
    error("Path of Building 2 could not calculate this.", 0)
  end
end

-- The level the player has right now, as sent with the request being answered; else the level in the build.
-- Set for every request, so a simulation never uses the level of an earlier one.
local requestLiveLevel = nil
local function setRequestLiveLevel(req)
  local level = num(req.liveCharLevel or req.liveCharacterLevel or req.characterLevelOverride, 0)
  requestLiveLevel = (level >= 1 and level <= 100) and level or nil
end
local function requestCharacterLevel()
  return requestLiveLevel or num(build.characterLevel, 1)
end

-- Replaces the whole PoB2 configuration, so that nothing a scenario, probe or what-if set stays in it.
local function setConfigInput(values)
  local cfg = build.configTab.input
  for k in pairs(cfg) do
    if values[k] == nil then cfg[k] = nil end
  end
  for k, v in pairs(values) do
    cfg[k] = v
  end
end

-- PoB2's own list of what only holds during a fight: charges, buffs and stacks, and ailments and other states of the enemy.
-- Left alone: how a value is calculated (…Mode), and how the skill reaches the enemy.
local combatOptions = nil
local function clearCombatState(cfg)
  if not combatOptions then
    combatOptions = {}
    local keep = { highestDamageType = true, enemyDistance = true, conditionAtCloseRange = true, skillForkCount = true, skillChainCount = true, skillPierceCount = true }
    local okList, options = pcall(require, "Modules.ConfigOptions")
    local inCombat = false
    for _, option in ipairs(okList and type(options) == "table" and options or {}) do
      if option.section then
        inCombat = option.section == "When In Combat" or option.section == "For Effective DPS"
      elseif inCombat and option.var and not option.defaultState and not option.defaultIndex and not keep[option.var] and not option.var:find("Mode$") then
        table.insert(combatOptions, option.var)
      end
    end
  end
  for _, var in ipairs(combatOptions) do cfg[var] = nil end
  cfg.scavengedPlatingStacks = nil
end

local function applyScenario(scenario, opts)
  opts = opts or {}
  if not build or not build.configTab or not build.configTab.input then return end
  local cfg = build.configTab.input
  setConfigInput(originalConfigInput)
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
  elseif campAct == 7 then
    resPen = -60
  elseif campAct >= 1 and campAct <= 6 then
    resPen = -10 * (campAct - 1)
  end

  if scenario == "unbuffed" then
    clearCombatState(cfg)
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
    cfg.enemyLevel = inferEnemyLevel(wt, charLvl)
    -- A chosen area decides the level of its boss. Only Auto guesses from the character.
    if wt == "auto" then cfg.enemyLevel = math.min(85, math.floor(charLvl)) end
    cfg.resistancePenalty = resPen
    -- Bossing: NEVER assume "killed recently" or rare mapping-only procs!
    cfg.conditionKilledRecently = false
    cfg.conditionUsingFlask = false
  end
  rebuildCalcs()
end

-- PoB2 adds and removes the groups of skills that items grant, so a group can move to another number.
local function socketGroupIndexOf(group)
  for i, grp in ipairs(build.skillsTab.socketGroupList) do
    if grp == group then return i end
  end
  return nil
end

-- Save/restore helpers for active socket group & sub-skill selection (handles Meta Trigger groups like Cast on Elemental Ailment -> Comet!)
local function saveSkillSelectionState()
  local sgList = build.skillsTab.socketGroupList
  local state = {
    mainSocketGroup = build.mainSocketGroup or 1,
    mainGroup = sgList[build.mainSocketGroup or 1],
    activeSkills = {},
  }
  for _, grp in ipairs(sgList) do
    state.activeSkills[grp] = {
      mainActiveSkill = grp.mainActiveSkill,
      mainActiveSkillCalcs = grp.mainActiveSkillCalcs,
    }
  end
  return state
end

local function restoreSkillSelectionState(state, skipRebuild)
  for grp, saved in pairs(state.activeSkills) do
    grp.mainActiveSkill = saved.mainActiveSkill
    grp.mainActiveSkillCalcs = saved.mainActiveSkillCalcs
  end
  build.mainSocketGroup = socketGroupIndexOf(state.mainGroup) or state.mainSocketGroup
  if not skipRebuild then
    rebuildCalcs()
  end
end

-- Activates socket group gIdx and auto-resolves Meta Trigger groups to their damaging sub-skill (e.g. Cast on Elemental Ailment -> Comet).
local function activateBestSubSkillForGroup(gIdx, selected)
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
  if selected or (curScore.rawDps < 1.0 and curScore.rawAvg < 1.0 and #(grp.displaySkillList or {}) > 1) then
    -- Several effects can come from one gem. A sibling's damage must never win a named comparison.
    local bestDps = selected and -1 or curScore.rawDps
    local bestAvg = selected and -1 or curScore.rawAvg
    for i, skill in ipairs(grp.displaySkillList or {}) do
      if not selected or skill.activeEffect.srcInstance == selected then
        grp.mainActiveSkill, grp.mainActiveSkillCalcs = i, i
        rebuildCalcs()
        local sc = extractSkillScore(build.calcsTab and build.calcsTab.mainOutput)
        if sc.rawDps > bestDps + 0.01 or (bestDps < 1.0 and sc.rawDps < 1.0 and sc.rawAvg > bestAvg + 0.01) then
          bestDps, bestAvg, bestIdx = sc.rawDps, sc.rawAvg, i
        end
      end
    end
    if selected and bestDps < 0 then
      error("Path of Building 2 cannot calculate " .. tostring((selected.gemData and selected.gemData.name) or selected.nameSpec or "the selected skill"), 0)
    end
    grp.mainActiveSkill, grp.mainActiveSkillCalcs = bestIdx, bestIdx
    rebuildCalcs()
  end

  local fullLabel, shortLabel = formatGroupSkillLabels(grp, bestIdx)
  return grp, bestIdx, fullLabel, shortLabel
end

-- The UI returns both full trigger labels and abbreviated child labels.
local function requestedSkillName(label)
  local text = tostring(label):lower():gsub("^%s+", ""):gsub("%s+$", "")
  local groupIdx = tonumber(text:match("%s*%(group%s+(%d+)%)%s*$"))
  if groupIdx then
    text = text:gsub("%s*%(group%s+%d+%)%s*$", ""):gsub("%s+$", "")
  end
  local child, tag = text:match("^(.-)%s+%(([^()]+)%)$")
  if tag and (tag == "meta" or tag:match("^co%w+$") or tag:match("^cast on ")
    or tag:match("^cast when ") or tag:match("invocation$")) then return child, tag, groupIdx end
  local trigger, spell = text:match("^(.-)%s*→%s*(.+)$")
  if not trigger then trigger, spell = text:match("^(.-)%s*%->%s*(.+)$") end
  return spell or text, trigger, groupIdx
end

local function matchesTrigger(trigger, tag)
  if not trigger then return false end
  local name = trigger.gemData.name:lower()
  local short = abbreviateTriggerName(name):lower()
  return name == tag or short == tag or (tag == "coa" and short == "coea")
    or (tag == "com" and (short == "comd" or name:find("cast on melee", 1, true)))
end

-- Find a 1-based socketGroupList index by active skill name or group label. An exact name beats part of a name.
local function containsNamedSkill(haystack, name)
  if name == "" then return false end
  local startAt = 1
  while true do
    local first, last = haystack:find(name, startAt, true)
    if not first then return false end
    if not haystack:sub(first - 1, first - 1):match("[%w_]") and
        not haystack:sub(last + 1, last + 1):match("[%w_]") then return true end
    startAt = first + 1
  end
end

local function findSocketGroupByName(skillName, measuredGroups, activating, enabling, exactOnly)
  local target = tostring(skillName or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
  if target == "" then return nil end
  local measured = {}
  for _, gIdx in ipairs(measuredGroups or {}) do measured[tonumber(gIdx) or gIdx] = true end
  local bestIdx, bestRank = nil, 0
  local child, tag, requestedGroupIdx = requestedSkillName(target)
  local compareTarget = requestedGroupIdx and target:gsub("%s*%(group%s+%d+%)%s*$", ""):gsub("%s+$", "") or target
  for i, grp in ipairs(build.skillsTab.socketGroupList) do
    if (not requestedGroupIdx or i == requestedGroupIdx) and grp.gemList and grp.gemList[1] then
      local match = 0
      local function compare(name, isLabel)
        local nl = tostring(name or ""):lower()
        if nl == "" then return end
        if nl == compareTarget then
          match = math.max(match, 2)
        elseif not exactOnly and match == 0 and isLabel and containsNamedSkill(nl, compareTarget) then
          match = 1
        end
      end
      local function compareGem(g)
        local name = (g.gemData and g.gemData.name) or g.nameSpec
        compare(name)
        if namedGemMatches(g, compareTarget) then match = math.max(match, 2) end
        if child ~= compareTarget and namedGemMatches(g, child) then
          local trigger = triggerOf(grp, true)
          match = math.max(match, matchesTrigger(trigger, tag) and (trigger.enabled ~= false and 4 or 3) or 1)
        end
      end
      compare(grp.label, true)
      local fullLabel, shortLabel = formatGroupSkillLabels(grp, num(grp.mainActiveSkill, 1))
      compare(fullLabel)
      compare(shortLabel)
      -- Coach lists all enabled active gems, while Lab may name one granted effect.
      if tag then
        local names = {}
        for _, gem in ipairs(grp.gemList) do
          if gem.enabled ~= false and gem.gemData and not isSupportGem(gem.gemData) then
            table.insert(names, gem.gemData.name:lower())
          end
        end
        if fullLabel:lower() == compareTarget or (#names > 1 and names[1] == tag and table.concat(names, ", ", 2) == child) then
          match = 4
        end
      end
      for _, g in ipairs(grp.gemList) do
        if g.enabled ~= false and not isSupportGem(g.gemData) then
          compareGem(g)
        end
      end
      local enabledMatch = match
      for _, g in ipairs(grp.gemList) do
        if g.enabled == false and not isSupportGem(g.gemData) then
          compareGem(g)
        end
      end
      -- An explicitly selected copy being switched on owns the whole batch,
      -- including edits that precede its activation. Otherwise prefer a working copy.
      local active = enabledMatch == match and grp.enabled ~= false and hasActiveGem(grp)
      local targeted = measured[i] and (activating or enabling and enabling[i])
      if targeted and tag and match == 3 then match = 4 end
      local rank = match * 8 + (targeted and 4 or 0) + (active and 2 or 0) + (measured[i] and 1 or 0)
      local legacyLabel = tag and tag:match("^co[fsi]$") and tostring(grp.label):lower() == target
        and matchesTrigger(triggerOf(grp, true), "coea")
      if match > 0 and (not tag or match >= 3 or legacyLabel) and rank > bestRank then
        bestIdx, bestRank = i, rank
      end
    end
  end
  return bestIdx
end

-- "Skill group 3 (Spark)", or only the skill name when it is in one group.
local function describeSkillGroup(gIdx)
  local grp = build.skillsTab.socketGroupList[gIdx]
  if not grp or not grp.gemList or not grp.gemList[1] then return "Skill group " .. tostring(gIdx) end
  local name = formatGroupSkillLabels(grp, num(grp.mainActiveSkill, 1))
  for i, other in ipairs(build.skillsTab.socketGroupList) do
    if i ~= gIdx and other.gemList and other.gemList[1] and formatGroupSkillLabels(other, num(other.mainActiveSkill, 1)) == name then
      return string.format("Skill group %d (%s)", gIdx, name)
    end
  end
  return name
end

local MAX_TARGET_GROUPS = 4

-- Resolve which socket group indices to evaluate: the requested ones (indices or skill names), else the best damaging group.
-- The second list says which requested groups are not calculated, and why.
local function resolveTargetSkillGroups(selectedSkillGroups, allowDisabled)
  local list = {}
  local leftOut = {}
  local named = {}
  local seen = {}
  -- A gem edit can activate, remove or merge targets. Apply the limit
  -- to the resolved sources in simulateWhatIf, after those edits.
  local deferLimit = type(allowDisabled) == "table" and allowDisabled.editing
  local sgList = build.skillsTab.socketGroupList
  if #sgList == 0 then return list, leftOut end

  if type(selectedSkillGroups) == "table" and #selectedSkillGroups > 0 then
    for _, rawEntry in ipairs(selectedSkillGroups) do
      local gIdx = tonumber(rawEntry) or findSocketGroupByName(rawEntry, nil, nil, nil, true)
      local pending
      if not tonumber(rawEntry) and deferLimit then
        local name, tag = requestedSkillName(rawEntry)
        for _, incoming in ipairs(allowDisabled.incoming[name] or {}) do
          if not tag or matchesTrigger(triggerOf(sgList[incoming.index], true), tag)
            or matchesTrigger(allowDisabled.triggers[incoming.index], tag) then
            local current = gIdx and sgList[gIdx]
            local active = false
            for _, gem in ipairs(current and current.gemList or {}) do
              if current.enabled ~= false and gem.enabled ~= false and gem.gemData == incoming.gemData
                and (not tag or matchesTrigger(triggerOf(current, true), tag)) then active = true end
            end
            -- Reserve a baseline, not ownership. Several edits can propose
            -- this spell and only the final socket list tells us which worked.
            if not active then
              gIdx = incoming.index
              pending = { enabled = false, gemData = incoming.gemData, nameSpec = incoming.nameSpec,
                candidates = allowDisabled.incoming[name], tag = tag }
              allowDisabled[pending] = true
            end
            break
          end
        end
      end
      local grp = gIdx and sgList[gIdx]
      if not grp or not grp.gemList or not grp.gemList[1] then
        table.insert(leftOut, (tonumber(rawEntry) and "Skill group " or "") .. tostring(rawEntry) .. " is not in this build")
      else
        local selected
        if not tonumber(rawEntry) then
          for _, gem in ipairs(grp.gemList) do
            if gem.gemData and not isSupportGem(gem.gemData) and namedGemMatches(gem, (requestedSkillName(rawEntry))) then
              selected = gem
              if gem.enabled ~= false then break end
            end
          end
        end
        -- A pending selection has a zero baseline. Bind it to the actual
        -- enabled instance only after the batch has finished.
        selected = pending or selected
        if isTriggerGem(selected) and (selected.enabled ~= false or type(allowDisabled) == "table" and allowDisabled[selected]) then selected = nil end
        -- Resolve a container to the actual measured gem before applying the
        -- selection limit, so its named child cannot get a second vote.
        -- Dormant groups have no baseline. Keep the container distinct from
        -- its children until all changes have determined its actual source.
        if not selected and #selectedSkillGroups > 1 and grp.enabled ~= false and hasActiveGem(grp) then
          local saved = saveSkillSelectionState()
          local _, idx = activateBestSubSkillForGroup(gIdx)
          local active = (grp.displaySkillList or {})[idx]
          local source = active and active.activeEffect.srcInstance
          if source and not isTriggerGem(source) then selected = source end
          restoreSkillSelectionState(saved)
        end
        local key = selected or gIdx
        if selected and selected.enabled == false and not (type(allowDisabled) == "table" and allowDisabled[selected]) then
          table.insert(leftOut, tostring(rawEntry) .. " is switched off in this build")
        elseif grp.enabled == false and not (allowDisabled == true or type(allowDisabled) == "table" and allowDisabled[gIdx]) then
          table.insert(leftOut, describeSkillGroup(gIdx) .. " is switched off in this build")
        elseif not hasActiveGem(grp) and not (type(allowDisabled) == "table" and allowDisabled[gIdx]) then
          table.insert(leftOut, "Path of Building 2 cannot calculate " .. describeSkillGroup(gIdx) .. ". Check that an active gem is switched on and recognised")
        elseif seen[key] then
          -- Already measured this gem. Other children still have their own keys.
        elseif not deferLimit and #list >= MAX_TARGET_GROUPS then
          table.insert(leftOut, string.format("%s, because at most %d skills are calculated at once", describeSkillGroup(gIdx), MAX_TARGET_GROUPS))
        else
          seen[key] = true
          table.insert(list, gIdx)
          named[#list] = selected
        end
      end
    end
    -- When explicit target groups are provided, never silently fall back to an unrelated group!
    return list, leftOut, named
  end

  -- Fallback when no explicit selection provided: check current mainSocketGroup first; if 0 dmg, find best damaging enabled group
  local curIdx = num(build.mainSocketGroup, 1)
  local function eligible(i)
    local grp = sgList[i]
    local enabling = type(allowDisabled) == "table" and allowDisabled[i]
    return grp and grp.gemList and grp.gemList[1] and (hasActiveGem(grp) or enabling)
      and (i == curIdx or grp.enabled ~= false or enabling)
  end
  if not eligible(curIdx) then
    for i in ipairs(sgList) do
      if eligible(i) then curIdx = i break end
    end
  end
  if eligible(curIdx) then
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
        for i in ipairs(sgList) do
          if i ~= curIdx and eligible(i) then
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
    return { bestG }, leftOut
  end

  for i, group in ipairs(sgList) do
    if group.gemList and group.gemList[1] then
      return list, { "Path of Building 2 cannot calculate " .. describeSkillGroup(i) .. ". Check that an active gem is switched on and recognised" }
    end
  end
  return list, leftOut
end

-- What PoB2 itself warns about in the build as it is calculated right now. Free weapon set points are no problem.
local function readPobWarnings()
  local lines = {}
  for _, line in ipairs(build.controls.warnings.lines) do
    line = StripEscapes(line)
    if not line:find("passives available") then table.insert(lines, line) end
  end
  return lines
end

-- Adds what is calculated right now to a measurement: the full output of its first skill, the damage of every skill and
-- what PoB2 itself warns about.
local function addToMeasurement(m, p, lost)
  local rawOut = build.calcsTab.mainOutput
  if p then
    if lost then
      rawOut = setmetatable({ CombinedDPS = 0, CombinedAvg = 0, TotalDPS = 0, TotalDotDPS = 0, FullDPS = 0, AverageDamage = 0, AverageHit = 0, Minion = false, Speed = 0, ManaCost = 0, ManaPerSecondCost = 0 }, { __index = rawOut })
    end
    local score = extractSkillScore(rawOut)
    local rawShowAverage = (not lost) and selectedSkillShowAverage() or false
    local metricLabel = (score.averageMode or (score.rawDps < 1.0 and score.rawAvg >= 1.0)) and "Avg Hit" or "DPS"
    table.insert(m.snaps, {
      socketGroupIndex = p.gIdx,
      skillName = p.skillName,
      shortName = p.shortName,
      metricLabel = metricLabel,
      displayVal = metricLabel == "DPS" and round1(score.rawDps) or round1(score.rawAvg),
      rawDps = score.rawDps,
      rawAvg = score.rawAvg,
      averageMode = score.averageMode,
      showAverage = rawShowAverage,
      rawOut = rawOut,
      lost = lost,
      disableReason = not lost and build.calcsTab.mainEnv.player.mainSkill.disableReason or nil,
    })
  end
  m.rawOut = m.rawOut or rawOut
  m.weaponSet = m.weaponSet or build.calcsTab.mainEnv.weaponSet
  for _, line in ipairs(readPobWarnings()) do
    if not m.pobWarnings[line] then
      m.pobWarnings[line] = true
      table.insert(m.pobWarnings, line)
    end
  end
end

local function calculateInactiveGroup(grp, gIdx)
  -- PoB calculates the main group even when switched off. Select its weapon set
  -- with no active gems so it cannot supply damage, buffs or reservations.
  local gems = grp.gemList
  grp.gemList = {}
  build.mainSocketGroup = gIdx
  local ok, err = pcall(rebuildCalcs)
  grp.gemList = gems
  if not ok then error(err, 0) end
end

-- Pin the measured effect and its source gem before changing the build.
local function pinTargetSkillGroups(targetGroups, enabling, named)
  local pinned = {}
  local before = { snaps = {}, pobWarnings = {} }
  for position, gIdx in ipairs(targetGroups) do
    local grp = build.skillsTab.socketGroupList[gIdx]
    local off = enabling and (grp.enabled == false or not hasActiveGem(grp))
    local selected = named and named[position]
    local requestedGem = selected and (off or selected.enabled == false) and selected or nil
    local activeIdx, fullLabel, shortLabel
    if off then
      calculateInactiveGroup(grp, gIdx)
      activeIdx = num(grp.mainActiveSkill, 1)
      fullLabel, shortLabel = formatGroupSkillLabels(grp, activeIdx)
    else
      grp, activeIdx, fullLabel, shortLabel = activateBestSubSkillForGroup(gIdx, not requestedGem and selected or nil)
    end
    if grp then
      -- A named disabled spell may share an enabled group with another spell.
      -- Keep the other spell's reservations, but never use its damage as the baseline.
      local p = {
        gIdx = gIdx, group = grp, activeIdx = activeIdx, skillName = fullLabel, shortName = shortLabel,
        wasOff = off or requestedGem ~= nil, requestedGem = requestedGem, selected = selected,
        respectDisabled = enabling ~= nil or grp.enabled ~= false,
      }
      local skill = (grp.displaySkillList or {})[activeIdx]
      p.source = skill and skill.activeEffect.srcInstance
      p.measured = build.calcsTab.mainEnv.player.mainSkill.socketGroup == grp
      p.effectName = select(3, formatGroupSkillLabels(grp, activeIdx))
      if not off and not p.measured and not hasActiveGem(grp) then
        error("Path of Building 2 cannot calculate " .. fullLabel .. ". Check that the gem is switched on and recognised.", 0)
      end
      table.insert(pinned, p)
      addToMeasurement(before, p, p.wasOff)
    end
  end
  -- A build without skills still has defences to compare.
  if #pinned == 0 then addToMeasurement(before) end
  return pinned, before
end

-- The group a measured skill is in after a change. Every kind of weapon has its own basic attack, so with another weapon that
-- is another skill: the one of the same name, else the first one.
local function groupAfterChange(p)
  if socketGroupIndexOf(p.group) or p.group.source ~= "Default Attack" then return p.group end
  local first = nil
  for _, grp in ipairs(build.skillsTab.socketGroupList) do
    if grp.source == "Default Attack" and grp.slot == p.group.slot and grp.gemList[1] then
      if grp.gemList[1].nameSpec == p.group.gemList[1].nameSpec then return grp end
      first = first or grp
    end
  end
  return first or p.group
end

-- Why a change has taken a measured skill away, or nil. PoB2 then calculates another skill in its place.
local function whyLost(p, group)
  if not socketGroupIndexOf(group) then return "comes from an item that is taken off here" end
  if p.respectDisabled and group.enabled == false then return "is switched off here" end
  local source = p.selected or (not p.wasOff and p.source)
  if p.requestedGem and not p.requestedGem.gemData then return "is not available here" end
  if source and source.enabled == false then return "is switched off here" end
  if p.removed then return "is removed here" end
  if p.measured and build.calcsTab.mainEnv.player.mainSkill.socketGroup ~= group then return "is removed here" end
  return nil
end

-- Fast pinned measurement after a change: uses the EXACT pinned group and sub-skill without re-selecting sub-skills!
local function measurePinnedGroups(pinned)
  local after = { snaps = {}, pobWarnings = {} }
  for _, p in ipairs(pinned) do
    build.mainSocketGroup = socketGroupIndexOf(p.group) or build.mainSocketGroup
    p.group.mainActiveSkill = p.activeIdx
    p.group.mainActiveSkillCalcs = p.activeIdx
    if p.respectDisabled and p.group.enabled == false and socketGroupIndexOf(p.group) then
      calculateInactiveGroup(p.group, build.mainSocketGroup)
    else
      rebuildCalcs()
    end
    local group = groupAfterChange(p)
    if group ~= p.group then
      build.mainSocketGroup = socketGroupIndexOf(group)
      rebuildCalcs()
    end
    -- Enabling a trigger can insert a new display skill before its spell.
    -- Follow the original gem and effect through reordering, even with several spells.
    if group == p.group and group.enabled ~= false and socketGroupIndexOf(group)
      and not whyLost(p, group) then
      if p.requestedGem then
        activateBestSubSkillForGroup(build.mainSocketGroup, p.requestedGem)
      elseif p.wasOff or not p.source or not p.measured then
        activateBestSubSkillForGroup(build.mainSocketGroup)
      else
        local found = false
        for i, skill in ipairs(group.displaySkillList or {}) do
          local effect = skill.activeEffect
          if effect.srcInstance == p.source and effect.grantedEffect.name == p.effectName then
            found = true
            if i ~= group.mainActiveSkill then
              group.mainActiveSkill, group.mainActiveSkillCalcs = i, i
              rebuildCalcs()
            end
            break
          end
        end
        -- A weapon restriction or a damage prohibition can legitimately take
        -- this exact effect to zero. Only a removed effect needs a replacement.
        if not found and #(group.displaySkillList or {}) > 1 then
          activateBestSubSkillForGroup(build.mainSocketGroup)
        end
      end
    end
    addToMeasurement(after, p, whyLost(p, group))
    local snap = after.snaps[#after.snaps]
    if not snap.lost then
      local newName, shortName, effectName = formatGroupSkillLabels(group, num(group.mainActiveSkill, p.activeIdx))
      if newName ~= p.skillName and (p.wasOff or effectName == p.effectName) then
        snap.skillName, snap.shortName = newName, shortName
      elseif newName ~= p.skillName then
        snap.becomes, snap.newShortName, snap.changedWeapon = newName, shortName, group ~= p.group
      end
    end
  end
  if #pinned == 0 then
    rebuildCalcs()
    addToMeasurement(after)
  end
  return after
end

local function buildScenarioStatsWithPerSkill(targetGroups, named)
  local saved = saveSkillSelectionState()
  local okM, result, measured = pcall(pinTargetSkillGroups, targetGroups, nil, named)
  restoreSkillSelectionState(saved)
  if not okM then error(result, 0) end
  if #measured.snaps == 0 then
    local out = extractOutput(build.calcsTab.mainOutput)
    out.weaponSet = build.calcsTab.mainEnv.weaponSet
    return out
  end
  local perSkill = {}
  for _, s in ipairs(measured.snaps) do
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
  -- The DPS of the first selected skill. A character uses one skill at a time, so a sum would promise damage nobody deals.
  local out = extractOutput(measured.rawOut, measured.snaps[1].showAverage)
  out.weaponSet = measured.weaponSet
  out.combinedDps = measured.snaps[1].displayVal
  out.primaryMetricLabel = measured.snaps[1].metricLabel
  out.perSkill = perSkill
  return out
end

-- Compare beforeSnaps vs afterSnaps across all selected skill groups: per-skill deltas, and as the headline their average weighted by damage
local function compareMultiSkillSnaps(beforeSnaps, afterSnaps)
  local perSkill = {}
  local sumBeforeDps, sumAfterDps = 0, 0
  local hasDpsBefore, hasDpsAfter = false, false
  local sumBeforeAvg, sumAfterAvg = 0, 0
  local hasAvgBefore = false

  for i, bSnap in ipairs(beforeSnaps) do
    local aSnap = afterSnaps[i]
    if aSnap then
      local delta = computeSkillDelta(bSnap.rawOut, aSnap.rawOut, bSnap.showAverage, aSnap.showAverage)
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
        skillName = aSnap.becomes or aSnap.skillName,
        shortName = aSnap.newShortName or aSnap.shortName,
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
  elseif sumAfterAvg > 1e-6 and sumBeforeAvg <= 1e-6 then
    headlinePct = nil
    headlineFromZero = true
    headlineMetric = "Avg Hit"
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
  -- Older versions of this app wrote a new anointment into the share code as a crafted modifier. PoB2 only takes an enchantment for one.
  local readableXml = xmlText:gsub("{crafted}Allocates ", "{enchant}Allocates ")
  local okLoad, loadErr = pcall(function()
    __mainObject__.main:SetMode("BUILD", false, nextCharName, readableXml, true)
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
  -- BuildRaw omits Unmodifiable. Remember the lock on the original item object, not its slot:
  -- a replacement can be craftable even when the previous ring was locked.
  if xmlText:find("Unmodifiable", 1, true) then
    for attrs, body in xmlText:gmatch("<Item%s+([^>]+)>(.-)</Item>") do
      local item = build.itemsTab.items[tonumber(attrs:match([=[id%s*=%s*["'](%d+)["']]=]))]
      if item and ("\n" .. body .. "\n"):find("\n%s*Unmodifiable%s*\n") then item.companionLocked = true end
    end
  end
  -- Commit active state ONLY after PoB2 validates & computes the build cleanly!
  currentRawXml = xmlText
  currentCharName = nextCharName
  buildChanged = false
  -- Snapshot the player's ORIGINAL build.configTab.input & main skill selection BEFORE any scenario mutates them!
  originalConfigInput = {}
  if build.configTab and build.configTab.input then
    for k, v in pairs(build.configTab.input) do
      originalConfigInput[k] = v
    end
  end
  originalSkillSelection = saveSkillSelectionState()
  originalSkillSelection.calcsSkillNumber = build.calcsTab and build.calcsTab.input and build.calcsTab.input.skill_number or nil
  -- Only the import shows the stats of all three scenarios.
  if opts.cmd ~= "LOAD_XML" then return { ok = true } end

  local hasExplicitSkills = type(opts.selectedSkillGroups) == "table" and #opts.selectedSkillGroups > 0
  local targetGroups, unapplied, named = resolveTargetSkillGroups(opts.selectedSkillGroups)
  if hasExplicitSkills and #targetGroups == 0 and #unapplied > 0 then
    return { ok = false, error = table.concat(unapplied, "; ") .. "." }
  end
  local rawUnbuffed = buildScenarioStatsWithPerSkill(targetGroups, named)
  local charLvl = requestCharacterLevel()
  local actGuess, actResPen = inferCampaignActFromLevel(charLvl)

  applyScenario("unbuffed", opts)
  local unbuffedActAdjusted = buildScenarioStatsWithPerSkill(targetGroups, named)

  applyScenario("mapping", opts)
  local mappingStats = buildScenarioStatsWithPerSkill(targetGroups, named)

  applyScenario("bossing", opts)
  local bossingStats = buildScenarioStatsWithPerSkill(targetGroups, named)

  return {
    ok = true,
    characterLevel = charLvl,
    inferredAct = actGuess,
    appliedResPenalty = actResPen,
    selectedSkillGroups = targetGroups,
    unapplied = unapplied,
    rawUnbuffed = rawUnbuffed,
    unbuffed = unbuffedActAdjusted,
    mapping = mappingStats,
    bossing = bossingStats,
    manualBuffs = detectManualBuffs(),
    passiveTreeOutline = extractPassiveTreeOutline(),
    coachFixes = copyCoachFixes(),
  }
end

-- Makes sure the build a request is about is loaded, and unchanged.
local function openRequestedBuild(req)
  local xml = req.xml or currentRawXml
  if not xml then return { ok = false, error = "No build XML loaded" } end
  if xml == currentRawXml and not buildChanged then return { ok = true } end
  return loadBuildXml(xml, req.characterName or currentCharName, req)
end

-- The scenario for the player's farming goal. Balanced uses the boss: honest single-target numbers.
local function goalScenario(req)
  local goal = tostring(req.farmingGoal or "balanced"):lower()
  return (goal == "mapping" or goal == "mobs") and "mapping" or "bossing"
end

-- The output of a calculator with one more modifier on the character. The player's own custom modifiers stay as they are.
local function calcWithModifier(calcFunc, line)
  local modList = build.configTab.modList
  local count = #modList
  for _, mod in ipairs(modLib.parseMod(line) or {}) do modList:AddMod(modLib.setSource(mod, "Custom")) end
  local cOk, out = pcall(calcFunc, nil, false, nil, false)
  for i = #modList, count + 1, -1 do modList[i] = nil end
  return cOk and out or nil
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

    -- Check allocated Keystones
    if build and build.spec and build.spec.allocNodes then
      for _, node in pairs(build.spec.allocNodes) do
        if tostring(node and node.dn or ""):lower() == "resonance" then prof.hasResonance = true end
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
      for i, grp in ipairs(build.skillsTab.socketGroupList) do
        if grp and grp.enabled ~= false and type(grp.gemList) == "table" then
          for _, g in ipairs(grp.gemList) do
            if g and g.enabled ~= false then
              local gName = tostring((g.gemData and g.gemData.name) or g.nameSpec or "")
              local gl = gName:lower()
              -- It only changes the skill it supports.
              if gl:find("rakiata") and i == build.mainSocketGroup then prof.hasRakiataFlow = true end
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

    -- Measured, because PoB2 does not say which resistances it has left the enemy.
    local function isPenetrationWasted()
      local calcFunc, base = miscCalculatorForSelectedSkill()
      local dealsElementalHits = num(base.FireHitAverage, 0) + num(base.ColdHitAverage, 0) + num(base.LightningHitAverage, 0) > 0
      local out = dealsElementalHits and calcWithModifier(calcFunc, "Damage Penetrates 10% Elemental Resistances")
      return out and num(computeSkillDelta(base, out).pct, 0) <= 0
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
          and "Consider Combat Frenzy (30 Spirit + Electrocute/Freeze/Pin), Sniper's Mark, or Perpetual Charge / Charge Profusion supports to keep empowered uptime high."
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
          "Passive generator(s) active (" .. table.concat(prof.passiveGenerators, ", ") .. "). Weigh charge-retention supports (Perpetual Charge / Charge Profusion) against pure paper-DPS supports!"
        )
      end
    end

    local manaSustain = o.manaRegen + o.manaLeech
    if o.manaCostPerSec >= 10 and manaSustain < o.manaCostPerSec * 0.88 and (o.manaCostPerSec - manaSustain) >= 2.5 then
      addDiag(
        "MANA_UNSUSTAINABLE",
        "high",
        string.format("Mana Sustain Deficit (%.1f/s cost vs %.1f/s regen+leech)", o.manaCostPerSec, manaSustain),
        "You will run out of mana during sustained boss fights! Avoid +Gem Level or high-multiplier supports until you add Mana Regen, Mana Leech, or lower mana cost."
      )
    end

    if prof.rangedAccuracyProbe and prof.rangedAccuracyProbe.rangedHitChance < 90 then
      addDiag(
        "RANGED_ACCURACY_DROP",
        "high",
        string.format("Ranged Accuracy Drops to %.1f%% at Distance (vs %.1f%% close)", prof.rangedAccuracyProbe.rangedHitChance, prof.rangedAccuracyProbe.closeHitChance),
        "PoE 2 ranged attacks lose up to 90% Accuracy at long range! Prioritize Accuracy Rating on Gloves/Rings/Weapon or Dexterity."
      )
    end

    if prof.hasRakiataFlow and prof.hasCurseOrExposure then
      addDiag(
        "RAKIATA_CONFLICT",
        "high",
        "Rakiata's Flow Anti-Synergy With Curses / Exposure",
        "Rakiata's Flow INVERTS enemy elemental resistances! Lowering enemy resistance with Curses, Exposure, or Penetration actively REDUCES your DPS with Rakiata's Flow."
      )
    elseif prof.hasCurseOrExposure and build.configTab.input.enemyIsBoss ~= "None" and isPenetrationWasted() then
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
    if o.energyShield >= 300 and totalPool > 0 and (o.energyShield / totalPool) >= 0.35 and o.esLeech <= 0 and not prof.hasEsRecoverySkill then
      if o.esRecharge <= 0 and o.esRegen <= 0 then
        addDiag(
          "ES_RECHARGE_TRAP",
          "medium",
          "Your Energy Shield Does Not Recharge",
          "Something in your build stops Energy Shield Recharge, as the Keystones Eternal Youth and Zealot's Oath do. Add Ghost Dance, Grim Feast, ES Regeneration, or ES Leech, or give up what stops it."
        )
      elseif o.esRecharge > 0 and o.esRechargeDelay >= 3.5 then
        addDiag(
          "ES_RECHARGE_TRAP",
          "medium",
          string.format("Slow ES Recharge Delay (%.1fs) Without Active ES Recovery", o.esRechargeDelay),
          "A ~4s Energy Shield recharge delay is lethal in sustained fights! Add Ghost Dance, Grim Feast, Faster Start of ES Recharge, or ES Leech."
        )
      end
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
        "You have free unreserved Spirit — consider slotting a 30-Spirit buff like Combat Frenzy, Ghost Dance, Wind Dancer, or Herald of Thunder/Ice/Ash!"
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
  if n == "pure brutality" or (full:find("deal no elemental") and full:find("chaos")) then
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
  local amount, resource = full:match("require[s]? (%d+) (%a+) to use")
  if resource == "glory" or resource == "combo" then
    table.insert(warnings, "Requires " .. amount .. (resource == "glory" and " Glory" or " Combo") .. " to use this skill.")
    table.insert(tags, "conditional")
  end
  if num(newOut.LifeCost, 0) > 0 and num(newOut.LifeCost, 0) >= num(newOut.LifeUnreserved, newOut.Life) then
    table.insert(warnings, "You do not have enough Life to use this skill.")
    table.insert(tags, "life-cost")
  end
  if full:find("less critical hit chance") or full:find("less critical strike chance") then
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
  local baseMps = num(baseOut.ManaPerSecondCost, 0)
  local newMps = num(newOut.ManaPerSecondCost, 0)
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

local function gemInstanceName(g)
  return tostring((g.gemData and g.gemData.name) or g.nameSpec or "")
end

local function newGemInstance(gemData)
  return {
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
end

-- The character level a gem needs, or 0 when PoB2 does not know it. In its 0.27 data that is so for every support gem.
local function gemLevelRequirement(gem)
  local levelData = gem.gemData and gem.gemData.grantedEffect.levels[gem.level]
  return levelData and num(levelData.levelRequirement, 0) or 0
end

-- Whether a support gem works with a skill of the group. PoB2 has only calculated the skills of a group that was measured.
local function canSupportGroup(gemData, grp, exportedId)
  -- A meta gem exports the container. PoB2 checks supports against its triggered skills too.
  local meta = false
  if exportedId then
    for _, gem in ipairs(grp.gemList) do
      if gem.enabled ~= false and gem.gemData and gem.gemData.gameId == exportedId then
        meta = isTriggerGem(gem)
      end
    end
  end
  for _, activeSkill in ipairs(grp.displaySkillList or {}) do
    local source = activeSkill.activeEffect and activeSkill.activeEffect.srcInstance
    if (not exportedId or meta or source and source.gemData and source.gemData.gameId == exportedId)
      and calcLib.canGrantedEffectSupportActiveSkill(gemData.grantedEffect, activeSkill) then return true end
  end
  return false
end

-- A skill holds five supports at most. How many sockets its gem has so far is not in the PoB2 data.
local MAX_SUPPORTS = 5

local function lineageLimit(gemData)
  if isSupportGem(gemData) and isLineageSupport(gemData) then
    return math.max(1, build.calcsTab.mainEnv.modDB:Sum("BASE", nil, "MaxLineageCount"))
  end
end

local function lineageUses(gemData)
  local count = 0
  for _, group in ipairs(build.skillsTab.socketGroupList) do
    for _, gem in ipairs(group.gemList or {}) do
      if group.enabled ~= false and gem.enabled ~= false and gem.gemData
        and gem.gemData.name == gemData.name then count = count + 1 end
    end
  end
  return count
end

local function occupiedSockets(grp, activeOnly)
  if activeOnly and grp.enabled == false then return 0 end
  local trigger = triggerOf(grp, true)
  local count = 0
  for _, gem in ipairs(grp.gemList) do
    if (not activeOnly or gem.enabled ~= false) and gemInstanceName(gem) ~= "" and gem ~= trigger
      and (trigger or isSupportGem(gem.gemData) or not gem.gemData) then count = count + 1 end
  end
  return count
end

-- A skill takes only one support of a family, such as the tiers of a gem.
local function isSameFamily(a, b)
  if a.id == b.id then return true end
  for _, family in ipairs(a.gemFamily or {}) do
    if isValueInTable(b.gemFamily or {}, family) then return true end
  end
  return false
end

-- Ranks the support gems for the main skill group. Every number is for a change the player can make: a gem in a free socket,
-- or in the place of the worn support it replaces.
local function runSupportGemScan(calcFunc, calcBase, mechanicProfile)
  local grp, gIdx = findMainSocketGroup()
  if grp then pcall(function() build.skillsTab:ProcessSocketGroup(grp) end) end
  if not grp or not grp.displaySkillList or not grp.displaySkillList[1] then
    return { mainSkill = "", availableNow = {}, lineageSupports = {}, utilityOptions = {}, synergySupports = {}, currentSupports = {} }
  end

  local mainSkillName = formatGroupSkillLabels(grp, num(grp.mainActiveSkill, 1))
  local currentSupports = {}
  local isWorn = {}
  local worn = {} -- those PoB2 knows; the value of any other cannot be compared
  local spare
  for _, g in ipairs(grp.gemList) do
    local gName = gemInstanceName(g)
    if g.enabled == false and isSupportGem(g.gemData) then
      spare = spare or g
      isWorn[gName:lower()] = true
    end
    if g.enabled ~= false and gName ~= "" then
      isWorn[gName:lower()] = true
      if isSupportGem(g.gemData) then table.insert(worn, g) end
      if isSupportGem(g.gemData) or not g.gemData then table.insert(currentSupports, gName) end
    end
  end
  -- Calculates the skill with `gem` in the place of some worn supports, or only without those.
  local function calcSwap(gem, replaced)
    local gemList = grp.gemList
    local changed = {}
    for _, g in ipairs(gemList) do
      if not isValueInTable(replaced, g) then table.insert(changed, g) end
    end
    changed[#changed + 1] = gem
    grp.gemList = changed
    local cOk, out = pcall(calcFunc, nil, false, nil, true)
    grp.gemList = gemList
    return cOk and out or nil
  end

  local isFull = occupiedSockets(grp) >= MAX_SUPPORTS
  if occupiedSockets(grp, true) >= MAX_SUPPORTS then spare = nil end
  local weakest, weakestPct = spare, nil
  for _, g in ipairs(isFull and not spare and worn or {}) do
    local out = calcSwap(nil, { g })
    local pct = out and num(computeSkillDelta(calcBase, out).pct, 0)
    if pct and (not weakest or pct > weakestPct) then weakest, weakestPct = g, pct end
  end

  local function fillIn(entry, replaced, out)
    local sDelta = computeSkillDelta(calcBase, out)
    entry.dpsDeltaPct = num(sDelta.pct, 0)
    entry.metricLabel = sDelta.metricLabel
    entry.dpsAbs = sDelta.absDelta
    entry.manaCostDelta = round1(num(out.ManaCost, 0) - num(calcBase.ManaCost, 0))
    entry.warnings, entry.tags = analyzeSupportTraps(entry.name, entry.description, entry.statLines, calcBase, out, mechanicProfile)
    local names = {}
    for i, g in ipairs(replaced) do names[i] = gemInstanceName(g) end
    entry.replaces = names[1] and table.concat(names, " and ") or nil
  end

  local availableNow = {}
  local lineageSupports = {}
  local utilityOptions = {}
  local synergySupports = {}
  local anySwap = {} -- the gem of every entry that could replace any of the worn supports

  for _, gemData in pairs(build.data.gems) do
    local gName = gemData.name or ""
    local lineage = isLineageSupport(gemData)
    if isSupportGem(gemData) and gName ~= "" and not isWorn[gName:lower()] and not (lineage and lineageUses(gemData) >= lineageLimit(gemData))
      and canSupportGroup(gemData, grp) then
      local gem = newGemInstance(gemData)
      local replaced = {}
      for _, g in ipairs(worn) do
        if isSameFamily(gemData.grantedEffect, g.gemData.grantedEffect) then table.insert(replaced, g) end
      end
      local isAnySwap = isFull and #replaced == 0
      if isAnySwap then replaced = { weakest } end
      local out = (not isAnySwap or weakest) and calcSwap(gem, replaced)
      if out then
        local tip = extractSupportTooltipInfo(gemData)
        local requiredLevel = gemLevelRequirement(gem)
        local entry = {
          name = gName,
          socketGroupIndex = gIdx,
          skillName = mainSkillName,
          lineage = lineage,
          tier = num(gemData.Tier, 0),
          reqLevel = requiredLevel,
          levelRequirement = requiredLevel,
          description = tip.description,
          tagString = tip.tagString,
          color = tip.color,
          costMultiplier = tip.costMultiplier,
          statLines = tip.statLines,
        }
        fillIn(entry, replaced, out)
        if isAnySwap and not spare then anySwap[entry] = gem end
        if entry.lineage then
          table.insert(lineageSupports, entry)
        else
          table.insert(availableNow, entry)
          local isChargeSyn = false
          local isUtil = false
          for _, t in ipairs(entry.tags) do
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

  local function byDps(a, b)
    if a.dpsDeltaPct ~= b.dpsDeltaPct then return a.dpsDeltaPct > b.dpsDeltaPct end
    return a.name < b.name
  end
  table.sort(availableNow, byDps)
  table.sort(lineageSupports, byDps)
  table.sort(utilityOptions, byDps)
  table.sort(synergySupports, byDps)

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
    return out
  end

  local result = {
    mainSkill = mainSkillName,
    currentSupports = currentSupports,
    availableNow = takeBalancedByTier(availableNow, 20, 8),
    lineageSupports = takeTop(lineageSupports, 10),
    utilityOptions = takeBalancedByTier(utilityOptions, 10, 4),
    synergySupports = takeTop(synergySupports, 10),
  }
  -- The swap with the weakest support was only for the ranking. What is shown gets the worn support that is best to replace.
  for _, list in ipairs({ result.availableNow, result.lineageSupports, result.utilityOptions, result.synergySupports }) do
    for _, entry in ipairs(list) do
      local gem = anySwap[entry]
      anySwap[entry] = nil
      for _, g in ipairs(gem and worn or {}) do
        local out = g ~= weakest and calcSwap(gem, { g })
        if out and num(computeSkillDelta(calcBase, out).pct, 0) > entry.dpsDeltaPct then fillIn(entry, { g }, out) end
      end
    end
    table.sort(list, byDps)
  end
  return result
end

local function scoreMetric(dpsPct, ehpPct, focusTick)
  -- focusTick 1 = max damage, 4 = balanced, 7 = max defense
  local t = num(focusTick, 4)
  local defW = (t - 1) / 6.0 -- 0.0 at tick 1, 0.5 at tick 4, 1.0 at tick 7
  local offW = 1.0 - defW
  return dpsPct * offW + ehpPct * defW
end

-- The emotions that anoint a passive (native 1.0 tree recipe first; else the 0.5 table by name), or nil if it cannot be anointed.
local function anointRecipe(node)
  if node.type ~= "Notable" or node.ascendancyName then return nil end
  local treeNode = build.spec.tree.nodes[node.id]
  local recipe = node.recipe or (treeNode and treeNode.recipe)
  if not recipe or #recipe == 0 then recipe = getFallbackAnointRecipes()[tostring(node.dn):lower()] end
  return recipe and #recipe > 0 and recipe or nil
end

-- What is anointed on the worn amulet: the line and the passives of each anointment, how many it can hold, and why it cannot be anointed.
local function readWornAnoints()
  local slot = build.itemsTab.slots["Amulet"]
  local item = build.itemsTab.items[slot.selItemId]
  if not item then return { problem = "no amulet is worn", capacity = 0 } end
  local worn = { item = item, slot = slot, capacity = item.canHaveFourEnchants and 4 or item.canHaveThreeEnchants and 3 or item.canHaveTwoEnchants and 2 or 1 }
  if item.companionLocked or item.corrupted or item.mirrored or item.sanctified then worn.problem = item.name .. " can no longer be anointed" end
  for i, modLine in ipairs(item.enchantModLines) do
    local nodes = {}
    for _, mod in ipairs(modLine.modList or {}) do
      if mod.name == "GrantedPassive" then
        for _, node in ipairs(build.spec:ResolveGrantedPassiveNodes(mod.value)) do table.insert(nodes, node) end
      end
    end
    if #nodes > 0 then table.insert(worn, { index = i, nodes = nodes }) end
  end
  return worn
end

local function anointToReplace(worn, calcFunc, calcBase, focusTick)
  -- An amulet without room for one more anointment loses the one that is worth the least.
  local replaced, replacedScore = nil, nil
  for _, anoint in ipairs(#worn >= worn.capacity and worn or {}) do
    local removed = {}
    for _, node in ipairs(anoint.nodes) do removed[node.id] = true end
    local ok, out = pcall(calcFunc, { removeNodes = removed }, false, nil, false)
    local score = ok and out and scoreMetric(num(computeSkillDelta(calcBase, out).pct, 0), pctDelta(calcBase.TotalEHP, out.TotalEHP), focusTick) or -math.huge
    if not replaced or score > replacedScore then
      replaced, replacedScore = { name = anoint.nodes[1].dn, removed = removed, index = anoint.index, nodes = anoint.nodes }, score
    end
  end
  return replaced
end

local ASCENDANCY_POINTS = 8
local MAX_BRANCH_POINTS = 8

local function collectOfferedConfigSwitches()
  local out = {}
  local okOpt, options = pcall(require, "Modules.ConfigOptions")
  if not okOpt or type(options) ~= "table" then return out end
  local cfgInput = build and build.configTab and build.configTab.input or {}
  local mainEnv = build and build.calcsTab and build.calcsTab.mainEnv or nil
  local condUsed = (mainEnv and type(mainEnv.conditionsUsed) == "table" and mainEnv.conditionsUsed) or {}
  local enemyCondUsed = (mainEnv and type(mainEnv.enemyConditionsUsed) == "table" and mainEnv.enemyConditionsUsed) or {}
  local multUsed = (mainEnv and type(mainEnv.multipliersUsed) == "table" and mainEnv.multipliersUsed) or {}
  local modDB = mainEnv and mainEnv.modDB or nil
  local enemyDB = mainEnv and mainEnv.enemyDB or nil
  local function dbHasKey(db, tblName, key)
    if type(db) ~= "table" or not key then return false end
    local tbl = db[tblName]
    if type(tbl) == "table" and tbl[key] then return true end
    return false
  end
  local function usedFlag(val)
    if not val then return false end
    if type(val) == "table" then return next(val) ~= nil end
    return true
  end
  local seen = {}
  for _, opt in ipairs(options) do
    if type(opt) == "table" and opt.var and not seen[opt.var] and (opt.type == "check" or opt.type == "count" or opt.type == "countAllowZero" or opt.type == "integer") then
      local relevant = false
      if opt.ifCond then
        relevant = usedFlag(condUsed[opt.ifCond]) or dbHasKey(modDB, "conditions", opt.ifCond)
      end
      if not relevant and opt.ifEnemyCond then
        relevant = usedFlag(enemyCondUsed[opt.ifEnemyCond]) or dbHasKey(enemyDB, "conditions", opt.ifEnemyCond)
      end
      if not relevant and opt.ifMult then
        relevant = usedFlag(multUsed[opt.ifMult]) or dbHasKey(modDB, "multipliers", opt.ifMult)
      end
      if not relevant and opt.ifFlag then
        relevant = dbHasKey(modDB, "flags", opt.ifFlag) or dbHasKey(enemyDB, "flags", opt.ifFlag)
      end
      if not relevant and opt.ifCond and mainEnv and type(mainEnv.player) == "table" and type(mainEnv.player.mainSkill) == "table" then
        relevant = usedFlag(condUsed[opt.ifCond])
      end
      if relevant or cfgInput[opt.var] ~= nil then
        seen[opt.var] = true
        table.insert(out, {
          var = tostring(opt.var),
          label = tostring(opt.label or opt.var):gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", ""),
          type = tostring(opt.type),
          current = cfgInput[opt.var] ~= nil and cfgInput[opt.var] or false,
          offered = relevant,
        })
      end
    end
  end
  table.sort(out, function(a, b) return a.var < b.var end)
  return out
end

local function collectActiveSkillComparisons(alreadyMeasuredGroupIdx, alreadyMeasuredOut)
  local list = {}
  if not build or not build.skillsTab or not build.skillsTab.socketGroupList then return list end
  local started = os.clock()
  local saved = saveSkillSelectionState()
  pcall(function()
    for i, grp in ipairs(build.skillsTab.socketGroupList) do
      if #list >= 6 or (os.clock() - started) > 1.5 then break end
      if grp and grp.enabled ~= false and hasActiveGem(grp) then
        local out, skillName
        if i == alreadyMeasuredGroupIdx and type(alreadyMeasuredOut) == "table" then
          out = alreadyMeasuredOut
          skillName = describeSkillGroup(i)
        else
          local _, _, sn = activateBestSubSkillForGroup(i)
          out = build.calcsTab and build.calcsTab.mainOutput or {}
          skillName = sn
        end
        local sc = extractSkillScore(out)
        local minionInfo = nil
        if type(out.Minion) == "table" then
          local mOut = out.Minion
          minionInfo = {
            life = math.floor(num(mOut.Life, 0) + 0.5),
            fireRes = math.floor(num(mOut.FireResist, 0) + 0.5),
            coldRes = math.floor(num(mOut.ColdResist, 0) + 0.5),
            lightningRes = math.floor(num(mOut.LightningResist, 0) + 0.5),
            chaosRes = math.floor(num(mOut.ChaosResist, 0) + 0.5),
            reviveTime = round1(num(mOut.MinionReviveTime, num(out.MinionReviveTime, 0))),
            limit = math.floor(num(out.ActiveMinionLimit, num(mOut.ActiveMinionLimit, 0)) + 0.5),
            dps = round1(num(mOut.CombinedDPS, num(mOut.TotalDPS, 0))),
          }
        end
        table.insert(list, {
          socketGroupIndex = i,
          skillName = skillName ~= "" and skillName or describeSkillGroup(i),
          dps = round1(sc.rawDps),
          averageDamage = round1(sc.rawAvg),
          primaryMetricLabel = (sc.averageMode or (sc.rawDps < 1.0 and sc.rawAvg >= 1.0)) and "Avg Hit" or "DPS",
          minion = minionInfo,
        })
      end
    end
  end)
  restoreSkillSelectionState(saved)
  return list
end

local function detectUnreadPassiveLine(node)
  if not node then return nil end
  if not node.unknown and not node.extra then
    if node.mods then
      for _, m in ipairs(node.mods) do
        if type(m) == "table" and m.extra then
          return tostring(m.extra)
        end
      end
    end
    return nil
  end
  local left = {}
  for i = 1, #(node.sd or {}) do
    local m = node.mods and node.mods[i]
    if not m or not m.list then
      table.insert(left, tostring(node.sd[i]))
    elseif m.extra then
      table.insert(left, tostring(node.sd[i]) .. " [left over: " .. tostring(m.extra) .. "]")
    end
  end
  if #left > 0 then return table.concat(left, " | ") end
  return tostring(node.extra or (node.sd and node.sd[1]) or "unread modifier")
end

local QUIET_OTHER_STAT_KEYS = {
  "PhysicalMaximumHitTaken", "FireMaximumHitTaken", "ColdMaximumHitTaken", "LightningMaximumHitTaken", "ChaosMaximumHitTaken",
  "LifeRegenRecovery", "LifeLeechGainRate", "LifeRecoupRecoveryAvg", "LifeRecoup", "LifeRecoveryRateMod", "LifeFlaskRecovery",
  "LifeOnKill", "LifeOnHitRate", "LifeOnBlock", "EnergyShieldRegenRecovery", "EnergyShieldLeechGainRate", "EnergyShieldRecharge",
  "EnergyShieldRechargeDelay", "EnergyShieldRecoupRecoveryAvg", "EnergyShieldOnKill", "EnergyShieldOnBlock",
  "ManaRegenRecovery", "ManaLeechGainRate", "ManaRecoupRecoveryAvg", "ManaRecoup", "WardRegenRecovery", "WardRechargeDelay",
  "MeleeEvadeChance", "ProjectileEvadeChance", "SpellEvadeChance", "SpellProjectileEvadeChance", "DeflectChance",
  "EffectiveBlockChance", "EffectiveSpellBlockChance", "EffectiveProjectileBlockChance", "AttackDodgeChance", "SpellDodgeChance",
  "StunThreshold", "StunAvoidChance", "StunDuration", "AilmentThreshold", "EffectiveMovementSpeedMod", "ActionSpeedMod",
  "CurseEffectOnSelf", "FreezeAvoidChance", "ChillAvoidChance", "ShockAvoidChance", "IgniteAvoidChance", "BleedAvoidChance",
  "PoisonAvoidChance", "DebuffExpirationRate", "TotalNumberOfHits", "NumberOfDamagingHits",
  "AreaOfEffectMod", "Cooldown", "Duration", "ManaCost", "LifeCost", "Speed", "CritChance", "CritMultiplier",
  "ProjectileCount", "ActiveMinionLimit", "MinionReviveTime", "StunChance", "FreezeChance",
}

local function detectOtherStatChanges(baseOut, afterOut)
  local moved = {}
  local function checkTable(aTbl, bTbl, prefix)
    if type(aTbl) ~= "table" or type(bTbl) ~= "table" then return end
    for _, k in ipairs(QUIET_OTHER_STAT_KEYS) do
      local av, bv = num(aTbl[k], 0), num(bTbl[k], 0)
      if math.abs(av - bv) > 1e-6 and (av == 0 or math.abs((bv - av) / av) > 0.005) then
        table.insert(moved, prefix .. k)
        if #moved >= 6 then return end
      end
    end
  end
  checkTable(baseOut, afterOut, "")
  if #moved < 6 and (type(baseOut.Minion) == "table" or type(afterOut.Minion) == "table") then
    local bm = type(baseOut.Minion) == "table" and baseOut.Minion or {}
    local am = type(afterOut.Minion) == "table" and afterOut.Minion or {}
    for _, k in ipairs({ "Life", "FireResist", "ColdResist", "LightningResist", "ChaosResist", "MinionReviveTime", "ActiveMinionLimit", "CombinedDPS", "TotalDPS" }) do
      local av, bv = num(bm[k], 0), num(am[k], 0)
      if math.abs(av - bv) > 1e-6 and (av == 0 or math.abs((bv - av) / av) > 0.005) then
        table.insert(moved, "Minion " .. k)
        if #moved >= 6 then break end
      end
    end
  end
  return moved
end

local function isStackWording(sdLines)
  local blob = table.concat(sdLines or {}, " "):lower()
  if blob == "" then return false end
  for _, pat in ipairs({ "duration", "cooldown", "curse", "warcry", "warcries", "armour break", "broken armour", "impale", "block", "remnant", "infusion", "minion", "companion", "totem", "ballista", "charge", "rage", "banner", "glory" }) do
    if blob:find(pat, 1, true) then return true end
  end
  return false
end

local function matchesSwitchCandidate(sdLines, label, varName)
  local text = table.concat(sdLines or {}, " "):lower()
  local lbl = tostring(label or ""):lower()
  local vn = tostring(varName or ""):lower()
  for _, kw in ipairs({ "recently", "shapeshift", "companion", "presence", "low life", "full life", "low mana", "full mana", "full energy shield", "surrounded", "moving", "stationary", "channell", "sprinting", "parry", "readied", "stealth", "high alert", "totem", "flask", "leech", "blocked", "remnant", "infusion", "empowered", "blind", "immobilis", "cursed", "dazed", "pinned", "heavy stun", "undead", "demon", "frozen", "chilled", "ignited", "shocked", "bleeding", "poisoned", "armour broken", "rage", "crit" }) do
    if text:find(kw, 1, true) and (lbl:find(kw, 1, true) or vn:find(kw:gsub(" ", ""), 1, true)) then
      return true
    end
  end
  return false
end

local ZERO_REASON_PRIORITY = {
  no_effect_found = 0,
  state_off = 1,
  moves_other_stat_or_skill = 2,
  unread_pob2_text = 3,
  stack_or_location = 4,
}

-- Ranks passives, respecs, ascendancy notables and anointments for one skill. A passive counts with its whole path, a respec with
-- everything that depends on it, and an anointment takes the place of the worn one.
local function runPassiveAndAnointScan(calcFunc, calcBase, focusTick, includeAnoints, forSkill, offeredSwitches)
  local spec = build.spec
  -- Nothing connects to an anointed passive, but PoB2 would start paths there. It puts it back when it calculates the build again.
  spec:SetGrantedPassiveNodes()

  local function measure(override, ascNode, choice)
    local cOk, out = pcall(calcFunc, override, false, nil, false)
    -- CALCULATOR mode cannot add the socket group of a granted skill. Rebuild in MAIN mode
    -- with the real path and choice, then put the tree back before trying the next row.
    if ascNode then
      local grants = false
      for n in pairs(override.addNodes) do
        if (n.grantedSkills and next(n.grantedSkills)) or table.concat(n.sd or {}, " "):find("Grants Skill") then grants = true end
      end
      if grants then
        local saved = spec:CreateUndoState()
        cOk, out = pcall(function()
          spec:AllocNode(ascNode)
          if choice then spec:AllocNode(choice) end
          rebuildCalcs()
          return build.calcsTab.mainOutput
        end)
        spec:RestoreUndoState(saved)
        rebuildCalcs()
        spec:SetGrantedPassiveNodes()
      end
    end
    if not cOk or not out then return nil end
    local deltaObj = computeSkillDelta(calcBase, out)
    local dPct, ePct = num(deltaObj.pct, 0), pctDelta(calcBase.TotalEHP, out.TotalEHP)
    -- Factor meaningful 4-dimension defense gains (recovery, avoidance, control, weakest max hit)
    -- so defensive notables (e.g. +regen or +stun avoid with unchanged EHP) rank accurately at defense focus.
    local defBonus = 0
    local lifeRegenGain = num(out.LifeRegenRecovery, 0) - num(calcBase.LifeRegenRecovery, 0)
    local esRegenGain = num(out.EnergyShieldRegenRecovery, 0) - num(calcBase.EnergyShieldRegenRecovery, 0)
    local basePool = math.max(1, num(calcBase.Life, 0) + num(calcBase.EnergyShield, 0))
    if lifeRegenGain + esRegenGain > 1 then
      defBonus = defBonus + math.min(12, ((lifeRegenGain + esRegenGain) / basePool) * 150)
    end
    local avoidGain = (num(out.StunAvoidChance, 0) - num(calcBase.StunAvoidChance, 0))
      + (num(out.FreezeAvoidChance, 0) - num(calcBase.FreezeAvoidChance, 0))
      + (num(out.EffectiveBlockChance, 0) - num(calcBase.EffectiveBlockChance, 0)) * 0.6
      + (num(out.DeflectChance, 0) - num(calcBase.DeflectChance, 0)) * 0.5
    if avoidGain > 0.5 then
      defBonus = defBonus + math.min(10, avoidGain * 0.08)
    end
    local baseMinMaxHit = math.min(
      num(calcBase.PhysicalMaximumHitTaken, 1e9),
      num(calcBase.FireMaximumHitTaken, 1e9),
      num(calcBase.ColdMaximumHitTaken, 1e9),
      num(calcBase.LightningMaximumHitTaken, 1e9),
      (calcBase.ChaosInoculation == true or num(calcBase.ChaosInoculation, 0) ~= 0) and 1e9 or num(calcBase.ChaosMaximumHitTaken, 1e9)
    )
    local outMinMaxHit = math.min(
      num(out.PhysicalMaximumHitTaken, 1e9),
      num(out.FireMaximumHitTaken, 1e9),
      num(out.ColdMaximumHitTaken, 1e9),
      num(out.LightningMaximumHitTaken, 1e9),
      (out.ChaosInoculation == true or num(out.ChaosInoculation, 0) ~= 0) and 1e9 or num(out.ChaosMaximumHitTaken, 1e9)
    )
    if baseMinMaxHit > 0 and baseMinMaxHit < 1e8 and outMinMaxHit > baseMinMaxHit then
      defBonus = defBonus + math.min(10, ((outMinMaxHit - baseMinMaxHit) / baseMinMaxHit) * 40)
    end
    local effectiveEhp = ePct
    if focusTick and focusTick >= 5 and defBonus > 0 then
      effectiveEhp = ePct + defBonus
    elseif dPct == 0 and ePct == 0 and defBonus >= 2.0 then
      effectiveEhp = defBonus
    end
    local rawDpsDeltaPct
    if deltaObj.metricLabel == "DPS" and deltaObj.rawBefore > 0 then
      rawDpsDeltaPct = 100 * (deltaObj.rawAfter - deltaObj.rawBefore) / deltaObj.rawBefore
    end
    return {
      dps = dPct, rawDpsDeltaPct = rawDpsDeltaPct,
      ehp = ePct,
      metricLabel = deltaObj.metricLabel,
      defBonus = round1(defBonus),
      score = scoreMetric(dPct, effectiveEhp, focusTick),
      warnings = num(out.LifeCost, 0) > 0 and num(out.LifeCost, 0) >= num(out.LifeUnreserved, out.Life)
        and { "You do not have enough Life to use " .. forSkill .. "." } or nil,
      lifeDelta = math.floor(num(out.Life, 0) - num(calcBase.Life, 0) + 0.5),
      esDelta = math.floor(num(out.EnergyShield, 0) - num(calcBase.EnergyShield, 0) + 0.5),
    }
  end
  local function asSet(nodes)
    local set = {}
    for _, node in ipairs(nodes) do set[node] = true end
    return set
  end

  local nextPassives = {}
  local respecCandidates = {}
  local explainedQuietPassives = {}
  local bridgeNodes = {}
  local allocatedPassives = {}
  local pendingQuiet = {}
  local ascendancyOrder = {}
  local anointments = {}
  local anointElapsed = 0
  local anointBudgetHit = false
  local inactiveSwitches = {}
  for _, sw in ipairs(offeredSwitches or {}) do
    if sw.offered and sw.type == "check" and not sw.current then
      table.insert(inactiveSwitches, sw)
    end
  end

  -- With everything needed to get there, and a choose-one notable with its best option.
  local function rankAscendancyNotable(node, pointsLeft)
    local name, stats, ascendancy = node.dn, node.sd or {}, node.ascendancyName
    local points, requires = 0, {}
    for i = #node.path, 1, -1 do
      local step = node.path[i]
      if not step.isMultipleChoiceOption then points = points + 1 end
      if step ~= node and not isValueInTable(requires, step.dn) then table.insert(requires, step.dn) end
    end
    if points > pointsLeft then return end
    local best = nil
    local function try(option, optionNode)
      local added = asSet(node.path)
      if optionNode then added[optionNode] = true end
      local m = measure({ addNodes = added }, node, optionNode)
      if m and (not best or m.score > best.score) then
        best = m
        best.option = option
      end
    end
    if node.isMultipleChoiceVariant then
      for _, option in ipairs(spec.tree.nodes[node.id].options) do
        spec:SwitchVariantNode(node.id, option.effectId)
        try(option)
      end
      spec.hashOverrides[node.id] = nil
      spec:ReplaceNode(node, spec.tree.nodes[node.id])
    elseif node.isMultipleChoice then
      for _, option in ipairs(node.linked) do
        if option.isMultipleChoiceOption then try(option, option) end
      end
    else
      try()
    end
    if not best then return end
    table.insert(ascendancyOrder, {
      id = tostring(node.id),
      name = best.option and name .. ": " .. best.option.dn or name,
      ascendancy = ascendancy,
      pointsNeeded = points,
      requires = requires,
      chooseOne = best.option and true or nil,
      warnings = best.warnings,
      dpsDeltaPct = best.dps,
      ehpDeltaPct = best.ehp,
      score = round1(best.score),
      scorePerPoint = round1(best.score / points),
      stats = best.option and best.option.sd or stats,
    })
  end
  local function rankAscendancy()
    local _, ascUsed = spec:CountAllocNodes()
    for id, node in pairs(spec.nodes) do
      if node.ascendancyName and node.type == "Notable" and not node.isMultipleChoiceOption and not spec.allocNodes[id] and node.path then
        rankAscendancyNotable(node, ASCENDANCY_POINTS - ascUsed)
      end
    end
  end

  local weaponSet = build.calcsTab.mainEnv.weaponSet
  local worn = readWornAnoints()
  local wornNodes = {}
  for _, anoint in ipairs(worn) do
    for _, node in ipairs(anoint.nodes) do wornNodes[node.id] = true end
  end
  local replaced = includeAnoints and anointToReplace(worn, calcFunc, calcBase, focusTick)

  for id, node in pairs(spec.nodes) do
    -- Track all allocated notables/keystones INCLUDING ascendancy notables for Layer 2 patch-changed & stack summaries.
    if node.dn and node.dn ~= "" and spec.allocNodes[id] ~= nil and (node.type == "Notable" or node.type == "Keystone") then
      table.insert(allocatedPassives, {
        id = tostring(id),
        name = node.dn,
        type = node.type,
        ascendancy = node.ascendancyName or "",
        stats = node.sd or {},
      })
    end
    if node.dn and node.dn ~= "" and not node.ascendancyName then
      local isAlloc = spec.allocNodes[id] ~= nil

      -- 1. Reachable unallocated Notables & Keystones (real path-cost DPS/pt & EHP/pt!)
      if not isAlloc and (node.type == "Notable" or node.type == "Keystone") and node.path and node.pathDist >= 1 and node.pathDist <= 8 then
        local m = measure({ addNodes = asSet(node.path) })
        if m and (m.dps > 0.5 or m.ehp > 0.5 or (m.defBonus or 0) >= 2.0) then
          local pts = node.pathDist
          local always = type(node.sd) == "table" and #node.sd > 0
          for _, line in ipairs(node.sd or {}) do
            if type(line) ~= "string" or not line:match("^%d+%% increased [A-Za-z ]+$") then always = false; break end
            if line:lower():match(" while ") or line:lower():match(" if ") or line:lower():match(" with ") then always = false; break end
          end
          table.insert(nextPassives, {
            unconditional = always,
            id = tostring(id),
            name = node.dn,
            type = node.type,
            forSkill = forSkill, socketGroupIndex = build.mainSocketGroup,
            points = pts,
            dpsDeltaPct = m.dps, rawDpsDeltaPct = m.rawDpsDeltaPct,
            ehpDeltaPct = m.ehp,
            metricLabel = m.metricLabel or "DPS",
            warnings = m.warnings,
            dpsPerPoint = round1(m.dps / pts),
            ehpPerPoint = round1(m.ehp / pts),
            scorePerPoint = round1(m.score / pts),
            lifeDelta = m.lifeDelta,
            esDelta = m.esDelta,
            stats = node.sd or {},
          })
        end
      end

      -- 2. Allocated notables check (strictly separating structural bridges from single-point leaves,
      -- and classifying honest zero reasons instead of blindly labeling quiet passives weak!)
      if isAlloc and (node.type == "Notable" or node.type == "Keystone") and #node.depends <= MAX_BRANCH_POINTS then
        local pts = math.max(1, #node.depends)
        local isBridge = pts > 1
        local isOtherSet = false
        for _, dep in ipairs(node.depends) do
          if num(dep.allocMode, 0) ~= 0 and dep.allocMode ~= weaponSet then isOtherSet = true end
        end
        local isAnointNode = wornNodes[id] == true
        local m = nil
        local afterOut = nil
        if not isOtherSet then
          local cOk, out = pcall(calcFunc, { removeNodes = asSet(node.depends) }, false, nil, false)
          if cOk and out then
            afterOut = out
            local deltaObj = computeSkillDelta(calcBase, out)
            local dPct, ePct = num(deltaObj.pct, 0), pctDelta(calcBase.TotalEHP, out.TotalEHP)
            m = { dps = dPct, ehp = ePct, metricLabel = deltaObj.metricLabel, score = scoreMetric(dPct, ePct, focusTick) }
          end
        end
        local dpsLoss = m and round1(-m.dps) or 0
        local ehpLoss = m and round1(-m.ehp) or 0
        local isQuiet = isOtherSet or (m and math.abs(dpsLoss) <= 0.5 and math.abs(ehpLoss) <= 0.5)
        local baseRow = {
          id = tostring(id),
          name = node.dn,
          type = node.type,
          forSkill = forSkill,
          socketGroupIndex = build.mainSocketGroup,
          points = pts,
          isBridge = isBridge,
          disconnectsBranch = isBridge,
          dpsLossPct = dpsLoss,
          ehpLossPct = ehpLoss,
          metricLabel = (m and m.metricLabel) or "DPS",
          combinedValue = m and round1(-m.score) or 0,
          valuePerPoint = m and round1(-m.score / pts) or 0,
          stats = node.sd or {},
        }

        if isBridge then
          baseRow.zeroReason = "stack_or_location"
          baseRow.zeroReasonDetail = "Pathing bridge (" .. pts .. " pts): removing it disconnects other passives behind it."
          baseRow.needsPlayerConfirmation = false
          table.insert(bridgeNodes, baseRow)
          table.insert(explainedQuietPassives, baseRow)
        elseif isOtherSet then
          baseRow.zeroReason = "state_off"
          baseRow.zeroReasonDetail = "Allocated for another weapon set."
          baseRow.needsPlayerConfirmation = false
          table.insert(explainedQuietPassives, baseRow)
        elseif isQuiet then
          local unread = detectUnreadPassiveLine(node)
          if unread then
            baseRow.zeroReason = "unread_pob2_text"
            baseRow.unreadLine = unread
            baseRow.zeroReasonDetail = "PoB2 could not fully read: " .. unread
            baseRow.needsPlayerConfirmation = false
            table.insert(explainedQuietPassives, baseRow)
          else
            table.insert(pendingQuiet, {
              node = node,
              baseRow = baseRow,
              afterOut = afterOut,
              isAnointNode = isAnointNode,
              matched = false,
            })
          end
        elseif m and node.type == "Notable" then
          table.insert(respecCandidates, baseRow)
        end
      end

      -- 3. All Anointable Notables (with clean wall-clock cap on massive builds once plenty of valid anoints are found)
      local recipe = includeAnoints and not anointBudgetHit and not (worn.item and worn.item.companionLocked) and not isAlloc and not wornNodes[id] and anointRecipe(node)
      if recipe then
        local _ta = os.clock()
        local m = measure({ addNodes = { [node] = true }, removeNodes = replaced and replaced.removed or nil })
        anointElapsed = anointElapsed + (os.clock() - _ta)
        -- A swap that costs more than it gives is no advice.
        if m and m.score >= 0 and (m.dps > 0.8 or m.ehp > 0.8) then
          local emotions = {}
          for i, em in ipairs(recipe) do emotions[i] = tostring(em) end
          table.insert(anointments, {
            id = tostring(id),
            name = node.dn,
            forSkill = forSkill, socketGroupIndex = build.mainSocketGroup,
            replaces = replaced and replaced.name or "",
            emotions = emotions,
            warnings = m.warnings,
            dpsDeltaPct = m.dps,
            ehpDeltaPct = m.ehp,
            score = round1(m.score),
            lifeDelta = m.lifeDelta,
            esDelta = m.esDelta,
            stats = node.sd or {},
          })
        end
        if anointElapsed > 12.0 and #anointments >= 20 then
          anointBudgetHit = true
        end
      end
    end
  end

  -- Batched inactive-switch probing: rank switches by bucket size and flip each ONCE (max 4 switches / 2.5s budget)
  if #pendingQuiet > 0 and #inactiveSwitches > 0 then
    local cfgInput = build.configTab and build.configTab.input or {}
    local probeStart = os.clock()
    local candidates = {}
    for _, sw in ipairs(inactiveSwitches) do
      local bucket = {}
      for _, pq in ipairs(pendingQuiet) do
        if not pq.matched and matchesSwitchCandidate(pq.node.sd, sw.label, sw.var) then
          table.insert(bucket, pq)
        end
      end
      if #bucket > 0 then
        table.insert(candidates, { sw = sw, bucket = bucket })
      end
    end
    table.sort(candidates, function(a, b)
      if #a.bucket ~= #b.bucket then return #a.bucket > #b.bucket end
      return a.sw.var < b.sw.var
    end)
    local switchesFlipped = 0
    local dirty = false
    for _, cand in ipairs(candidates) do
      if switchesFlipped >= 4 or (os.clock() - probeStart) > 2.5 then break end
      local sw = cand.sw
      local bucket = {}
      for _, pq in ipairs(cand.bucket) do
        if not pq.matched then table.insert(bucket, pq) end
      end
      if #bucket > 0 then
        switchesFlipped = switchesFlipped + 1
        dirty = true
        local prevVal = cfgInput[sw.var]
        cfgInput[sw.var] = true
        local okBatch, pCalc, pBase = pcall(function()
          rebuildCalcs()
          return miscCalculatorForSelectedSkill()
        end)
        if okBatch and pCalc and pBase then
          for _, pq in ipairs(bucket) do
            local okN, pOut = pcall(pCalc, { removeNodes = asSet(pq.node.depends) }, false, nil, false)
            if okN and pOut then
              local probeD = num(computeSkillDelta(pBase, pOut).pct, 0)
              local probeE = pctDelta(pBase.TotalEHP, pOut.TotalEHP)
              if math.abs(probeD) > 0.5 or math.abs(probeE) > 0.5 then
                local r = pq.baseRow
                r.zeroReason = "state_off"
                r.stateSwitch = sw.var
                r.stateLabel = sw.label
                r.stateDpsLossPct = round1(-probeD)
                r.stateEhpLossPct = round1(-probeE)
                r.zeroReasonDetail = "Only active when \"" .. sw.label .. "\" is on (" .. string.format("%.1f%%", r.stateDpsLossPct) .. " DPS / " .. string.format("%.1f%%", r.stateEhpLossPct) .. " EHP)."
                r.needsPlayerConfirmation = false
                table.insert(explainedQuietPassives, r)
                pq.matched = true
              end
            end
          end
        end
        cfgInput[sw.var] = prevVal
      end
    end
    if dirty then pcall(rebuildCalcs) end
  end

  -- Cache up to 3 secondary enabled skill calculators ONCE outside the quiet-node loop
  -- so passives helping another active skill (0% on main, >0.5% on secondary) never show as no_effect_found!
  local secondaryCalcs = {}
  local hasUnmatchedQuiet = false
  for _, pq in ipairs(pendingQuiet) do
    if not pq.matched then hasUnmatchedQuiet = true; break end
  end
  if hasUnmatchedQuiet and build and build.skillsTab and build.skillsTab.socketGroupList then
    local savedSec = saveSkillSelectionState()
    local secStart = os.clock()
    local primaryGroupIdx = tonumber(build.mainSocketGroup) or 1
    pcall(function()
      for gIdx, grp in ipairs(build.skillsTab.socketGroupList) do
        if #secondaryCalcs >= 3 or (os.clock() - secStart) > 1.5 then break end
        if gIdx ~= primaryGroupIdx and grp and grp.enabled ~= false and hasActiveGem(grp) then
          local _, _, sName = activateBestSubSkillForGroup(gIdx)
          local okSC, sCalc, sBase = pcall(miscCalculatorForSelectedSkill)
          if okSC and sCalc and sBase then
            local sScore = extractSkillScore(sBase)
            local mLife = type(sBase.Minion) == "table" and num(sBase.Minion.Life, 0) or 0
            if sScore.rawDps >= 1.0 or sScore.rawAvg >= 1.0 or mLife > 0 then
              table.insert(secondaryCalcs, {
                gIdx = gIdx,
                grp = grp,
                mainActiveSkill = grp.mainActiveSkill,
                mainActiveSkillCalcs = grp.mainActiveSkillCalcs,
                name = sName ~= "" and sName or describeSkillGroup(gIdx),
                calc = sCalc,
                base = sBase,
                minionLife = mLife,
              })
            end
          end
        end
      end
    end)
    restoreSkillSelectionState(savedSec)
  end

  for _, pq in ipairs(pendingQuiet) do
    if not pq.matched then
      local r = pq.baseRow
      local movedOther = pq.afterOut and detectOtherStatChanges(calcBase, pq.afterOut) or {}
      if #movedOther == 0 and #secondaryCalcs > 0 then
        for _, sc in ipairs(secondaryCalcs) do
          local prevActive = sc.grp and sc.grp.mainActiveSkill
          local prevActiveCalcs = sc.grp and sc.grp.mainActiveSkillCalcs
          if sc.grp then
            sc.grp.mainActiveSkill = sc.mainActiveSkill
            sc.grp.mainActiveSkillCalcs = sc.mainActiveSkillCalcs
          end
          local okS, sOut = pcall(sc.calc, { removeNodes = asSet(pq.node.depends), mainSocketGroup = sc.gIdx }, false, nil, false)
          if sc.grp then
            sc.grp.mainActiveSkill = prevActive
            sc.grp.mainActiveSkillCalcs = prevActiveCalcs
          end
          if okS and sOut then
            local sdPct = num(computeSkillDelta(sc.base, sOut).pct, 0)
            local smLife = type(sOut.Minion) == "table" and num(sOut.Minion.Life, 0) or 0
            local mLoss = sc.minionLife > 0 and math.abs((smLife - sc.minionLife) / sc.minionLife) > 0.005
            if math.abs(sdPct) > 0.5 or mLoss then
              table.insert(movedOther, sc.name .. " (" .. string.format("%.1f%%", -sdPct) .. (mLoss and " / Minion Life)" or ")"))
              break
            end
          end
        end
      end
      if #movedOther > 0 then
        r.zeroReason = "moves_other_stat_or_skill"
        r.movedOtherEffects = movedOther
        r.zeroReasonDetail = "Moves: " .. table.concat(movedOther, ", ") .. "."
        r.needsPlayerConfirmation = false
        table.insert(explainedQuietPassives, r)
      elseif pq.isAnointNode or isStackWording(pq.node.sd) then
        r.zeroReason = "stack_or_location"
        r.zeroReasonDetail = pq.isAnointNode and "Anointed passive placement." or "Part of a multi-source stack or mechanic interaction."
        r.needsPlayerConfirmation = false
        table.insert(explainedQuietPassives, r)
      else
        r.zeroReason = "no_effect_found"
        r.zeroReasonDetail = "No DPS, defense, skill, minion, or inactive toggle effect was found. Ask the player why they took it before recommending a respec."
        r.needsPlayerConfirmation = true
        table.insert(explainedQuietPassives, r)
        if pq.node.type == "Notable" then
          table.insert(respecCandidates, r)
        end
      end
    end
  end

  -- 4. Ascendancy Notables (current Ascendancy, or all class Ascendancies if not yet ascended!)
  if num(spec.curAscendClassId, 0) ~= 0 then
    rankAscendancy()
  else
    for ascendClassId in pairs(spec.curClass.classes) do
      if ascendClassId ~= 0 then
        spec:SelectAscendClass(ascendClassId)
        rankAscendancy()
      end
    end
    spec:SelectAscendClass(0)
  end

  local function sortBy(list, key, lowestFirst)
    table.sort(list, function(a, b)
      if a[key] ~= b[key] then
        return (a[key] < b[key]) == (lowestFirst == true)
      end
      if (a.dpsLossPct or 0) ~= (b.dpsLossPct or 0) then
        return (a.dpsLossPct or 0) < (b.dpsLossPct or 0)
      end
      if (a.ehpLossPct or 0) ~= (b.ehpLossPct or 0) then
        return (a.ehpLossPct or 0) < (b.ehpLossPct or 0)
      end
      return tostring(a.name or "") < tostring(b.name or "")
    end)
  end
  local function sortQuiet(list)
    table.sort(list, function(a, b)
      local pa = ZERO_REASON_PRIORITY[a.zeroReason] or 9
      local pb = ZERO_REASON_PRIORITY[b.zeroReason] or 9
      if pa ~= pb then return pa < pb end
      if (a.dpsLossPct or 0) ~= (b.dpsLossPct or 0) then return (a.dpsLossPct or 0) < (b.dpsLossPct or 0) end
      if (a.ehpLossPct or 0) ~= (b.ehpLossPct or 0) then return (a.ehpLossPct or 0) < (b.ehpLossPct or 0) end
      return tostring(a.name or "") < tostring(b.name or "")
    end)
  end
  sortBy(nextPassives, "scorePerPoint")
  sortBy(respecCandidates, "valuePerPoint", true)
  sortQuiet(explainedQuietPassives)
  sortQuiet(bridgeNodes)
  sortBy(ascendancyOrder, "scorePerPoint")
  sortBy(anointments, "score")

  local function takeTop(list, n)
    local out = {}
    for i = 1, math.min(#list, n) do out[i] = list[i] end
    return out
  end

  -- Only flag real single-point leaf respec wins; NEVER include state_off, moves_other_stat_or_skill,
  -- unread_pob2_text, stack_or_location, or bridge nodes!
  local bestGainPerPt = (nextPassives[1] and nextPassives[1].scorePerPoint) or 0
  local respecWins = {}
  for _, rc in ipairs(respecCandidates) do
    local protected = rc.isBridge or rc.zeroReason == "state_off" or rc.zeroReason == "moves_other_stat_or_skill"
      or rc.zeroReason == "unread_pob2_text" or rc.zeroReason == "stack_or_location"
    if not protected and bestGainPerPt > 1.0 and rc.valuePerPoint < bestGainPerPt * 0.65 then
      table.insert(respecWins, rc)
      if #respecWins >= 5 then break end
    end
  end

  return {
    nextPassives = takeTop(nextPassives, 15),
    respecWins = respecWins,
    explainedQuietPassives = explainedQuietPassives,
    bridgeNodes = bridgeNodes,
    allocatedPassives = allocatedPassives,
    ascendancyOrder = takeTop(ascendancyOrder, 8),
    anointments = takeTop(anointments, 20),
    -- Who asks for no anointments shows the list of an earlier run.
    anointProblem = (#anointments > 0 or not includeAnoints or worn.item and worn.item.companionLocked) and worn.problem or nil,
    bestWornAnoint = #anointments == 0 and replaced and replaced.name or nil,
  }
end

local function runStatWeights(calcFunc, calcBase, mechanicProfile)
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
    { label = "+15% All Elemental Resistances", mod = "+15% to all Elemental Resistances" },
    { label = "+15% Chaos Resistance", mod = "+15% to Chaos Resistance", jewelMod = false },
  }
  if mechanicProfile and mechanicProfile.isAttack then
    table.insert(probes, { label = "Adds 10 to 20 Physical Damage to Attacks", mod = "Adds 10 to 20 Physical Damage to Attacks", jewelMod = false })
    table.insert(probes, { label = "Adds 10 to 20 Lightning Damage to Attacks", mod = "Adds 10 to 20 Lightning Damage to Attacks", jewelMod = false })
    table.insert(probes, { label = "+250 Accuracy Rating", mod = "+250 to Accuracy Rating" })
  end
  if mechanicProfile and not mechanicProfile.hasRakiataFlow then
    table.insert(probes, { label = "Damage Penetrates 10% Elemental Resistances", mod = "Damage Penetrates 10% Elemental Resistances" })
  end
  if num(calcBase.Evasion, 0) >= 300 then
    table.insert(probes, { label = "+200 Deflection Rating", mod = "+200 to Deflection Rating" })
  end
  if num(calcBase.EnergyShield, 0) >= 200 then
    table.insert(probes, { label = "+15% Faster Start of ES Recharge", mod = "15% faster start of Energy Shield Recharge", jewelMod = true })
  end

  local weights = {}
  local jewelPriority = {}
  for _, p in ipairs(probes) do
    local out = calcWithModifier(calcFunc, p.mod)
    if out then
      local dPct = num(computeSkillDelta(calcBase, out).pct, 0)
      local ePct = pctDelta(baseEhp, num(out.TotalEHP, 0))
      if math.abs(dPct) >= 0.2 or math.abs(ePct) >= 0.2 then
        local row = { label = p.label, dpsDeltaPct = dPct, ehpDeltaPct = ePct }
        table.insert(weights, row)
        if p.jewelMod then
          table.insert(jewelPriority, row)
        end
      end
    end
  end

  table.sort(weights, function(a, b) return (a.dpsDeltaPct + a.ehpDeltaPct) > (b.dpsDeltaPct + b.ehpDeltaPct) end)
  table.sort(jewelPriority, function(a, b) return (a.dpsDeltaPct + a.ehpDeltaPct) > (b.dpsDeltaPct + b.ehpDeltaPct) end)
  return weights, jewelPriority
end

local function isWeapon(itemObj)
  return itemObj.base.tags.onehand or itemObj.base.tags.twohand
end

-- The hand or number, and the weapon set, that a slot name asks for. The kind of slot comes from the item itself.
local function readSlotName(slotRaw)
  local s = trimmed(slotRaw):lower()
  local weaponSet = s:find("swap") and 2 or tonumber(s:match("set (%d)"))
  s = s:gsub("set %d", "")
  -- Not the 2 of "2H Mace".
  local number = s:find("off.?hand") and 2 or s:find("main.?hand") and 1 or tonumber(s:match("%d+$") or s:match("(%d+)%A"))
  return number, weaponSet
end

local function slotTitle(slot)
  return slot.nodeId and "Jewel " .. slot.nodeId or slot.slotName
end

-- 1 for a main hand and 2 for an off-hand. The jewel sockets of a weapon carry its weapon set too, but are no hand.
local function handOf(slot)
  return slot.weaponSet and not slot.parentSlot and slot.slotNum or nil
end

-- The free slots an item can go in by PoB2's own rules: those its slot name asks for, else every one that fits.
-- The second result is false when the item cannot go where the name says.
local function slotsForItem(entry, weaponSets, taken)
  local itemsTab = build.itemsTab
  local number, weaponSet = readSlotName(entry.slot)
  local slotText = trimmed(entry.slot):lower():gsub("^tree%s+", "")
  local nodeId = tonumber(slotText:match("^jewel%s+(%d+)$"))
  local charmLimit = num(build.calcsTab.mainOutput.CharmLimit, 0)
  local setCount = itemsTab:GetWeaponSetCount(build.calcsTab.mainEnv.modDB)
  local named, others = {}, {}
  for _, slot in ipairs(itemsTab.orderedSlots) do
    local usable
    if slot.slotName:find("^Charm ") then
      usable = slot.slotNum <= charmLimit
    elseif slot.parentSlot then
      local parentItem = itemsTab.items[slot.parentSlot.selItemId]
      usable = parentItem and slot.slotNum <= parentItem.jewelSocketCount
    elseif slot.nodeId then
      local active = build.calcsTab.mainEnv and build.calcsTab.mainEnv.allocNodes
      usable = (active and active[tonumber(slot.nodeId)] ~= nil) or slot.shown()
    else
      usable = slot.weaponSet or slot.shown()
    end
    if slot.weaponSet then
      usable = usable and slot.weaponSet <= setCount and (weaponSet == slot.weaponSet or not weaponSet and weaponSets[slot.weaponSet])
    end
    local isFree = not taken[slot.slotName] or taken[slot.slotName] == entry
    if usable and isFree and itemsTab:IsItemValidForSlot(entry.item, slot.slotName) then
      if nodeId and nodeId == tonumber(slot.nodeId) then return { slot }, true end
      if not nodeId and slot.slotName:lower() == trimmed(entry.slot):lower() then return { slot }, true end
      local worn = itemsTab.items[slot.selItemId]
      -- Nobody who tests a weapon means to give up a shield, focus or quiver for it.
      local isOtherOffHand = handOf(slot) == 2 and number ~= 2 and isWeapon(entry.item) and worn and not isWeapon(worn)
        and not taken[weaponSetSlotName("Weapon 1", slot.weaponSet)]
      if not isOtherOffHand then
        local isNamed = not number or slot.slotNum == number or slot.nodeId and itemsTab.activeSocketList[number] == slot.nodeId
        table.insert(isNamed and named or others, slot)
      end
    end
  end
  if nodeId then return {}, false end
  if entry.item.type == "Jewel" and not number then
    local empty = {}
    for _, slot in ipairs(named) do
      if slot.nodeId and not itemsTab.items[slot.selItemId] then table.insert(empty, slot) end
    end
    if #empty > 0 then return empty, true end
  end
  if #named > 0 then return named, true end
  return others, false
end

-- Why an item cannot be worn at all.
local function whyNotWorn(entry, weaponSets, taken)
  local itemsTab = build.itemsTab
  local itemObj = entry.item
  for slotName, other in pairs(taken) do
    if other ~= entry and itemsTab:IsItemValidForSlot(itemObj, slotName) then
      return itemObj.name .. " has no slot left, because another item of this test uses it"
    end
  end
  if itemObj.type == "Charm" then return itemObj.name .. " needs a charm slot, and your belt has none" end
  if itemObj.type == "Jewel" then return itemObj.name .. " needs an allocated jewel socket that fits it" end
  if itemObj.type == "Quiver" then return itemObj.name .. " can only be worn with a bow" end
  if itemObj.type == "Shield" or tostring(itemObj.type):match(" Shield$") or itemObj.type == "Buckler" or itemObj.type == "Focus" then
    local _, requested = readSlotName(entry.slot)
    for weaponSet in pairs(requested and { [requested] = true } or weaponSets) do
      local slot = itemsTab.slots[weaponSetSlotName("Weapon 1", weaponSet)]
      local mainHand = slot and itemsTab.items[slot.selItemId]
      if mainHand then return itemObj.name .. " cannot be worn together with " .. mainHand.name end
    end
  end
  return itemObj.name .. " fits no slot of this build"
end

-- How much a change does for the player's upgrade focus. Resistance counts as defence as long as it is below its cap.
local function scoreChange(before, after, focusTick)
  local _, dpsPct, _, fromZero = compareMultiSkillSnaps(before.snaps, after.snaps)
  local gained = 0
  for _, stat in ipairs({ "FireResist", "ColdResist", "LightningResist" }) do
    gained = gained + num(after.rawOut[stat], 0) - num(before.rawOut[stat], 0)
  end
  local dps, defence = num(dpsPct, fromZero and 100 or 0), pctDelta(before.rawOut.TotalEHP, after.rawOut.TotalEHP) + gained * 0.25
  -- At either end of the slider one side does not count at all. When the other is equal, it still decides.
  return scoreMetric(dps, defence, focusTick) + 0.01 * scoreMetric(dps, defence)
end

-- The slot in which an item helps most. This only compares the slots; the numbers shown come from wearing the item.
local function bestSlotFor(itemObj, slots, pinned, before, focusTick)
  if #slots == 1 then return slots[1] end
  local calcFunc = miscCalculatorForSelectedSkill()
  local best, bestScore = nil, nil
  for _, slot in ipairs(slots) do
    local override = { repSlotName = slot.slotName, repItem = itemObj }
    local preview = { snaps = {} }
    for i, p in ipairs(pinned) do
      override.mainSocketGroup = socketGroupIndexOf(p.group)
      preview.snaps[i] = { rawOut = calcFunc(override, false, nil, false), showAverage = before.snaps[i] and before.snaps[i].showAverage, averageMode = before.snaps[i] and before.snaps[i].averageMode }
    end
    preview.rawOut = preview.snaps[1] and preview.snaps[1].rawOut or calcFunc(override, false, nil, false)
    -- At equal value the free slot wins: nothing has to come off for it.
    local score = scoreChange(before, preview, focusTick) + (slot.selItemId == 0 and 0.1 or 0)
    if not best or score > bestScore then best, bestScore = slot, score end
  end
  return best
end

-- Reads the items of a request into a test: what will be worn, what cannot be used and why, and what the player has to know.
-- PoB2 counts a flask or charm only while it is switched on, so for a fair comparison all of that kind are switched on.
local function readTestItems(entries)
  local test = { items = {}, worn = {}, leftOut = {}, warnings = {}, charms = {} }
  local switchedOn = {}
  for i, entry in ipairs(entries) do
    local okItem, itemObj = pcall(function() return new("Item"):Item(tostring(entry.itemText or "")) end)
    if okItem and itemObj.base then
      itemObj.companionLocked = ("\n" .. entry.itemText .. "\n"):find("\n%s*Unmodifiable%s*\n") ~= nil
      table.insert(test.items, { index = i, slot = entry.slot, itemText = entry.itemText, item = itemObj })
      if (itemObj.type == "Flask" or itemObj.type == "Charm") and not switchedOn[itemObj.type] then
        switchedOn[itemObj.type] = true
        table.insert(test.warnings, "Calculated as if the effects of your " .. itemObj.type:lower() .. "s are always active")
      end
    else
      table.insert(test.leftOut, { index = i, slot = trimmed(entry.slot), reason = "Path of Building 2 could not read this item" })
    end
  end
  for _, slot in ipairs(build.itemsTab.orderedSlots) do
    if slot.slotName:find("^Charm ") then test.charms[slot] = build.itemsTab.items[slot.selItemId] end
    if switchedOn[slot.slotName:match("^(%a+) %d$")] then
      slot.active = true
      build.itemsTab.activeItemSet[slot.slotName].active = true
    end
  end
  return test
end

-- A listing usually lacks the anointment and runes of the item it replaces. Returns what is missing, and a copy of the
-- item that has them, made the way PoB2's own trade search does it.
local function missingExtras(entry, slot)
  local itemsTab = build.itemsTab
  local worn, itemObj = itemsTab.items[slot.selItemId], entry.item
  if not worn then return nil end
  local anoint = #worn.enchantModLines > 0 and #itemObj.enchantModLines == 0 and (itemObj.canBeAnointed or itemObj.base.type == "Amulet")
  local runes = #worn.runeModLines > 0 and #itemObj.runeModLines == 0
  if not anoint and not runes then return nil end
  if itemObj.companionLocked then return { anoint = anoint, runes = runes } end
  local copy = new("Item"):Item(entry.itemText)
  itemsTab:CopyAnointsAndAugments(copy, runes, false, slot.slotName)
  local isComplete = (not anoint or #copy.enchantModLines > 0) and (not runes or #copy.runeModLines > 0)
  return { anoint = anoint, runes = runes, copy = isComplete and copy or nil }
end

-- PoB2 makes a new skill group for the skill an item grants, without the support gems of the old one. When the new item grants the
-- same skill, the player goes on using that skill with its supports, so the group stays.
local function wearItem(test, slot, itemObj)
  local worn = build.itemsTab.items[slot.selItemId]
  slot:SetSelItemId(itemObj.id)
  for _, grp in ipairs(worn and build.skillsTab.socketGroupList or {}) do
    if grp.slot == slot.slotName and grp.source == worn.modSource and grp.gemList[1] then
      for _, skill in ipairs(itemObj.grantedSkills) do
        if skill.skillId == grp.gemList[1].skillId then
          grp.source = skill.source
          test.movedSkills = true
          break
        end
      end
    end
  end
end

-- Wears the items of a test as the player would: in the weapon set of the tested skills, in the slot that helps most when
-- several fit, and never together with an off-hand that does not go with the weapon.
local function wearTestItems(test, pinned, before, focusTick)
  local itemsTab = build.itemsTab
  itemsTab:UpdateSockets()
  local measuredSets, taken, offHands, hasCharm = {}, {}, {}, false
  for _, p in ipairs(pinned) do measuredSets[build.skillsTab:GetSocketGroupWeaponSet(p.group)] = true end
  if #pinned == 0 then measuredSets[itemsTab.activeItemSet.weaponSet] = true end
  local weaponSets = measuredSets
  for _, entry in ipairs(test.items) do
    local number, weaponSet = readSlotName(entry.slot)
    entry.goesFirst = entry.item.type == "Belt" or isWeapon(entry.item) and number ~= 2 or false
    hasCharm = hasCharm or entry.item.type == "Charm"
    -- Who names the second set for one item means the first one for the others.
    if weaponSet then weaponSets = { true } end
  end
  -- An exactly named slot is kept free for its item. The main hand decides which off-hands fit, and the belt how many charms.
  for _, entry in ipairs(test.items) do
    local slots, isNamed = slotsForItem(entry, weaponSets, taken)
    if isNamed and #slots == 1 then taken[slots[1].slotName] = entry end
  end
  table.sort(test.items, function(a, b)
    if a.goesFirst ~= b.goesFirst then return a.goesFirst end
    return a.index < b.index
  end)
  for _, entry in ipairs(test.items) do
    local slots, isNamed = slotsForItem(entry, weaponSets, taken)
    if #slots == 0 then
      table.insert(test.leftOut, { index = entry.index, slot = trimmed(entry.slot), reason = whyNotWorn(entry, weaponSets, taken) })
    else
      local slot = bestSlotFor(entry.item, slots, pinned, before, focusTick)
      taken[slot.slotName] = entry
      entry.slotObj = slot
      if #slots > 1 then
        test.testedSlots = {}
        for i, tested in ipairs(slots) do test.testedSlots[i] = slotTitle(tested) end
      end
      if not isNamed then
        table.insert(test.warnings, string.format("%s does not fit %s, so it is tested in %s", entry.item.name, trimmed(entry.slot), slotTitle(slot)))
      end
      if slot.weaponSet and not measuredSets[slot.weaponSet] then
        table.insert(test.warnings, string.format("%s is tested in %s, a weapon set the calculated skill does not use", entry.item.name, slotTitle(slot)))
      end
      entry.missing = missingExtras(entry, slot)
      entry.replacedId = slot.selItemId
      itemsTab:AddItem(entry.item, true)
      wearItem(test, slot, entry.item)
      if hasCharm and entry.item.type == "Belt" then rebuildCalcs() end
      table.insert(test.worn, entry)
      if handOf(slot) == 1 then
        local offSlot = itemsTab.slots[weaponSetSlotName("Weapon 2", slot.weaponSet)]
        local offHand = itemsTab.items[offSlot.selItemId]
        if offHand and not itemsTab:IsItemValidForSlot(offHand, offSlot.slotName) then
          offSlot:SetSelItemId(0)
          table.insert(offHands, { slotObj = offSlot, item = offHand, weapon = entry.item })
        end
      end
    end
  end
  test.offHands = offHands
  for _, off in ipairs(offHands) do
    if off.slotObj.selItemId == 0 then
      test.offhandCleared = test.offhandCleared or not off.weapon.base.tags.onehand
      table.insert(test.warnings, string.format("%s is taken off: it cannot be worn together with %s", off.item.name, off.weapon.name))
    end
  end
end

-- What the tested items would do with the anointment and runes of the items they replace. Changes the build, so it comes last.
local function warnMissingExtras(test, pinned, before)
  local anoint, runes, copies, canAnoint = false, false, 0, true
  for _, entry in ipairs(test.worn) do
    local missing = entry.missing
    if missing then
      anoint = anoint or missing.anoint
      runes = runes or missing.runes
      if missing.copy then
        copies = copies + 1
        build.itemsTab:AddItem(missing.copy, true)
        wearItem(test, entry.slotObj, missing.copy)
      elseif missing.anoint then
        canAnoint = false
      end
    end
  end
  if not anoint and not runes then return end
  local what = anoint and runes and "an anointment and runes" or anoint and "an anointment" or "runes"
  local text = #test.worn > 1 and "Your current items have " .. what .. " that these lack" or "Your current item has " .. what .. ", this one does not"
  if not canAnoint then text = text .. " and can no longer be anointed" end
  if copies > 0 then
    local with = measurePinnedGroups(pinned)
    local _, dpsPct, metric = compareMultiSkillSnaps(before.snaps, with.snaps)
    text = text .. ". With the same " .. what:gsub("^an ", "") .. ": " .. (dpsPct and string.format("%+.1f%% %s, ", dpsPct, metric) or "")
      .. string.format("%+.1f%% EHP", pctDelta(before.rawOut.TotalEHP, with.rawOut.TotalEHP))
  end
  table.insert(test.warnings, text)
end

-- The lines of an item PoB2 cannot read, at least not completely, and so leaves out of its numbers.
local function unreadModLines(itemObj)
  local lines = {}
  for _, list in ipairs({ itemObj.enchantModLines, itemObj.runeModLines, itemObj.implicitModLines, itemObj.explicitModLines }) do
    for _, modLine in ipairs(list) do
      local line = tostring(modLine.line)
      -- When a charm is used and how long it lasts are not modifiers.
      local isUsage = (itemObj.type == "Charm" or itemObj.type == "Flask")
        and (line:find("^Lasts ") or line:find("^Consumes ") or line:find("^Currently has ") or line:find("^Used when "))
      if modLine.extra and not isUsage then table.insert(lines, line) end
    end
  end
  return lines
end

-- What a change does to damage, defences and mana, with everything that makes the result unusable in the game or incomplete.
local function describeChange(before, after, test)
  local rawBefore, rawAfter = before.rawOut, after.rawOut
  local b = extractOutput(rawBefore, before.snaps[1] and before.snaps[1].showAverage)
  local a = extractOutput(rawAfter, after.snaps[1] and after.snaps[1].showAverage)
  -- The two outputs belong to the sets measured when each snapshot was taken.
  b.weaponSet = tonumber(before.weaponSet)
  a.weaponSet = tonumber(after.weaponSet)
  local perSkill, headlinePct, headlineMetric, headlineFromZero = compareMultiSkillSnaps(before.snaps, after.snaps)
  local warnings, seen = {}, {}
  local function warn(text)
    if not seen[text] then
      seen[text] = true
      table.insert(warnings, text)
    end
  end

  if #before.snaps == 0 then warn("This build has no skill Path of Building 2 can calculate, so only the defences are compared") end
  for _, text in ipairs(test.warnings) do warn(text) end
  -- PoB2 takes off the charms a new belt has no slot for.
  for _, slot in ipairs(build.itemsTab.orderedSlots) do
    if test.charms[slot] and slot.selItemId == 0 then
      local limit = num(rawAfter.CharmLimit, 0)
      warn(string.format("%s is taken off: there %s", test.charms[slot].name, limit == 0 and "is no charm slot left" or limit == 1 and "is only 1 charm slot left" or "are only " .. limit .. " charm slots left"))
    end
  end
  for _, snap in ipairs(after.snaps) do
    if snap.lost then
      warn(snap.skillName .. " " .. snap.lost .. ", so its damage is gone")
    elseif snap.becomes then
      warn(snap.skillName .. " becomes " .. snap.becomes .. (snap.changedWeapon and " with this weapon" or "") .. ", and the damage after the change is of that skill")
    elseif snap.disableReason and snap.rawDps <= 0 and snap.rawAvg <= 0 then
      warn(snap.skillName .. " deals no damage: " .. snap.disableReason)
    end
  end

  -- PoB2 gives resistances after the cap, so a lower cap shows as well.
  for _, element in ipairs({ "Fire", "Cold", "Lightning" }) do
    local key = element:lower() .. "Res"
    if a[key] < b[key] then warn(string.format(element .. " Res -%d%% (%d%% → %d%%)", b[key] - a[key], b[key], a[key])) end
  end
  if a.chaosRes < b.chaosRes and not a.chaosInoculation then
    warn(string.format("Chaos Res -%d%% (%d%% → %d%%)", b.chaosRes - a.chaosRes, b.chaosRes, a.chaosRes))
  end

  local charLvl = requestCharacterLevel()
  local unread = {}
  for _, entry in ipairs(test.worn) do
    entry.suffix = #test.worn > 1 and " for " .. entry.item.name or ""
    local reqLvl = num(entry.item.requirements.level, 0)
    if reqLvl > charLvl then warn(string.format("Requires Level %d (you are Lvl %d)%s", reqLvl, charLvl, entry.suffix)) end
    for _, line in ipairs(unreadModLines(entry.item)) do table.insert(unread, line) end
  end
  for _, attr in ipairs({ { "Str", "Strength" }, { "Dex", "Dexterity" }, { "Int", "Intelligence" } }) do
    local key, name = attr[1], attr[2]
    local has = num(rawAfter[key], 0)
    local short = num(rawAfter["Req" .. key], 0) - has
    if short > 0 then
      local source = rawAfter["Req" .. key .. "Item"]
      for _, entry in ipairs(test.worn) do
        local slot = entry.slotObj
        local isCounted = not slot.weaponSet or slot.weaponSet == after.weaponSet
        local req = isCounted and num(rawAfter[key .. "RequirementsOn" .. baseWeaponSlotName(slot.slotName)], 0) or 0
        if req > has then warn(string.format("Short %d %s%s", req - has, name, entry.suffix)) end
        if source.sourceItem == entry.item then short = 0 end
      end
      -- What the player already wears and uses needs attributes too, and may have lost them.
      if short > math.max(0, num(rawBefore["Req" .. key], 0) - num(rawBefore[key], 0)) then
        warn(string.format("Short %d %s for %s", short, name,
          source.sourceItem and source.sourceItem.name or source.sourceGem and source.sourceGem.nameSpec or "your support gems"))
      end
    end
  end
  if a.spiritUnreserved < 0 and a.spiritUnreserved < b.spiritUnreserved then
    warn(string.format("Short %d Spirit for the skills that reserve it", -a.spiritUnreserved))
  end
  for _, line in ipairs(after.pobWarnings) do
    local isCovered = before.pobWarnings[line] or line:find("^You do not meet the %a+ requirement") or line:find("^Your unreserved Spirit")
      or test.tooManySupports and line:find("^You have too many gems in your")
    if not isCovered then warn((line:gsub("%.$", ""))) end
  end
  if #unread > 0 then warn("Not in these numbers, because Path of Building 2 cannot calculate it: " .. table.concat(unread, "; ")) end
  local slots = {}
  for i, entry in ipairs(test.worn) do slots[i] = slotTitle(entry.slotObj) end

  return {
    ok = true,
    slots = slots,
    dpsDeltaPct = headlinePct,
    dpsMetricLabel = headlineMetric,
    fromZero = headlineFromZero,
    perSkill = perSkill,
    offhandCleared = test.offhandCleared == true,
    ehpDeltaPct = pctDelta(b.totalEhp, a.totalEhp),
    lifeDelta = a.life - b.life,
    esDelta = a.energyShield - b.energyShield,
    manaDelta = {
      costBefore = b.manaCost,
      costAfter = a.manaCost,
      costDiff = round1(a.manaCost - b.manaCost),
      regenBefore = b.manaRegen,
      regenAfter = a.manaRegen,
      netBefore = b.netManaRegen,
      netAfter = a.netManaRegen,
    },
    unrecognizedMods = unread,
    resDeltas = {
      fire = a.fireRes - b.fireRes,
      cold = a.coldRes - b.coldRes,
      lightning = a.lightningRes - b.lightningRes,
      chaos = a.chaosRes - b.chaosRes,
    },
    before = b,
    after = a,
    warnings = warnings,
  }
end

-- What PoB2 may change by itself while it calculates with other items: worn charms, the skill groups items grant and the
-- weapon sets of the skills.
local function wornState()
  local state = { tostring(build.itemsTab.activeItemSet.charmLimit), (build.spec:CountAllocNodes()) }
  for _, slot in ipairs(build.itemsTab.orderedSlots) do
    table.insert(state, slot.selItemId .. tostring(slot.active))
  end
  for _, grp in ipairs(build.skillsTab.socketGroupList) do
    table.insert(state, tostring(grp) .. #grp.gemList .. tostring(grp.set1) .. tostring(grp.set2) .. tostring(grp.set3))
  end
  return table.concat(state, " ")
end

local function takeOffTestItems(test)
  local itemsTab = build.itemsTab
  local tested = {}
  for _, entry in ipairs(test.worn) do
    entry.slotObj:SetSelItemId(entry.replacedId)
    tested[entry.item.id] = true
    if entry.missing and entry.missing.copy then tested[entry.missing.copy.id] = true end
  end
  for _, off in ipairs(test.offHands) do off.slotObj:SetSelItemId(off.item.id) end
  for i = #itemsTab.itemOrderList, 1, -1 do
    local id = itemsTab.itemOrderList[i]
    if tested[id] then
      itemsTab.items[id] = nil
      table.remove(itemsTab.itemOrderList, i)
    end
  end
end

-- Tests items against the loaded build and puts the worn ones back.
local function simulateItems(entries, req)
  local targetGroups, unapplied, named = resolveTargetSkillGroups(req.selectedSkillGroups)
  if #targetGroups == 0 and #unapplied > 0 then
    return { ok = false, error = table.concat(unapplied, "; ") .. "." }
  end
  local stateBefore, selectionBefore = wornState(), saveSkillSelectionState()
  buildChanged = true
  local test = readTestItems(entries)
  local pinned, before = pinTargetSkillGroups(targetGroups, nil, named)
  wearTestItems(test, pinned, before, req.focusTick)
  local res = { ok = false, skippedItems = test.leftOut }
  if #test.worn > 0 then
    local after = measurePinnedGroups(pinned)
    warnMissingExtras(test, pinned, before)
    res = describeChange(before, after, test)
    res.unapplied = unapplied
  end
  takeOffTestItems(test)
  restoreSkillSelectionState(selectionBefore, true)
  buildChanged = test.movedSkills or wornState() ~= stateBefore
  return res, test
end

local function simulateSingleItem(req)
  local res, test = simulateItems({ { slot = req.slot, itemText = req.itemText } }, req)
  if not res.ok then return { ok = false, error = res.error or res.skippedItems[1].reason .. "." } end
  local entry = test.worn[1]
  res.slot = slotTitle(entry.slotObj)
  res.itemName = entry.item.name
  res.testedSlots = test.testedSlots
  res.testedBothRings = entry.item.type == "Ring" and test.testedSlots ~= nil or nil
  return res
end

local function simulateBundle(req)
  if type(req.items) ~= "table" or #req.items == 0 then return { ok = false, error = "Empty bundle" } end
  local res, test = simulateItems(req.items, req)
  if not res.ok then
    local reasons = {}
    for i, left in ipairs(res.skippedItems or {}) do reasons[i] = (left.slot ~= "" and left.slot or "item " .. left.index) .. " (" .. left.reason .. ")" end
    return { ok = false, error = res.error or "None of these items could be tested: " .. table.concat(reasons, "; ") .. "." }
  end
  res.skippedItems = test.leftOut
  return res
end

-- "Rapid Attacks II" without its tier. Players and AIs often leave the tier out.
local function gemNameWithoutTier(name)
  return (tostring(name or ""):lower():gsub("%s+[ivx]+$", ""))
end

local function findGemByName(nameStr, preferSupport)
  local targetLower = trimmed(nameStr):lower()
  if targetLower == "" then return nil end
  local best = nil
  local bestScore = -1
  for _, gd in pairs(build.data.gems) do
    if gd and gd.grantedEffect then
      local gn = tostring(gd.name or ""):lower()
      local nameScore = gn == targetLower and 100 or gemNameWithoutTier(gn) == targetLower and 70 or nil
      if nameScore then
        -- Some skills exist twice: as a gem, and as a skill only an item grants.
        local isItemVariant = gd.grantedEffect.fromItem == true
        local score = nameScore
        if preferSupport == nil or isSupportGem(gd) == preferSupport then score = score + 40 end
        if not isItemVariant then score = score + 20 end
        -- Prefer lowest tier / base gem when partial-matching (so "Lightning Penetration" doesn't pick arbitrary high-tier variant first)
        score = score - (num(gd.Tier, 0) * 0.1)
        if score > bestScore or (score == bestScore and gn < tostring(best.name):lower()) then
          bestScore = score
          best = gd
        end
      end
    end
  end
  return best
end

-- Match exact gem and effect names. An omitted support tier can match
-- its own family, but Arc cannot name Archmage or another active gem.
local function findGemInGroup(grp, name, supportsOnly)
  local target = trimmed(name):lower()
  if target == "" then return nil end
  local best, bestRank = nil, 0
  for i, g in ipairs(grp.gemList) do
    if not supportsOnly or isSupportGem(g.gemData) then
      local gn = gemInstanceName(g):lower()
      local rank = (gn == target or namedGemMatches(g, target)) and 3
        or isSupportGem(g.gemData) and gemNameWithoutTier(gn) == target and 2 or 0
      if rank > 0 and g.enabled ~= false then rank = rank + 0.5 end
      if rank > bestRank then best, bestRank = i, rank end
    end
  end
  return best
end

-- PoB2 names a choose-one notable after its option once it is taken. This is its own name.
local function ownName(node)
  return tostring(node.isMultipleChoiceVariant and build.spec.tree.nodes[node.id].dn or node.dn)
end

-- The option of a choose-one notable that a name asks for, such as "Point Blank", or together with the name of the notable.
local function findOption(node, name)
  local target = trimmed(name):lower()
  for _, option in ipairs(node.isMultipleChoiceVariant and node.options or node.isMultipleChoice and node.linked or {}) do
    local optionName = tostring(option.dn):lower()
    local isOption = option.effectId or option.isMultipleChoiceOption
    if isOption and (target == optionName or target == ownName(node):lower() .. ": " .. optionName) then return option end
  end
  return nil
end

-- Takes a passive with the whole way to it, and of a choose-one notable the option that `name` asks for. Returns its name and
-- that of the option asked for, or nil if it cannot be reached.
local function allocPassive(node, name, weaponSet)
  local spec, title = build.spec, ownName(node)
  -- Who has no ascendancy yet gets the one of the passive.
  local ascendancy = node.ascendancyName and num(spec.curAscendClassId, 0) == 0 and spec.tree.ascendNameMap[node.ascendancyName]
  if node.ascendancyName then
    local required = spec.tree.ascendNameMap[node.ascendancyName]
    if not required or required.classId ~= spec.curClassId or (not ascendancy and required.ascendClassId ~= spec.curAscendClassId) then return nil end
    if ascendancy then spec:SelectAscendClass(ascendancy.ascendClassId) end
  end
  local option = findOption(node, name)
  if option and option.effectId then spec:SwitchVariantNode(node.id, option.effectId) end
  -- A few passives can only be taken for one weapon set.
  spec.allocMode = node.isOnlyWeaponSet and weaponSet or 0
  spec:AllocNode(node)
  if option and option.isMultipleChoiceOption then spec:AllocNode(option) end
  spec.allocMode = 0
  if not spec.allocNodes[node.id] then return nil end
  -- PoB2 takes the first option when none is named.
  local chosen = option and option.dn or node.dn ~= title and node.dn or nil
  return chosen and title .. ": " .. chosen or title, option and option.dn
end

-- Finds a passive by name among those `accepts` lets through. Several can share a name: the one with the lowest cost wins.
-- A part of a name is enough, unless a passive has exactly this name: then no other one is meant.
-- Also returns whether the whole name fits.
local function findTreeNode(targetName, accepts, cost)
  local target = trimmed(targetName):lower()
  if target == "" then return nil end
  local best, bestRank, bestCost = nil, 0, 0
  local isOtherMeant = false
  for id, node in pairs(build.spec.nodes) do
    if node.dn and node.type ~= "ClassStart" and node.type ~= "AscendClassStart" then
      local name, own = tostring(node.dn):lower(), ownName(node):lower()
      local rank = (name == target or own == target or findOption(node, target)) and 2 or (name:find(target, 1, true) or own:find(target, 1, true)) and 1 or 0
      if rank > 0 and accepts(node, target) then
        local nodeCost = cost(node)
        if rank > bestRank or rank == bestRank and (nodeCost < bestCost or nodeCost == bestCost and id < best.id) then
          best, bestRank, bestCost = node, rank, nodeCost
        end
      elseif rank == 2 and (not node.ascendancyName or node.path or build.spec.allocNodes[id]) then
        isOtherMeant = true
      end
    end
  end
  if bestRank == 1 and isOtherMeant then return nil, false end
  return best, bestRank == 2
end

-- The changes to the PoB2 configuration a request asks for, checked against the options PoB2 really has.
local function readConfigOverrides(overrides, notes, leaveOut)
  local changes, issues = _G.__coachSynergyState.module.validateOverrides(_G.__coachSynergyState.pack, overrides)
  for _, issue in ipairs(issues) do leaveOut(issue) end
  for key, value in pairs(changes) do table.insert(notes, "Config " .. key .. "=" .. tostring(value)) end
  return changes
end

-- The name of a skill in a group that does damage by itself, or nil.
local function damageSkillOf(gems)
  for _, g in ipairs(gems) do
    local types = g.gemData and not isSupportGem(g.gemData) and g.gemData.grantedEffect.skillTypes
    if types and (types[SkillType.Damage] or types[SkillType.Attack] or types[SkillType.DamageOverTime] or types[SkillType.CreatesMinion]) then return gemInstanceName(g) end
  end
  return nil
end

local function gemChangeGroupIndex(ch, targetGroups, enabling)
  if ch.skillGroupIndex ~= nil then return tonumber(ch.skillGroupIndex) end
  if trimmed(ch.skillGroupName) ~= "" then
    return findSocketGroupByName(ch.skillGroupName, targetGroups, ch.action == "toggle" and ch.enabled ~= false, enabling)
  end
  local first = targetGroups and targetGroups[1]
  return tonumber(first) or (first and findSocketGroupByName(first))
end

-- Applies one gem change to its skill group. Returns the group and the new or changed gem, for the checks after the calculation.
-- `takenOut` remembers the supports that made room for another one of their family.
local function applyGemChange(ch, gIdx, notes, leaveOut, takenOut, activations, removed)
  local act = tostring(ch.action or "add"):lower()
  local gemName, groupName = trimmed(ch.gemName), trimmed(ch.skillGroupName)
  local grp = gIdx and build.skillsTab.socketGroupList[gIdx]
  if not grp or not grp.gemList then
    local wanted = ch.skillGroupIndex or groupName
    leaveOut((gemName ~= "" and "gem " .. gemName or "skill group") .. " (" .. (wanted == "" and "this build has no skill for it" or "no skill group " .. tostring(wanted) .. " in this build") .. ")")
    return nil
  end
  local where = describeSkillGroup(gIdx)
  -- Admission depends on the final equipment and on other changes in this batch.
  -- Keep enough information to undo only the edit that exceeded the allowance.
  local function activated(gem, undo)
    table.insert(activations, { group = grp, gem = gem, note = #notes, undo = undo })
  end
  if act == "toggle" and gemName == "" then
    local wasOff = grp.enabled == false
    if ch.enabled == nil then grp.enabled = grp.enabled == false else grp.enabled = ch.enabled == true end
    table.insert(notes, where .. (grp.enabled and " switched on" or " switched off"))
    if wasOff and grp.enabled then activated(nil, function() grp.enabled = false end) end
    return grp
  end

  local existing = act == "swap" and trimmed(ch.replaceGemName) or gemName
  local at = act ~= "add" and findGemInGroup(grp, existing, ch.supportsOnly) or nil
  if act == "remove" and not at and takenOut[grp] and takenOut[grp][existing:lower()] then return grp end
  if act ~= "add" and not at then
    leaveOut("gem " .. gemName .. " (" .. (act == "swap" and existing .. " is " or "") .. "not in " .. where .. ")")
    return nil
  end
  local gem = at and grp.gemList[at]
  if act == "remove" then
    table.insert(notes, "-Gem: " .. gemInstanceName(gem) .. " (" .. where .. ")")
    removed[gem] = true
    table.remove(grp.gemList, at)
    return grp
  end
  if act == "toggle" then
    local wasOff = gem.enabled == false
    if wasOff and ch.enabled ~= false and isSupportGem(gem.gemData) then
      for _, other in ipairs(grp.gemList) do
        if other.enabled ~= false and isSupportGem(other.gemData)
          and isSameFamily(gem.gemData.grantedEffect, other.gemData.grantedEffect) then
          leaveOut(gemName .. " (" .. where .. " already has " .. gemInstanceName(other) .. " from this support family)")
          return nil
        end
      end
    end
    if ch.enabled == nil then gem.enabled = gem.enabled == false else gem.enabled = ch.enabled == true end
    table.insert(notes, gemInstanceName(gem) .. (gem.enabled and " switched on" or " switched off") .. " (" .. where .. ")")
    if wasOff and gem.enabled and lineageLimit(gem.gemData) then activated(gem, function() gem.enabled = false end) end
    return grp, wasOff and gem.enabled and gem or nil
  end
  if act ~= "setlevel" then
    local gemData = findGemByName(gemName, ch.supportsOnly)
    if not gemData then
      leaveOut("gem " .. gemName .. " (Path of Building 2 does not know it)")
      return nil
    end
    local isSupport = isSupportGem(gemData)
    if ch.supportsOnly and not isSupport then
      leaveOut("gem " .. gemData.name .. " (it is not a support gem)")
      return nil
    end
    -- A skill takes a gem only once, and only one support of a family. Without a tier in the name, the worn tier is meant.
    local replaced = { gem }
    for _, g in ipairs(grp.gemList) do
      local wornName = gemInstanceName(g)
      if (isSupport or g.enabled ~= false) and isSupportGem(g.gemData) == isSupport then
        local isNewLevel = g == gem and not isSupport and (ch.level or ch.quality)
        if not isNewLevel and (wornName == gemData.name or isSupport and gemNameWithoutTier(wornName) == gemName:lower()) then
          leaveOut("gem " .. wornName .. " (" .. where .. " already has it)")
          return nil
        end
        if g ~= gem and g.enabled ~= false and isSupport and isSameFamily(gemData.grantedEffect, g.gemData.grantedEffect) then table.insert(replaced, g) end
      end
    end
    local names = {}
    for i, g in ipairs(replaced) do
      names[i] = gemInstanceName(g)
      takenOut[grp] = takenOut[grp] or {}
      takenOut[grp][names[i]:lower()] = true
    end
    table.insert(notes, (names[1] and "Swap " .. table.concat(names, " and ") .. " -> " or "+Gem: ") .. gemData.name .. " (" .. where .. ")")
    gem = newGemInstance(gemData)
    gem.enabled = ch.enabled ~= false
    if gem.enabled and lineageLimit(gemData) then
      activated(gem, function()
        local index = isValueInTable(grp.gemList, gem)
        table.remove(grp.gemList, index)
        for i, old in ipairs(replaced) do table.insert(grp.gemList, index + i - 1, old) end
      end)
    end
    local first = replaced[1]
    if first then
      removed[first] = isSupport or gem
      grp.gemList[isValueInTable(grp.gemList, first)] = gem
      for i = #grp.gemList, 1, -1 do
        if isValueInTable(replaced, grp.gemList[i]) then table.remove(grp.gemList, i) end
      end
    else
      table.insert(grp.gemList, gem)
    end
  end
  if tonumber(ch.level) then gem.level = math.max(1, math.min(40, math.floor(tonumber(ch.level)))) end
  if tonumber(ch.quality) then gem.quality = math.max(0, math.min(30, math.floor(tonumber(ch.quality)))) end
  if act == "setlevel" then
    table.insert(notes, string.format("Set %s Lv%d/%dq (%s)", gemInstanceName(gem), num(gem.level, 1), num(gem.quality, 0), where))
  end
  return grp, gem
end

-- Removes and adds passives the way the tree allows it: a removed one takes along what is only connected through it, an added
-- one brings its path.
-- `applied` receives the changes that were made. A passive keeps the name it was asked for by, unless that was only a part of it.
local function applyPassiveChanges(req, weaponSet, notes, leaveOut, applied)
  local spec = build.spec
  -- An anointed passive costs no point and connects to nothing. PoB2 puts it back when it calculates.
  spec:SetGrantedPassiveNodes()
  -- Whoever has a choose-one notable has only one of its options, and can still ask for another one.
  local function hasPassive(node, name)
    local option = spec.allocNodes[node.id] and findOption(node, name)
    if not option then return spec.allocNodes[node.id] ~= nil end
    if option.isMultipleChoiceOption then return spec.allocNodes[option.id] ~= nil end
    return option.dn == node.dn
  end
  local function isOpen(node, name)
    return not hasPassive(node, name) and (not node.ascendancyName or node.path ~= nil or num(spec.curAscendClassId, 0) == 0)
  end
  local function countPoints()
    local used, ascUsed, secondaryAscUsed = spec:CountAllocNodes()
    return used + ascUsed + secondaryAscUsed
  end
  local function record(kind, node, name, isWholeName, points)
    table.insert(applied, { kind = kind, nodeName = isWholeName and trimmed(name) or ownName(node), nodeId = tostring(node.id), points = points })
  end
  local function describe(count) return count == 1 and " (1 pt)" or " (" .. count .. " pts)" end
  for _, name in ipairs(type(req.removeNodeNames) == "table" and req.removeNodeNames or {}) do
    local node, isWholeName = findTreeNode(name, hasPassive, function(n) return #n.depends end)
    if node then
      local before = countPoints()
      record("passive_remove", node, name, isWholeName)
      spec:DeallocNode(node)
      applied[#applied].points = before - countPoints()
      table.insert(notes, "-Node: " .. node.dn .. describe(before - countPoints()))
    else
      leaveOut("passive " .. trimmed(name) .. " (not allocated on your tree)")
    end
  end
  local beforeAdding = {}
  for id in pairs(spec.allocNodes) do beforeAdding[id] = true end
  for _, name in ipairs(type(req.addNodeNames) == "table" and req.addNodeNames or {}) do
    local node, isWholeName = findTreeNode(name, isOpen, function(n) return n.pathDist or 1000 end)
    if node then
      local before, had = countPoints(), {}
      for id, n in pairs(spec.allocNodes) do had[id] = n.dn end
      local title = allocPassive(node, name, weaponSet)
      local _, ascUsed = spec:CountAllocNodes()
      if node.ascendancyName and ascUsed > ASCENDANCY_POINTS then
        error("This change would use more than eight Ascendancy points.", 0)
      end
      if title then
        -- Of some passives only one can be taken, so PoB2 gives back the other: an option, or a mastery of the same weapon set.
        local gone = {}
        for id, n in pairs(had) do
          local now = spec.allocNodes[id]
          if not now or now.isMultipleChoiceVariant and now.dn ~= n then table.insert(gone, n) end
        end
        table.sort(gone)
        record("passive_add", node, name, isWholeName, countPoints() - before)
        table.insert(notes, "+Node: " .. title .. describe(countPoints() - before) .. (gone[1] and " instead of " .. table.concat(gone, " and ") or ""))
      else
        leaveOut("passive " .. node.dn .. " (not reachable from your tree)")
      end
    else
      local existing, isExisting = findTreeNode(name, hasPassive, function() return 0 end)
      if not existing or beforeAdding[existing.id] then
        leaveOut("passive " .. trimmed(name) .. (existing and " (you already have it)" or " (not found)"))
      else
        record("passive_add", existing, name, isExisting, 0) -- It lies on the way to one before it.
      end
    end
  end
end

-- Anoints the worn amulet. It holds one anointment, so the new one replaces the old, unless the amulet has room for more.
local function applyAnoint(notableName, test, notes, leaveOut, focusTick)
  local node = findTreeNode(notableName, function(n) return anointRecipe(n) ~= nil end, function() return 0 end)
  if not node then return leaveOut("anointment " .. trimmed(notableName) .. " (no such anointment)") end
  if build.spec.allocNodes[node.id] and not node.isGrantedPassive then
    return leaveOut("anointment " .. node.dn .. " (you already have this passive)")
  end
  local worn = readWornAnoints()
  if worn.problem then return leaveOut("anointment " .. node.dn .. " (" .. worn.problem .. ")") end
  for _, anoint in ipairs(worn) do
    if isValueInTable(anoint.nodes, node) then return leaveOut("anointment " .. node.dn .. " (your amulet already has it)") end
  end
  local amulet = new("Item"):Item(worn.item:BuildRaw())
  amulet.companionLocked = worn.item.companionLocked
  local line = { enchant = true, line = "Allocates " .. node.dn }
  local calcFunc, calcBase = miscCalculatorForSelectedSkill()
  local replaced = anointToReplace(worn, calcFunc, calcBase, focusTick or 4)
  if replaced then amulet.enchantModLines[replaced.index] = line else table.insert(amulet.enchantModLines, line) end
  amulet:BuildAndParseRaw()
  build.itemsTab:AddItem(amulet, true)
  worn.slot:SetSelItemId(amulet.id)
  -- A tested amulet has its anointment now.
  for _, entry in ipairs(test.worn) do
    if entry.slotObj == worn.slot then entry.missing = nil end
  end
  table.insert(notes, "Amulet anointment: " .. (replaced and replaced.nodes[1].dn .. " -> " or "") .. node.dn)
end

-- The proof the Hub needs before it may call a plan of items and passives measured: exactly what was changed, the worn
-- anointments and the damage of every enabled skill, before and after. A plan that also changes gems, an anointment or combat
-- settings gets none, and neither does one that was only partly calculated.
local planProof = { MAX_SECONDS = 7 }

-- By the words on the items, which is also how an import names them. What a jewel in the tree allocates is no anointment.
function planProof.anoints()
  local names, seen = {}, {}
  for _, slot in ipairs(build.itemsTab.orderedSlots) do
    local item = not slot.nodeId and build.itemsTab.items[slot.selItemId]
    for _, list in ipairs(item and { item.enchantModLines, item.implicitModLines, item.explicitModLines } or {}) do
      for _, modLine in ipairs(list) do
        local name = tostring(modLine.line):match("^Allocates (.+)$")
        if name and not seen[name] and item:CheckModLineVariant(modLine) then
          seen[name] = true
          table.insert(names, name)
        end
      end
    end
  end
  return names
end

-- The damage of one gem: its best effect, or the one measured before the change. A recognised gem without damage has 0.
function planProof.measureGem(grp, gem, effectName, deadline)
  local best = { value = 0, metric = "DPS", dps = 0, average = 0 }
  local candidates, same = {}, {}
  for i, skill in ipairs(grp.displaySkillList or {}) do
    if skill.activeEffect.srcInstance == gem then
      table.insert(candidates, i)
      if skill.activeEffect.grantedEffect.name == effectName then table.insert(same, i) end
    end
  end
  for _, i in ipairs(#same > 0 and same or candidates) do
    if os.clock() > deadline then error("The skills of this build take too long to compare", 0) end
    build.mainSocketGroup = socketGroupIndexOf(grp)
    grp.mainActiveSkill, grp.mainActiveSkillCalcs = i, i
    rebuildCalcs()
    local skill = (grp.displaySkillList or {})[i]
    local score = extractSkillScore(build.calcsTab.mainOutput)
    if skill and build.calcsTab.mainEnv.player.mainSkill.socketGroup == grp
      and (not best.effectName or score.rawDps > best.dps + 0.01 or best.dps < 1 and score.rawDps < 1 and score.rawAvg > best.average + 0.01) then
      local isHit = score.averageMode or score.rawDps < 1 and score.rawAvg >= 1
      best = { value = round1(isHit and score.rawAvg or score.rawDps), metric = isHit and "Avg Hit" or "DPS",
        dps = score.rawDps, average = score.rawAvg, effectName = skill.activeEffect.grantedEffect.name }
    end
  end
  return best
end

-- Every enabled active gem, or nil when one of them cannot be measured. `earlier` are the rows from before the change: PoB2
-- renumbers groups when items grant skills, so a skill keeps the number it had.
function planProof.skills(earlier)
  local selection, deadline = saveSkillSelectionState(), os.clock() + planProof.MAX_SECONDS
  local rows, groups, claimed, used = {}, {}, {}, {}
  for i, grp in ipairs(build.skillsTab.socketGroupList) do groups[i] = grp end
  local function isSameSkill(row, grp, name)
    return not claimed[row] and row.name == name and (row.group == grp
      or not socketGroupIndexOf(row.group) and row.group.source == grp.source and row.group.slot == grp.slot)
  end
  local ok = pcall(function()
    for i, grp in ipairs(groups) do
      for _, gem in ipairs(grp.enabled ~= false and grp.gemList or {}) do
        if gem.enabled ~= false and not gem.gemData and not (gem.grantedEffect or gem.skillId) then error("An unknown gem", 0) end
        if gem.enabled ~= false and not (gem.gemData and isSupportGem(gem.gemData) or gem.grantedEffect and gem.grantedEffect.support) then
          local name, known = gemInstanceName(gem), nil
          for _, row in ipairs(earlier or {}) do
            if isSameSkill(row, grp, name) then known = row break end
          end
          if known then claimed[known] = true end
          local best = planProof.measureGem(grp, gem, known and known.effectName, deadline)
          -- Nothing is nothing in either unit.
          if known and best.value == 0 then best.metric = known.metric elseif known and known.value == 0 then known.metric = best.metric end
          local index = known and known.socketGroupIndex or i
          while used[name .. index] do index = index + 1 end
          used[name .. index] = true
          table.insert(rows, { group = grp, effectName = best.effectName, name = name, socketGroupIndex = index,
            enabled = true, value = best.value, metric = best.metric })
        end
      end
    end
  end)
  restoreSkillSelectionState(selection)
  return ok and rows or nil
end

function planProof.capture(earlier)
  local skills = planProof.skills(earlier and earlier.skills)
  return skills and { skills = skills, anoints = planProof.anoints() } or nil
end

-- Before any change. Nil when the request asks for something this proof does not describe.
function planProof.begin(req, entries)
  local function isGiven(list) return type(list) == "table" and next(list) ~= nil end
  if isGiven(req.gemChanges) or isGiven(req.configOverrides) or trimmed(req.addSupportName) ~= "" or trimmed(req.removeSupportName) ~= ""
    or trimmed(req.anointNotable) ~= "" or #entries == 0 and not isGiven(req.addNodeNames) and not isGiven(req.removeNodeNames) then return nil end
  return planProof.capture()
end

-- What was really changed, including what PoB2 took off by itself.
function planProof.changes(test, passives)
  local list = {}
  local function itemName(item) return item and tostring(item.title or item.name or item.baseName or "") or "" end
  local function takenOff(slot, item)
    table.insert(list, { kind = "gear_swap", slot = slotTitle(slot), fromName = itemName(item), remove = true })
  end
  local isTested = {}
  for _, entry in ipairs(test.worn) do
    isTested[entry.slotObj] = true
    table.insert(list, { kind = "gear_swap", slot = slotTitle(entry.slotObj), fromName = itemName(build.itemsTab.items[entry.replacedId]),
      itemName = itemName(entry.item), remove = false })
  end
  for _, off in ipairs(test.offHands or {}) do
    if off.slotObj.selItemId == 0 then takenOff(off.slotObj, off.item) end
  end
  for slot, charm in pairs(test.charms) do
    if slot.selItemId == 0 and not isTested[slot] then takenOff(slot, charm) end
  end
  for _, change in ipairs(passives) do table.insert(list, change) end
  return list
end

function planProof.report(res, req, test, passives, before, after)
  if not before or not after or res.partiallyApplied or res.failedItemCount > 0 or #res.unrecognizedMods > 0 then return end
  local changes = planProof.changes(test, passives)
  if #changes == 0 then return end
  local function rowsOf(skills)
    local rows = {}
    for i, row in ipairs(skills) do
      rows[i] = { name = row.name, socketGroupIndex = row.socketGroupIndex, enabled = row.enabled, value = row.value, metric = row.metric }
    end
    return rows
  end
  res.source = "pob2"
  res.measurementType = #test.worn == 0 and "passives" or #passives == 0 and "whole_item" or "combined"
  res.characterName = trimmed(req.characterName) ~= "" and trimmed(req.characterName) or nil
  res.changes = changes
  res.anointments = { before = before.anoints, after = after.anoints }
  res.skills = { before = rowsOf(before.skills), after = rowsOf(after.skills) }
end

local function simulateWhatIf(req)
  local wantedGroups = req.selectedSkillGroups
  if type(wantedGroups) ~= "table" or #wantedGroups == 0 then
    wantedGroups = req.skillGroupIndex and { req.skillGroupIndex } or trimmed(req.skillGroupName) ~= "" and { req.skillGroupName } or nil
  end
  -- What was asked for but is not in the numbers.
  local enable = { incoming = {}, triggers = {}, editing = type(req.gemChanges) == "table" and #req.gemChanges > 0 }
  for _, ch in ipairs(type(req.gemChanges) == "table" and req.gemChanges or {}) do
    -- A change that names no skill is for the one the request names.
    if ch.skillGroupIndex == nil and trimmed(ch.skillGroupName) == "" then
      ch.skillGroupIndex, ch.skillGroupName = req.skillGroupIndex, req.skillGroupName
    end
    local action = tostring(ch.action or "add"):lower()
    if (action == "add" or action == "swap") and not ch.supportsOnly then
      local target = gemChangeGroupIndex(ch, wantedGroups or { build.mainSocketGroup })
      local grp = target and build.skillsTab.socketGroupList[target]
      if grp then
        -- Reserve a zero baseline for possible activations. The final socket
        -- list decides whether the group or a named copy actually came on.
        local data = findGemByName(trimmed(ch.gemName))
        if data and not isSupportGem(data) then
          if not hasActiveGem(grp) then enable[target] = true end
          local pending = { enabled = false, gemData = data, nameSpec = data.name, index = target }
          local key = data.name:lower()
          enable.incoming[key] = enable.incoming[key] or {}
          table.insert(enable.incoming[key], pending)
          enable[ch] = pending
          if isTriggerGem(pending) then enable.triggers[target] = pending end
          local outgoing = action == "swap" and findGemInGroup(grp, trimmed(ch.replaceGemName), false)
          for index, gem in ipairs(grp.gemList) do
            if gem.enabled == false and (index == outgoing or gemInstanceName(gem) == data.name) then enable[gem] = true end
          end
        end
      end
    elseif action == "toggle" then
      local target = gemChangeGroupIndex(ch, wantedGroups or { build.mainSocketGroup })
      local grp = target and build.skillsTab.socketGroupList[target]
      local name = trimmed(ch.gemName)
      local at = grp and name ~= "" and findGemInGroup(grp, name, ch.supportsOnly)
      local gem = at and grp.gemList[at]
      if gem and ch.enabled == false then
        enable[gem] = false
      elseif grp and name == "" and ch.enabled ~= false and grp.enabled == false then
        enable[target] = true
      elseif gem and (gem.enabled == false or enable[gem] == false) and gem.gemData and not isSupportGem(gem.gemData) then
        enable[gem] = true
        enable[target] = enable[target] or true
      end
    end
  end
  local targetGroups, unapplied, named = resolveTargetSkillGroups(wantedGroups, enable)
  if #targetGroups == 0 and #unapplied > 0 then
    return { ok = false, error = table.concat(unapplied, "; ") .. "." }
  end
  local notes = {}
  local function leaveOut(text) table.insert(unapplied, text) end

  local entries = type(req.items) == "table" and #req.items > 0 and req.items
    or trimmed(req.itemText) ~= "" and { { slot = req.slot, itemText = req.itemText } } or {}
  buildChanged = true
  local test = readTestItems(entries)
  local proofBefore, appliedPassives = planProof.begin(req, entries), {}
  local pinned, before = pinTargetSkillGroups(targetGroups, enable, named)

  -- Track the actual group and gem instance, not the spell name. Otherwise a
  -- second copy of Comet overwrites the evidence for the triggered copy.
  local removalTargets, seenRemoval = {}, {}
  for _, change in ipairs(type(req.gemChanges) == "table" and req.gemChanges or {}) do
    local action = tostring(change.action or ""):lower()
    if action == "remove" or action == "swap" or action == "toggle" and change.enabled == false then
      local idx = gemChangeGroupIndex(change, targetGroups)
      local grp = idx and build.skillsTab.socketGroupList[idx]
      local name = trimmed(action == "swap" and change.replaceGemName or change.gemName)
      local at = grp and name ~= "" and findGemInGroup(grp, name, change.supportsOnly)
      local gem = at and grp.gemList[at]
      if grp and grp.enabled ~= false and hasActiveGem(grp) and
          (gem and gem.enabled ~= false and (not isSupportGem(gem.gemData) or isTriggerGem(gem)) or name == "") then
        local trigger = triggerOf(grp, true)
        local hooked = {}
        if trigger and trigger.enabled ~= false then
          for _, payload in ipairs(grp.gemList) do
            if payload ~= trigger and payload.enabled ~= false and not isSupportGem(payload.gemData) and not isTriggerGem(payload)
                and (trigger == gem or name == "" or payload == gem) then
              hooked[#hooked + 1] = gemInstanceName(trigger) .. " -> " .. gemInstanceName(payload)
            end
          end
        end
        local identity = gem or grp
        if not seenRemoval[identity] then
          seenRemoval[identity] = true
          removalTargets[#removalTargets + 1] = { group = grp, index = idx, gem = gem, links = hooked,
            name = gem and gemInstanceName(gem) or describeSkillGroup(idx) }
        end
      end
    end
  end
  if #removalTargets > 0 then
    local saved = saveSkillSelectionState()
    for _, target in ipairs(removalTargets) do
      if not target.gem or target.gem.gemData then
        local namedGem = target.gem and not isTriggerGem(target.gem) and target.gem or nil
        local okMeasure, _, measured = pcall(pinTargetSkillGroups, { target.index }, nil, namedGem and { namedGem } or nil)
        if okMeasure then target.before = measured.snaps[1] end
      end
      restoreSkillSelectionState(saved)
      rebuildCalcs()
    end
  end

  local configChanges = readConfigOverrides(type(req.configOverrides) == "table" and req.configOverrides or {}, notes, leaveOut)
  for k, v in pairs(configChanges) do build.configTab.input[k] = v end

  local gemChanges = {}
  local addSupport, removeSupport = trimmed(req.addSupportName), trimmed(req.removeSupportName)
  if addSupport ~= "" or removeSupport ~= "" then
    table.insert(gemChanges, {
      action = addSupport == "" and "remove" or removeSupport == "" and "add" or "swap",
      gemName = addSupport ~= "" and addSupport or removeSupport,
      replaceGemName = removeSupport,
      skillGroupIndex = req.skillGroupIndex,
      skillGroupName = req.skillGroupName,
      supportsOnly = true,
    })
  end
  for _, ch in ipairs(type(req.gemChanges) == "table" and req.gemChanges or {}) do
    table.insert(gemChanges, ch)
  end
  local changedGroups, changedGems, takenOut, activations, removed = {}, {}, {}, {}, {}
  local originalSockets, originalActive, originalUses, originalLimits = {}, {}, {}, {}
  for _, grp in ipairs(build.skillsTab.socketGroupList) do
    originalSockets[grp], originalActive[grp] = occupiedSockets(grp), occupiedSockets(grp, true)
    for _, gem in ipairs(grp.gemList) do
      local limit = lineageLimit(gem.gemData)
      if limit then
        originalLimits[gem.gemData.name] = limit
        originalUses[gem.gemData.name] = lineageUses(gem.gemData)
      end
    end
  end
  local function exceedsLimit(data, limit)
    if not limit then return false end
    local unchanged = limit >= (originalLimits[data.name] or limit)
    return lineageUses(data) > math.max(limit, unchanged and originalUses[data.name] or 0)
  end
  -- Only advance independent support disables. Repeated edits of the same
  -- gem must retain their order, including edits addressed by an alias.
  -- Preserve original labels for repeated edits, but allow a later edit to
  -- name a skill created earlier in this batch.
  local ordered, touched, destinations, introduced = {}, {}, {}, {}
  for _, ch in ipairs(gemChanges) do
    destinations[ch] = gemChangeGroupIndex(ch, targetGroups, enable)
    local grp = build.skillsTab.socketGroupList[destinations[ch]]
    local at = grp and findGemInGroup(grp, trimmed(ch.gemName), ch.supportsOnly)
    local gem = at and grp.gemList[at]
    local action = tostring(ch.action or "add"):lower()
    local child = requestedSkillName(ch.skillGroupName)
    if action == "add" or action == "swap" then introduced[trimmed(ch.gemName):lower()] = true end
    if gem and not introduced[child] and not touched[gem] and action == "toggle" and ch.enabled == false and isSupportGem(gem.gemData) then
      ordered[ch] = true
      table.insert(ordered, ch)
    end
    if gem then touched[gem] = true end
  end
  for _, ch in ipairs(gemChanges) do if not ordered[ch] then table.insert(ordered, ch) end end
  for _, ch in ipairs(ordered) do
    local destination = destinations[ch]
    if not ch.skillGroupIndex and trimmed(ch.skillGroupName) ~= "" then
      local child, tag = requestedSkillName(ch.skillGroupName)
      for i = #changedGems, 1, -1 do
        local edit = changedGems[i]
        if edit.activated and edit.group.enabled ~= false and edit.gem.enabled ~= false and not isSupportGem(edit.gem.gemData) and gemInstanceName(edit.gem):lower() == child
          and isValueInTable(edit.group.gemList, edit.gem) and (not tag or matchesTrigger(triggerOf(edit.group, true), tag)) then
          destination = socketGroupIndexOf(edit.group)
          break
        end
      end
      destination = destination or gemChangeGroupIndex(ch, targetGroups, enable)
    end
    local wasOff = destination and build.skillsTab.socketGroupList[destination] and build.skillsTab.socketGroupList[destination].enabled == false
    local grp, gem = applyGemChange(ch, destination, notes, leaveOut, takenOut, activations, removed)
    -- Bind the provisional target to this edit's actual instance. Further
    -- swaps can then follow the same replacement chain as existing gems.
    if gem and enable[ch] then
      enable[ch].group = grp
      removed[enable[ch]] = gem
    end
    if grp then changedGroups[grp] = true end
    if grp and wasOff and grp.enabled ~= false then
      for _, child in ipairs(grp.gemList) do
        if child.enabled ~= false and damageSkillOf({ child }) then
          table.insert(changedGems, { group = grp, gem = child, activated = true })
        end
      end
    end
    if gem then table.insert(changedGems, { group = grp, gem = gem, activated = tostring(ch.action):lower() ~= "setlevel" }) end
  end
  for grp in pairs(changedGroups) do build.skillsTab:ProcessSocketGroup(grp) end
  applyPassiveChanges(req, before.weaponSet, notes, leaveOut, appliedPassives)
  if #test.items > 0 then
    -- Passives decide which weapons can be worn together.
    if #notes > 0 then rebuildCalcs() end
    wearTestItems(test, pinned, before, req.focusTick)
    rebuildCalcs()
  end
  -- Later additions lose ties. A move has already released the original
  -- copy, irrespective of the order in which the player listed the edits.
  -- Restoring a rejected swap may reclaim a copy used by another edit.
  -- Restart after each undo, keeping note indices stable until the end.
  local rejected = {}
  local function rejectConflict()
    for i = #activations, 1, -1 do
      local edit = activations[i]
      local grp = edit.group
      for _, gem in ipairs(grp.gemList) do
        local limit = lineageLimit(gem.gemData)
        if (not edit.gem or edit.gem == gem) and grp.enabled ~= false and gem.enabled ~= false
          and limit and lineageUses(gem.gemData) > limit then
          edit.undo()
          table.remove(activations, i)
          rejected[edit.note] = true
          leaveOut(gemInstanceName(gem) .. " (Lineage support limit: " .. limit .. ")")
          build.skillsTab:ProcessSocketGroup(grp)
          return true
        end
      end
    end
  end
  while rejectConflict() do end
  for i = #notes, 1, -1 do if rejected[i] then table.remove(notes, i) end end
  -- Reverted additions and gems removed later in the batch have no final effects.
  for i = #changedGems, 1, -1 do
    local change = changedGems[i]
    if not isValueInTable(change.group.gemList, change.gem) then table.remove(changedGems, i) end
  end
  -- Follow an exact re-socket even across groups. A different replacement
  -- belongs to the same group and must have become active in this request.
  local claimed = {}
  -- A destination that is itself selected owns its surviving gem or direct swap.
  -- Leave the source at zero in that case, so the final damage is counted once.
  local function follow(p, group, gem)
    p.group = group
    p.selected, p.source, p.requestedGem, p.removed = gem, gem, gem, false
    claimed[gem] = true
  end
  for position, p in ipairs(pinned) do
    local source = p.selected or p.source
    if p.selected and p.selected.candidates then
      for _, candidate in ipairs(p.selected.candidates) do
        local group, gem = candidate.group, removed[candidate]
        while type(gem) == "table" and removed[gem] do gem = removed[gem] end
        if group and group.enabled ~= false and type(gem) == "table" and gem.enabled ~= false
          and isValueInTable(group.gemList, gem)
          and (not p.selected.tag or matchesTrigger(triggerOf(group, true), p.selected.tag)) then
          follow(p, group, gem)
          p.gIdx = socketGroupIndexOf(group)
          before.snaps[position].socketGroupIndex = p.gIdx
          source = gem
          break
        end
      end
    elseif p.wasOff and p.selected and p.selected.enabled == false then
      for _, gem in ipairs(p.group.gemList) do
        if gem.enabled ~= false and gemInstanceName(gem) == gemInstanceName(p.selected) then
          follow(p, p.group, gem)
          source = gem
          break
        end
      end
    end
    if (p.wasOff or not source or isTriggerGem(source)) and not p.selected and p.group.enabled ~= false and hasActiveGem(p.group) then
      local _, idx = activateBestSubSkillForGroup(socketGroupIndexOf(p.group))
      local skill = (p.group.displaySkillList or {})[idx]
      source = skill and skill.activeEffect.srcInstance
      if source then follow(p, p.group, source) end
    end
    if source and isValueInTable(p.group.gemList, source) then removed[source] = nil end
    local replacement = removed[source]
    while type(replacement) == "table" and removed[replacement] do replacement = removed[replacement] end
    if type(replacement) == "table" and replacement.enabled ~= false then
      follow(p, p.group, replacement)
    elseif not replacement and source then
      claimed[source] = true
    end
  end
  for pass = 1, 3 do
    for _, p in ipairs(pinned) do
      local source = p.selected or p.source
      if removed[source] then
        p.removed = true
        for _, change in ipairs(changedGems) do
          local gem = change.gem
          local same = change.group == p.group
          local exact = gemInstanceName(gem) == gemInstanceName(source)
          if change.activated and not claimed[gem] and not isSupportGem(gem.gemData)
            and gem.enabled ~= false and change.group.enabled ~= false
            and ((pass == 1 and same and exact) or (pass == 2 and exact) or (pass == 3 and same and damageSkillOf({ gem }))) then
            follow(p, change.group, gem)
            break
          end
        end
      end
    end
  end
  -- Resolve aliases before truncating. A real baseline always wins over
  -- a dormant alias of the same final spell, in either selection order.
  local first, rows, snaps = {}, {}, {}
  for i, p in ipairs(pinned) do
    local source = p.selected or p.source or p
    local pos = first[source] or (#rows + 1)
    first[source] = pos
    if not rows[pos] or (rows[pos].wasOff and not p.wasOff) then
      rows[pos], snaps[pos] = p, before.snaps[i]
    end
  end
  local keep = 0
  for i, p in ipairs(rows) do
    -- An enabled child of a disabled container still has a valid zero
    -- result (whyLost). A group with no enabled spell has no result at all.
    if p.wasOff and (not hasActiveGem(p.group)
      or p.selected and (p.selected.enabled == false or not isValueInTable(p.group.gemList, p.selected))) then
      leaveOut((p.selected and gemInstanceName(p.selected) or p.skillName) .. " is switched off in this build")
    else
      if keep < MAX_TARGET_GROUPS then
        keep = keep + 1
        pinned[keep], before.snaps[keep] = p, snaps[i]
      else
        leaveOut(string.format("%s, because at most %d skills are calculated at once", p.skillName, MAX_TARGET_GROUPS))
      end
    end
  end
  if keep == 0 and #pinned > 0 then return { ok = false, error = table.concat(unapplied, "; ") .. "." } end
  for i = #pinned, keep + 1, -1 do pinned[i], before.snaps[i] = nil, nil end
  if before.snaps[1] then before.rawOut = before.snaps[1].rawOut end
  for grp in pairs(changedGroups) do
    local supports = occupiedSockets(grp)
    local active = occupiedSockets(grp, true)
    if (supports > MAX_SUPPORTS and supports > originalSockets[grp])
      or (active > MAX_SUPPORTS and active > originalActive[grp]) then
      test.tooManySupports = true
      local kind = triggerOf(grp, true) and "socketed gems" or "supports"
      table.insert(test.warnings, string.format("%s has %d %s now, but a skill can hold only %d", describeSkillGroup(socketGroupIndexOf(grp)), supports, kind, MAX_SUPPORTS))
    end
  end

  for _, entry in ipairs(test.worn) do table.insert(notes, "Equip " .. slotTitle(entry.slotObj) .. ": " .. entry.item.name) end
  for _, left in ipairs(test.leftOut) do leaveOut((left.slot ~= "" and left.slot or "item " .. left.index) .. " (" .. left.reason .. ")") end
  if trimmed(req.anointNotable) ~= "" then
    if pinned[1] then activateBestSubSkillForGroup(socketGroupIndexOf(pinned[1].group)) end
    applyAnoint(req.anointNotable, test, notes, leaveOut, req.focusTick)
  end
  if #notes == 0 and #unapplied > 0 then
    local reason = table.concat(unapplied, "; ") .. "."
    -- Zero worn items is how the page knows that a gear update has to be refused instead of being saved as a note.
    return {
      ok = false, error = "None of these changes could be calculated: " .. reason,
      appliedItemCount = #entries > 0 and 0 or nil,
      exportErr = #entries > 0 and reason or nil,
    }
  end

  local after = measurePinnedGroups(pinned)
  local proofAfter = proofBefore and #unapplied == 0 and #test.leftOut == 0 and planProof.capture(proofBefore) or nil

  -- Numbers for one skill say nothing about the damage of another.
  local isMeasured, measuredNames = {}, {}
  for i, p in ipairs(pinned) do
    isMeasured[p.group] = true
    local snap = after.snaps[i]
    if not snap.lost then table.insert(measuredNames, snap.becomes or snap.skillName) end
  end
  local warned = {}
  local function warnNotCalculated(name)
    if name and measuredNames[1] and not warned[name] then
      warned[name] = true
      table.insert(test.warnings, string.format("The damage of %s itself is not calculated here, only that of %s", name, table.concat(measuredNames, " and ")))
    end
  end
  for grp in pairs(changedGroups) do
    if not isMeasured[grp] and grp.enabled ~= false and damageSkillOf(grp.gemList) then warnNotCalculated(describeSkillGroup(socketGroupIndexOf(grp))) end
  end
  for _, changed in ipairs(changedGems) do
    if changed.group.enabled ~= false and changed.gem.enabled ~= false and not claimed[changed.gem]
      and isMeasured[changed.group] and isValueInTable(changed.group.gemList, changed.gem) then
      warnNotCalculated(damageSkillOf({ changed.gem }))
    end
  end

  local charLvl = requestCharacterLevel()
  for _, grp in ipairs(build.skillsTab.socketGroupList) do
    for _, gem in ipairs(grp.gemList) do
      local limit = lineageLimit(gem.gemData)
      if exceedsLimit(gem.gemData, limit) and not test.lineageError then
        test.lineageError = gemInstanceName(gem) .. " exceeds the equipped Lineage support limit: " .. limit
        table.insert(test.warnings, test.lineageError)
      end
    end
  end
  for _, changed in ipairs(changedGems) do
    local grp, gem = changed.group, changed.gem
    local levelRequirement = gemLevelRequirement(gem)
    if levelRequirement > charLvl then
      table.insert(test.warnings, string.format("%s level %d requires Level %d (you are Lvl %d)", gemInstanceName(gem), gem.level, levelRequirement, charLvl))
    end
    if grp.enabled == false then
      table.insert(test.warnings, describeSkillGroup(socketGroupIndexOf(grp)) .. " is switched off in this build, so its gems do nothing here")
    elseif isSupportGem(gem.gemData) and grp.displaySkillList and grp.displaySkillList[1] and not canSupportGroup(gem.gemData, grp) then
      table.insert(test.warnings, gemInstanceName(gem) .. " does not support " .. describeSkillGroup(socketGroupIndexOf(grp)) .. ", so it does nothing here")
    end
  end

  -- The share code holds the player's own configuration and skill selection, not those of the scenario, plus what was asked for.
  -- Without a single worn item there is no code: it would not be the build that was asked for.
  local exportedXml, exportErr = nil, nil
  local appliedItemCount = #test.worn
  if req.exportXml then
    if test.lineageError then
      exportErr = test.lineageError
    elseif test.tooManySupports then
      exportErr = "Remove a socketed gem before exporting. A skill can hold only 5."
    elseif #entries > 0 and appliedItemCount == 0 then
      exportErr = "None of the items could be worn"
    else
      local scenarioConfig = copyTable(build.configTab.input, true)
      setConfigInput(originalConfigInput)
      for k, v in pairs(configChanges) do build.configTab.input[k] = v end
      restoreSkillSelectionState(originalSkillSelection, true)
      build.calcsTab.input.skill_number = originalSkillSelection.calcsSkillNumber
      rebuildCalcs()
      for _, item in pairs(build.itemsTab.items) do
        if item.companionLocked and not ("\n" .. item.raw .. "\n"):find("\n%s*Unmodifiable%s*\n") then
          item.raw = item.raw .. "\nUnmodifiable"
        end
      end
      local okExp, expRes = pcall(function() return build:SaveDB("code") end)
      if okExp and type(expRes) == "string" and expRes:find("<PathOfBuilding", 1, true) then
        exportedXml = expRes
      else
        exportErr = "Path of Building 2 could not write the build"
      end
      setConfigInput(scenarioConfig)
    end
  end

  warnMissingExtras(test, pinned, before)
  local res = describeChange(before, after, test)
  res.notes = notes
  res.unapplied = unapplied
  res.manaSustainDelta = res.manaDelta
  res.removedSkillGroups, res.lostSkills, res.lostTriggers, res.remainingSkills = {}, {}, {}, {}
  local lostNames, linksSeen, remaining = {}, {}, {}
  for _, target in ipairs(removalTargets) do
    local group, gem = target.group, target.gem
    if not socketGroupIndexOf(group) or group.enabled == false or
        (gem and (gem.enabled == false or not isValueInTable(group.gemList, gem))) then
      local snap = target.before
      if snap then
        res.removedSkillGroups[#res.removedSkillGroups + 1] = { socketGroupIndex = snap.socketGroupIndex,
          skillName = snap.skillName, metricLabel = snap.metricLabel, before = snap.displayVal,
          after = 0, lost = true, removedGemNames = { target.name } }
      end
      if not lostNames[target.name] then table.insert(res.lostSkills, target.name); lostNames[target.name] = true end
      for _, link in ipairs(target.links) do
        if not linksSeen[link] then table.insert(res.lostTriggers, link); linksSeen[link] = true end
      end
    end
  end
  for _, group in ipairs(build.skillsTab.socketGroupList) do
    if group.enabled ~= false then
      for _, gem in ipairs(group.gemList or {}) do
        if gem.enabled ~= false and not isSupportGem(gem.gemData) then
          local name = gemInstanceName(gem)
          if name and not remaining[name] then table.insert(res.remainingSkills, name); remaining[name] = true end
        end
      end
    end
  end
  table.sort(res.lostSkills); table.sort(res.lostTriggers); table.sort(res.remainingSkills)
  for _, link in ipairs(res.lostTriggers) do
    table.insert(res.warnings, "Lost trigger link: " .. link)
  end
  res.manaDelta = res.after.mana - res.before.mana
  res.exportedXml = exportedXml
  res.exportErr = exportErr
  res.appliedItemCount = appliedItemCount
  res.failedItemCount = #test.leftOut
  res.notApplied, res.partiallyApplied = false, #unapplied > 0 or #test.leftOut > 0
  planProof.report(res, req, test, appliedPassives, proofBefore, proofAfter)
  return res
end

-- How well something fits a search: 3 for its exact name, 2 for a part of its name, 1 for its other text, nil for nothing.
local function matchRank(query, name, otherText)
  name = tostring(name):lower()
  if name == query then return 3 end
  if name:find(query, 1, true) then return 2 end
  return otherText:lower():find(query, 1, true) and 1 or nil
end

-- The best results of a search. Many passives only differ in their place on the tree: the closest one stands for all, unless
-- `keepEach` asks for every one, as a list of what the character has does.
local function takeBestMatches(results, limit, keepEach)
  table.sort(results, function(a, b)
    if a.rank ~= b.rank then return a.rank > b.rank end
    if a.order ~= b.order then return a.order < b.order end
    if a.name ~= b.name then return a.name < b.name end
    return tostring(a.base) < tostring(b.base)
  end)
  local best, seen = {}, {}
  for _, row in ipairs(results) do
    local key = row.name .. tostring(row.allocated) .. (row.stats and table.concat(row.stats, " ") or tostring(row.description or row.base or ""))
      .. (keepEach and " #" .. tostring(row.id or "") or "")
    if #best < limit and not seen[key] then
      seen[key] = true
      row.rank, row.order = nil, nil
      table.insert(best, row)
    end
  end
  return best
end

local function parseSkillGroupSelection(selected)
  if type(selected) ~= "table" or #selected == 0 then return nil end
  local indices, names = nil, nil
  for _, entry in ipairs(selected) do
    local n = tonumber(entry)
    if n and n >= 1 then
      indices = indices or {}
      indices[math.floor(n)] = true
    elseif type(entry) == "string" then
      local cleaned = trimmed(entry):lower()
      if cleaned ~= "" then
        names = names or {}
        table.insert(names, cleaned)
      end
    end
  end
  if not indices and not names then return nil end
  return { indices = indices, names = names }
end

local function targetListContains(targetStr, needle)
  if targetStr == needle then return true end
  if targetStr and targetStr:find(",", 1, true) then
    for part in targetStr:gmatch("[^,]+") do
      if trimmed(part):lower() == needle then return true end
    end
  end
  return false
end

local function groupAllowsWeaponSet(grp, ws)
  if ws ~= 1 and ws ~= 2 and ws ~= 3 then return true end
  if not grp then return false end
  return grp["set" .. tostring(ws)] ~= false
end

-- Measure a specific enabled source, not whichever skill PoB2 selected
-- as that group's damage headline. Its primary effect provides the gem alias.
local function exactQuerySkill(request, selection, reqWeaponSet)
  local allowedGroups = selection and selection.indices or nil
  local target, tag, reqGroupIdx = requestedSkillName(request)
  local selectionGroupFilter = nil
  local selectionTrigFilter = nil
  if not reqGroupIdx and selection and selection.names then
    for _, sName in ipairs(selection.names) do
      local sTarget, sTag, sGroupIdx = requestedSkillName(sName)
      if sTarget and (targetListContains(sTarget, target) or (tag and sTag and sTag == tag)) then
        if sGroupIdx then
          selectionGroupFilter = selectionGroupFilter or {}
          selectionGroupFilter[sGroupIdx] = true
        end
        if sTag and sTag ~= "" then
          selectionTrigFilter = selectionTrigFilter or {}
          table.insert(selectionTrigFilter, sTag)
        end
      end
    end
  end
  local function matchesSelectionTrig(grp)
    if not selectionTrigFilter then return true end
    local trig = triggerOf(grp, false)
    if not trig then return false end
    for _, sTag in ipairs(selectionTrigFilter) do
      if matchesTrigger(trig, sTag) then return true end
    end
    return false
  end
  local saved = saveSkillSelectionState()
  local ok, stats, skill = pcall(function()
    for index, group in ipairs(build.skillsTab.socketGroupList or {}) do
      if (not allowedGroups or allowedGroups[index]) and (not reqGroupIdx or index == reqGroupIdx) and (not selectionGroupFilter or selectionGroupFilter[index]) and group.enabled ~= false and groupAllowsWeaponSet(group, reqWeaponSet) and (not tag or matchesTrigger(triggerOf(group, false), tag)) and matchesSelectionTrig(group) then
        build.mainSocketGroup = index
        build.skillsTab:ProcessSocketGroup(group)
        rebuildCalcs()
        local choice, score = nil, 0
        for at, display in ipairs(group.displaySkillList or {}) do
          local effect = display.activeEffect
          local source = effect and effect.srcInstance
          local granted = effect and effect.grantedEffect
          if granted and granted.name and (not source or source.enabled ~= false) then
            local data = source and source.gemData
            local rank = granted.name:lower() == target and 3
              or namedGemMatches(source, target) and (data and data.grantedEffectId == granted.id and 2 or 1) or 0
            if rank > score then choice, score = at, rank end
          end
        end
        local gemMatchedTrigger = nil
        if not choice then
          for _, g in ipairs(group.gemList or {}) do
            local gn = tostring((g.gemData and g.gemData.name) or g.nameSpec or ""):lower()
            local isKnownTrigger = isTriggerGem(g) or gn == "spellslinger" or gn:match("^cast [oO]n ") ~= nil
            if g.enabled ~= false and isKnownTrigger and namedGemMatches(g, target) then
              gemMatchedTrigger = (g.gemData and g.gemData.name) or g.nameSpec
              break
            end
          end
          if gemMatchedTrigger then
            local _, bestIdx = activateBestSubSkillForGroup(index)
            local bestDisplay = (group.displaySkillList or {})[bestIdx]
            local bestEffect = bestDisplay and bestDisplay.activeEffect and bestDisplay.activeEffect.grantedEffect
            local bestSource = bestDisplay and bestDisplay.activeEffect and bestDisplay.activeEffect.srcInstance
            if bestEffect and not isTriggerGem(bestSource) then
              choice = bestIdx
            else
              gemMatchedTrigger = nil
            end
          end
        end
        if choice then
          local picked = group.displaySkillList[choice]
          local source = picked and picked.activeEffect and picked.activeEffect.srcInstance
          local matchedTrigger = gemMatchedTrigger
          local effect = picked and picked.activeEffect and picked.activeEffect.grantedEffect
          if not gemMatchedTrigger then
            if isTriggerGem(source) then
              matchedTrigger = (source.gemData and source.gemData.name) or source.nameSpec or (effect and effect.name)
              local _, bestIdx = activateBestSubSkillForGroup(index)
              local bestDisplay = (group.displaySkillList or {})[bestIdx]
              local bestEffect = bestDisplay and bestDisplay.activeEffect and bestDisplay.activeEffect.grantedEffect
              local bestSource = bestDisplay and bestDisplay.activeEffect and bestDisplay.activeEffect.srcInstance
              if not bestEffect or isTriggerGem(bestSource) then return nil end
              choice = bestIdx
              effect = bestEffect
              source = bestSource or source
            else
              group.mainActiveSkill, group.mainActiveSkillCalcs = choice, choice
              rebuildCalcs()
            end
          end
          local active = build.calcsTab.mainEnv.player.mainSkill
          local actual = active and active.activeEffect and active.activeEffect.grantedEffect
          if active and active.socketGroup == group and actual and actual.id == effect.id and
            (not source or _G.__coachSynergyState.module.gemAvailableOnWeaponSet(source, tonumber(build.calcsTab.mainEnv.weaponSet))) then
            local score = extractSkillScore(build.calcsTab.mainOutput)
            local metricLabel = (score.averageMode or (score.rawDps < 1.0 and score.rawAvg >= 1.0)) and "Avg Hit" or "DPS"
            local out = extractOutput(build.calcsTab.mainOutput, metricLabel == "Avg Hit")
            out.weaponSet = build.calcsTab.mainEnv.weaponSet
            out.primaryMetricLabel = metricLabel
            out.combinedDps = metricLabel == "Avg Hit" and round1(score.rawAvg) or round1(score.rawDps)
            local supports = {}
            for _, g in ipairs(group.gemList or {}) do
              local isSupp = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support
              local gn = tostring((g.gemData and g.gemData.name) or g.nameSpec or "")
              if isSupp and gn ~= "" and _G.__coachSynergyState.module.gemAvailableOnWeaponSet(g, tonumber(out.weaponSet)) then table.insert(supports, gn) end
            end
            local gemLevel = (source and num(source.level, 0) > 0 and num(source.level, 1))
              or (picked and picked.activeEffect and num(picked.activeEffect.level, 0) > 0 and num(picked.activeEffect.level, 1))
              or 1
            return out, { socketGroupIndex = index, enabled = true, activeSkill = effect.name, measuredSkill = effect.name,
              measuredWeaponSet = out.weaponSet,
              matchedTrigger = matchedTrigger,
              level = gemLevel,
              supports = supports,
              primaryMetricLabel = metricLabel,
              dps = metricLabel == "Avg Hit" and 0 or out.combinedDps,
              averageDamage = out.averageDamage, speed = out.speed, manaCost = out.manaCost }
          end
        end
      end
    end
  end)
  restoreSkillSelectionState(saved)
  if ok then return stats, skill end
end

-- Read-only PoB2 database & live character inspector for Build Coach ("skills" | "gems" | "nodes" | "uniques" | "stats")
local function queryPobData(req)
  if not build or not build.calcsTab then return { ok = false, error = "No build loaded" } end
  local qType = tostring(req.queryType or "stats"):lower()
  local qStr = trimmed(req.query):lower()
  local maxLimit = (qType == "nodes" and req.allocatedOnly == true) and 1024 or (qType == "skills" and 30 or 25)
  local limit = math.max(1, math.min(maxLimit, tonumber(req.limit) or 15))

  local exact = type(req.exactSkill) == "string" and trimmed(req.exactSkill)
  local selection = parseSkillGroupSelection(req.selectedSkillGroups)
  if qType == "skills" then
    if exact and exact ~= "" then
      local _, skill = exactQuerySkill(exact, selection, tonumber(req.weaponSet))
      if not skill then return { ok = false, error = "Requested skill is not enabled in this build" } end
      skill.gems = _G.__coachSynergyState.module.groupGemRows(build.skillsTab.socketGroupList[skill.socketGroupIndex])
      skill.weaponSets = _G.__coachSynergyState.module.projectWeaponSets(build.skillsTab.socketGroupList[skill.socketGroupIndex])
      return { ok = true, queryType = "skills", query = req.query or "", skills = { skill },
        totalResults = 1, truncated = false, measuredSkill = skill.measuredSkill, matchedTrigger = skill.matchedTrigger }
    end
    local qTarget, qTag, qGroupIdx = requestedSkillName(req.query or "")
    if qGroupIdx then
      qStr = qStr:gsub("%s*%(group%s+%d+%)%s*$", ""):gsub("%s+$", "")
    end
    local qTrigTag = nil
    if qTarget and qTarget ~= "" and qTag and qTag ~= "" then
      local hasArrow = qStr:find("→", 1, true) or qStr:find("->", 1, true)
      if not hasArrow then
        qStr = qTarget
        qTrigTag = qTag
      end
    end
    local sgList = build.skillsTab and build.skillsTab.socketGroupList or {}
    local savedSel = saveSkillSelectionState()
    local querySet = tonumber(build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.weaponSet)
    local function available(g, set)
      return _G.__coachSynergyState.module.gemAvailableOnWeaponSet(g, set or querySet)
    end
    local rows = {}
    local hasActiveMatch = false
    local compTrigger, compSpells = nil, nil
    local arrowPos, arrowEnd = qStr:find("→", 1, true)
    if not arrowPos then arrowPos, arrowEnd = qStr:find("->", 1, true) end
    if arrowPos then
      local trigPart = trimmed(qStr:sub(1, arrowPos - 1)):lower()
      local tailPart = trimmed(qStr:sub(arrowEnd + 1)):lower()
      if trigPart ~= "" and tailPart ~= "" then
        compTrigger = trigPart
        compSpells = {}
        for part in tailPart:gmatch("[^,]+") do
          local sp = trimmed(part):lower()
          if sp ~= "" then table.insert(compSpells, sp) end
        end
        if #compSpells == 0 then compTrigger, compSpells = nil, nil end
      end
    end
    pcall(function()
      for i, grp in ipairs(sgList) do
        local qTrigOk = not qTrigTag or (function()
          local tg = triggerOf(grp, false)
          return tg ~= nil and (matchesTrigger(tg, qTrigTag) or namedGemMatches(tg, qTrigTag))
        end)()
        if (not qGroupIdx or i == qGroupIdx) and qTrigOk and grp and grp.gemList and grp.gemList[1]
            and groupAllowsWeaponSet(grp, tonumber(req.weaponSet)) then
          local indexHit = selection and selection.indices and selection.indices[i] or false
          local nameHitGem = nil
          if selection and selection.names then
            for _, sName in ipairs(selection.names) do
              local sTarget, sTag, sGroupIdx = requestedSkillName(sName)
              if not sGroupIdx or i == sGroupIdx then
                local trigGem = sTag and triggerOf(grp, false) or nil
                if not sTag or (trigGem and (matchesTrigger(trigGem, sTag) or namedGemMatches(trigGem, sTag))) then
                  if sTarget:find(",", 1, true) then
                    local sParts = {}
                    for part in sTarget:gmatch("[^,]+") do
                      local sp = trimmed(part):lower()
                      if sp ~= "" then table.insert(sParts, sp) end
                    end
                    if #sParts > 0 then
                      local allFound, firstHit = true, nil
                      for _, sp in ipairs(sParts) do
                        local partHit = nil
                        for _, g in ipairs(grp.gemList) do
                          local isSupp = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support
                          if not isSupp and not isTriggerGem(g) and namedGemMatches(g, sp) then
                            partHit = g
                            if g.enabled ~= false then break end
                          end
                        end
                        if not partHit then
                          allFound = false
                          break
                        end
                        if not firstHit or (firstHit.enabled == false and partHit.enabled ~= false) then
                          firstHit = partHit
                        end
                      end
                      if allFound then nameHitGem = firstHit end
                    end
                  else
                    for _, g in ipairs(grp.gemList) do
                      local isSupp = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support
                      if not isSupp and namedGemMatches(g, sTarget) then
                        nameHitGem = g
                        if g.enabled ~= false and not isTriggerGem(g) then break end
                      end
                    end
                  end
                end
              end
              if nameHitGem then break end
            end
          end
          if not selection or indexHit or nameHitGem then
            local activeName, firstActiveName = "", ""
            local supports = {}
            local gemLevel, firstGemLevel = 0, 0
            local labelLower = tostring(grp.label or ""):lower()
            local searchBlob = labelLower
            local groupSets = _G.__coachSynergyState.module.projectWeaponSets(grp)
            local slot = tostring(grp.slot or "")
            local groupSet = tonumber(slot:match("Set ([23])$")) or (slot:match(" Swap$") and 2)
              or (slot:match("^Weapon [12]$") and 1) or (groupSets and #groupSets == 1 and groupSets[1]) or querySet
            for _, g in ipairs(grp.gemList) do
              local isSupp = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support
              local gn = tostring((g.gemData and g.gemData.name) or g.nameSpec or "")
              searchBlob = searchBlob .. " " .. gn:lower()
              if isSupp then
                if available(g, groupSet) and gn ~= "" then table.insert(supports, gn) end
              elseif gn ~= "" then
                if firstActiveName == "" then
                  firstActiveName = gn
                  firstGemLevel = num(g.level, 1)
                end
                if available(g, groupSet) and activeName == "" then
                  activeName = gn
                  gemLevel = num(g.level, 1)
                end
              end
            end
            if compTrigger and compSpells then
              local trigGem = triggerOf(grp, false)
              local hasAnyTrig = triggerOf(grp, true) ~= nil
              local trigOk = trigGem ~= nil and (matchesTrigger(trigGem, compTrigger) or namedGemMatches(trigGem, compTrigger))
              if not hasAnyTrig and grp.enabled ~= false then
                trigOk = searchBlob:find(compTrigger, 1, true) ~= nil
              end
              if trigOk and available(grp, groupSet) and (not trigGem or available(trigGem, groupSet)) then
                local matchedGems, allMatched = {}, true
                for _, sp in ipairs(compSpells) do
                  local foundGem = nil
                  for _, g in ipairs(grp.gemList) do
                    local isSupp = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support
                    if not isSupp and not isTriggerGem(g) and namedGemMatches(g, sp) and available(g, groupSet) then
                      foundGem = g
                      break
                    end
                  end
                  if foundGem then
                    table.insert(matchedGems, foundGem)
                  else
                    allMatched = false
                    break
                  end
                end
                if allMatched then
                  local seenSpell = {}
                  for _, mg in ipairs(matchedGems) do
                    local mgName = tostring((mg.gemData and mg.gemData.name) or mg.nameSpec or "")
                    if available(mg, groupSet) and mgName ~= "" and not seenSpell[mgName:lower()] then
                      seenSpell[mgName:lower()] = true
                      local dps, avgDmg, speed, manaCost = 0, 0, 0, 0
                      local measuredSkill = mgName
                      local okAct = pcall(function() activateBestSubSkillForGroup(i, mg) end)
                      if okAct then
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
                      hasActiveMatch = true
                      table.insert(rows, {
                        matchRank = 3,
                        socketGroupIndex = i,
                        enabled = true,
                        activeSkill = mgName,
                        measuredSkill = measuredSkill,
                        level = num(mg.level, 1),
                        supports = supports,
                        measuredWeaponSet = tonumber(build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.weaponSet) or groupSet,
                        dps = dps,
                        averageDamage = avgDmg,
                        speed = speed,
                        manaCost = manaCost,
                      })
                    end
                  end
                end
              end
            else
              local rank = 0
              local matchedGem = nil
              local matchedDisabledName, matchedDisabledLevel = nil, 0
              if qStr == "" then
                rank = 3
                if nameHitGem and not isTriggerGem(nameHitGem) then
                  if available(nameHitGem, groupSet) then
                    matchedGem = nameHitGem
                    activeName = tostring((nameHitGem.gemData and nameHitGem.gemData.name) or nameHitGem.nameSpec or activeName)
                    gemLevel = num(nameHitGem.level, 1)
                  else
                    matchedDisabledName = tostring((nameHitGem.gemData and nameHitGem.gemData.name) or nameHitGem.nameSpec or "")
                    matchedDisabledLevel = num(nameHitGem.level, 1)
                  end
                end
              else
                local isComposite = qStr:find(",", 1, true) ~= nil
                if not isComposite then
                  for _, g in ipairs(grp.gemList) do
                    local isSupp = g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support
                    local gn = tostring((g.gemData and g.gemData.name) or g.nameSpec or ""):lower()
                    if not isSupp then
                      if not isTriggerGem(g) and namedGemMatches(g, qStr) then
                        if available(g, groupSet) then
                          matchedGem = g
                          matchedDisabledName = nil
                          activeName = tostring((g.gemData and g.gemData.name) or g.nameSpec or activeName)
                          gemLevel = num(g.level, 1)
                          rank = 3
                          break
                        elseif rank < 2 then
                          rank = 2
                          matchedDisabledName = tostring((g.gemData and g.gemData.name) or g.nameSpec or "")
                          matchedDisabledLevel = num(g.level, 1)
                        end
                      elseif rank < 2 and gn:find(qStr, 1, true) then
                        rank = 2
                      end
                    end
                  end
                end
                if rank == 0 and labelLower:find(qStr, 1, true) then
                  rank = 2
                end
                if rank == 0 and searchBlob:find(qStr, 1, true) then
                  rank = 1
                end
              end
              if rank > 0 then
                if rank >= 2 then hasActiveMatch = true end
                local rowDisabledTarget = matchedDisabledName ~= nil and matchedGem == nil
                local rowEnabled = available(grp, groupSet) and (not rowDisabledTarget) and (activeName ~= "")
                local displayActiveName = rowDisabledTarget and matchedDisabledName
                  or (activeName ~= "" and activeName or (firstActiveName ~= "" and firstActiveName or tostring(grp.label or ("Group #" .. i))))
                local displayLevel = rowDisabledTarget and matchedDisabledLevel
                  or (activeName ~= "" and gemLevel or firstGemLevel)
                local dps, avgDmg, speed, manaCost = 0, 0, 0, 0
                local measuredSkill = displayActiveName
                if rowEnabled then
                  if matchedGem then
                    activateBestSubSkillForGroup(i, matchedGem)
                  else
                    activateBestSubSkillForGroup(i)
                  end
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
                  matchRank = rank,
                  socketGroupIndex = i,
                  enabled = rowEnabled,
                  activeSkill = displayActiveName,
                  measuredSkill = measuredSkill,
                  measuredWeaponSet = rowEnabled and tonumber(build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.weaponSet) or groupSet,
                  level = displayLevel,
                  supports = supports,
                  dps = dps,
                  averageDamage = avgDmg,
                  speed = speed,
                  manaCost = manaCost,
                })
              end
            end
          end
        end
      end
    end)
    restoreSkillSelectionState(savedSel)
    if qStr ~= "" and hasActiveMatch then
      local filtered = {}
      for _, row in ipairs(rows) do
        if (row.matchRank or 0) >= 2 then table.insert(filtered, row) end
      end
      rows = filtered
    end
    table.sort(rows, function(a, b)
      if (a.matchRank or 0) ~= (b.matchRank or 0) then return (a.matchRank or 0) > (b.matchRank or 0) end
      if a.dps ~= b.dps then return a.dps > b.dps end
      return a.averageDamage > b.averageDamage
    end)
    local total = #rows
    while #rows > limit do table.remove(rows) end
    for _, row in ipairs(rows) do
      row.matchRank = nil
      row.gems = _G.__coachSynergyState.module.groupGemRows(sgList[row.socketGroupIndex])
      row.weaponSets = _G.__coachSynergyState.module.projectWeaponSets(sgList[row.socketGroupIndex])
      local checked = {}
      for _, gem in ipairs(row.gems) do
        if gem.isSupport and available(gem, row.measuredWeaponSet) then checked[#checked + 1] = gem.name end
      end
      row.supports = row.enabled ~= false and checked or {}
    end
    return { ok = true, queryType = "skills", query = req.query or "", skills = rows, totalResults = total, truncated = #rows < total }
  elseif qType == "gems" then
    local results = {}
    for _, gd in pairs(build.data.gems) do
      local isSupp = isSupportGem(gd)
      if gd.grantedEffect and gd.name and (req.supportOnly ~= true or isSupp) and (req.activeOnly ~= true or not isSupp) then
        local tagList = {}
        for tag, isSet in pairs(gd.tags or {}) do
          if isSet then table.insert(tagList, tostring(tag)) end
        end
        table.sort(tagList)
        local description = tostring(gd.grantedEffect.description or "")
        local rank = matchRank(qStr, gd.name, table.concat(tagList, " ") .. " " .. description)
        if rank then
          local row = _G.__coachSynergyState.module.gemMetadata(gd, 1)
          row.rank, row.name, row.isSupport = rank, gd.name, isSupp
          row.tier, row.lineage = num(gd.Tier, 0), isSupp and isLineageSupport(gd) or false
          table.insert(results, row)
        end
      end
    end
    return { ok = true, queryType = "gems", query = req.query or "", matchCount = #results, results = takeBestMatches(results, limit) }
  elseif qType == "nodes" then
    local spec = build.spec
    -- An anointed passive is active, but nothing on the tree connects to it.
    local active = {}
    for id in pairs(spec.allocNodes) do active[id] = true end
    spec:SetGrantedPassiveNodes()
    local results = {}
    local typeOrder = { Keystone = 1, Notable = 2 }
    for id, node in pairs(spec.nodes) do
      local isAlloc = active[id] == true
      if node.dn and (req.allocatedOnly == true or qStr ~= "" or node.type == "Notable" or node.type == "Keystone" or node.ascendancyName)
        and (req.allocatedOnly ~= true or isAlloc) and (req.unallocatedOnly ~= true or not isAlloc) then
        local stats = {}
        for i, line in ipairs(node.sd or {}) do stats[i] = tostring(line) end
        local name, nodeType = tostring(node.dn), node.ascendancyName and "Ascendancy:" .. tostring(node.ascendancyName) or tostring(node.type or "Normal")
        local rank = matchRank(qStr, name, table.concat(stats, " "))
        if rank then
          local pathDist = isAlloc and 0 or num(node.pathDist, 1000)
          table.insert(results, {
            -- A notable that has the text is worth more than a small passive with a part of it in its name.
            rank = rank == 3 and 3 or 0,
            order = string.format("%d%04d", typeOrder[nodeType] or 3, pathDist),
            id = tostring(node.id or id), name = name,
            type = nodeType,
            allocated = isAlloc,
            pathDist = pathDist < 1000 and pathDist or nil,
            stats = stats,
          })
        end
      end
    end
    local total = #results
    local selected = takeBestMatches(results, limit, req.allocatedOnly == true)
    return { ok = true, queryType = "nodes", query = req.query or "", matchCount = total,
      totalResults = total, truncated = #selected < total, results = selected }
  elseif qType == "uniques" then
    local results = {}
    for category, list in pairs(build.data.uniques) do
      for _, raw in ipairs(list) do
        local item = raw:lower():find(qStr, 1, true) and new("Item"):Item(raw, "UNIQUE", true)
        if item and item.base then
          -- Only what the item has today: PoB2 also keeps the modifiers it had in earlier versions of the game.
          local lines = {}
          for _, modLines in ipairs({ item.enchantModLines, item.runeModLines, item.implicitModLines, item.explicitModLines }) do
            for _, modLine in ipairs(modLines) do
              if item:CheckModLineVariant(modLine) then table.insert(lines, (modLine.line:gsub("%s*\n%s*", " "))) end
            end
          end
          local variants = 0
          for _, variant in ipairs(item.variantList or {}) do
            if not variant:find("Current") and not variant:find("Pre %d") and not variant:find("^%d+%.%d") then variants = variants + 1 end
          end
          local summary = table.concat(lines, " | ")
          table.insert(results, {
            rank = matchRank(qStr, item.title, item.baseName .. " " .. summary) or 0,
            category = tostring(category),
            name = item.title,
            base = item.baseName,
            summary = variants > 1 and string.format("one of %d variants: %s", variants, summary) or summary,
          })
        end
      end
    end
    return { ok = true, queryType = "uniques", query = req.query or "", matchCount = #results, results = takeBestMatches(results, limit) }
  else
    local savedWeaponSet, switched = nil, false
    local reqWeaponSet = tonumber(req.weaponSet)
    local activeWeaponSet = (build.itemsTab and build.itemsTab.activeItemSet and tonumber(build.itemsTab.activeItemSet.weaponSet))
      or (build.calcsTab and build.calcsTab.mainEnv and tonumber(build.calcsTab.mainEnv.weaponSet))
      or 1
    local weaponSetCount = (build.itemsTab and build.itemsTab.GetWeaponSetCount and build.calcsTab and build.calcsTab.mainEnv and build.itemsTab:GetWeaponSetCount(build.calcsTab.mainEnv.modDB)) or 2
    local weaponSetApplied = nil
    local effectiveWeaponSet = nil
    if reqWeaponSet == 1 or reqWeaponSet == 2 or reqWeaponSet == 3 then
      if reqWeaponSet <= weaponSetCount and build.itemsTab and build.itemsTab.activeItemSet then
        weaponSetApplied = true
        effectiveWeaponSet = reqWeaponSet
        if build.itemsTab.activeItemSet.weaponSet ~= reqWeaponSet then
          savedWeaponSet, switched = build.itemsTab.activeItemSet.weaponSet, true
          build.itemsTab.activeItemSet.weaponSet = reqWeaponSet
          activeWeaponSet = reqWeaponSet
          if not pcall(rebuildCalcs) then
            build.itemsTab.activeItemSet.weaponSet = savedWeaponSet
            pcall(rebuildCalcs)
            return { ok = false, error = "Path of Building 2 could not measure the requested weapon set." }
          end
        end
      else
        weaponSetApplied = false
        effectiveWeaponSet = activeWeaponSet
      end
    end
    local okStats, stats, measuredSkill, matchedTrigger = pcall(function()
      local outStats, outMeasured, outTrigger
      if exact and exact ~= "" then
        local skill
        outStats, skill = exactQuerySkill(exact, selection, effectiveWeaponSet)
        if not skill and selection and selection.indices and not selection.names then
          local hasExplicitSetFilter = effectiveWeaponSet ~= nil
          if not hasExplicitSetFilter then
            outStats, skill = exactQuerySkill(exact, nil, nil)
          end
        end
        if not skill then return nil, "Requested skill is not enabled in this build" end
        outMeasured = skill.measuredSkill
        outTrigger = skill.matchedTrigger
      else
        local targetGroups, leftOut, named = resolveTargetSkillGroups(req.selectedSkillGroups)
        if weaponSetApplied == false and effectiveWeaponSet ~= nil and #targetGroups > 0 then
          local compatible, compatibleNamed = {}, {}
          for pos, gIdx in ipairs(targetGroups) do
            local grp = build.skillsTab and build.skillsTab.socketGroupList and build.skillsTab.socketGroupList[gIdx]
            if grp and groupAllowsWeaponSet(grp, effectiveWeaponSet) then
              table.insert(compatible, gIdx)
              table.insert(compatibleNamed, named and named[pos] or false)
            end
          end
          if #compatible > 0 then
            targetGroups = compatible
            if named then named = compatibleNamed end
          else
            local fallback = {}
            for i, grp in ipairs(build.skillsTab and build.skillsTab.socketGroupList or {}) do
              if grp and grp.enabled ~= false and hasActiveGem(grp) and groupAllowsWeaponSet(grp, effectiveWeaponSet) then
                table.insert(fallback, i)
                break
              end
            end
            if #fallback > 0 then targetGroups, named = fallback, nil end
          end
        end
        if #targetGroups == 0 and #leftOut > 0 then return nil, table.concat(leftOut, "; ") .. "." end
        outStats = buildScenarioStatsWithPerSkill(targetGroups, named)
      end
      return outStats, outMeasured, outTrigger
    end)
    if switched then
      build.itemsTab.activeItemSet.weaponSet = savedWeaponSet
      if not pcall(rebuildCalcs) then
        return { ok = false, error = "Path of Building 2 could not restore the original weapon set." }
      end
    end
    if not okStats then error(stats, 0) end
    if stats == nil then return { ok = false, error = measuredSkill or "Requested skill is not enabled in this build" } end
    if weaponSetApplied == true and tonumber(stats.weaponSet) ~= reqWeaponSet then
      return { ok = false, error = "Path of Building 2 did not measure the requested weapon set." }
    end
    local equipped = {}
    for slotName, slotObj in pairs(build.itemsTab.slots) do
      local item = build.itemsTab.items[slotObj.selItemId]
      if item then equipped[slotName] = tostring(item.name or item.baseName or "Item") end
    end
    return {
      ok = true,
      queryType = "stats",
      -- Use the same validated level input as the simulation. Missing live
      -- input is not an observation of the player's current level.
      calculatedFor = { level = tonumber(req.liveCharLevel or req.liveCharacterLevel or req.characterLevelOverride) },
      stats = stats, flasks = _G.__coachSynergyState.module.flaskRows(build),
      defense = stats and stats.defense or extractDefenseDimensions(build.calcsTab.mainOutput),
      coachFixes = copyCoachFixes(),
      measuredSkill = measuredSkill,
      matchedTrigger = matchedTrigger,
      equipped = equipped,
      activeWeaponSet = activeWeaponSet,
      requestedWeaponSet = reqWeaponSet,
      scenarioNote = weaponSetApplied == false and ("Weapon Set " .. reqWeaponSet .. " is unavailable on this build.") or nil,
      measuredWeaponSet = tonumber(stats.weaponSet),
      weaponSetCount = weaponSetCount,
      weaponSetApplied = weaponSetApplied,
    }
  end
end

local function stripMarkupBraces(s)
  return (tostring(s or ""):gsub("[{}]", ""))
end

-- The place in a .build file for a slot name of the app or an AI, such as "Main Hand" or "Life Flask". Nil if there is none.
local function buildFileSlot(slotRaw)
  local slotMap = data.buildFileInventorySlotMap
  local s = trimmed(slotRaw):lower()
  for slotName, place in pairs(slotMap) do
    if slotName:lower() == s then return place end
  end
  local function has(...)
    for _, word in ipairs({ ... }) do
      if s:find(word) then return true end
    end
    return false
  end
  local number, weaponSet = readSlotName(slotRaw)
  if has("helm") then return slotMap["Helmet"] end
  if has("body", "chest", "armour") then return slotMap["Body Armour"] end
  if has("glove") then return slotMap["Gloves"] end
  if has("boot") then return slotMap["Boots"] end
  if has("amulet") then return slotMap["Amulet"] end
  if has("belt") then return slotMap["Belt"] end
  if has("charm") then return slotMap["Charm " .. (number or 1)] end
  if has("flask") then return slotMap["Flask " .. (has("mana") and 2 or has("life") and 1 or number or 1)] end
  if has("ring") then return slotMap["Ring " .. (number or 1)] end
  if number == 2 or has("shield", "buckler", "quiver", "focus") then return slotMap[weaponSetSlotName("Weapon 2", weaponSet or 1)] end
  if has("weapon", "main.?hand", "bow", "spear", "staff", "wand", "mace", "sword", "axe", "sceptre", "flail", "dagger", "claw", "talisman") then
    return slotMap[weaponSetSlotName("Weapon 1", weaponSet or 1)]
  end
  return nil
end

-- The rows the player ticked, each with its name.
local function tickedRows(list)
  local rows = {}
  for i, entry in ipairs(type(list) == "table" and list or {}) do
    rows[i] = type(entry) == "table" and entry or { name = entry }
    rows[i].name = trimmed(rows[i].name)
  end
  return rows
end

local function exportPoe2BuildPayload(req)
  local okExp, expMod = pcall(require, "Modules/BuildExportPoE2")
  if not okExp or type(expMod) ~= "table" or type(expMod.BuildTable) ~= "function" then
    return { ok = false, error = "PoB2 BuildExportPoE2 module is unavailable in this PoB2 installation." }
  end
  local notAdded = {}
  local function leaveOut(name, reason) table.insert(notAdded, { name = name, reason = reason }) end

  -- PoB2's exporter stops at a gem it does not know.
  local sgList = build.skillsTab.socketGroupList
  local allGems = {}
  for _, grp in ipairs(sgList) do
    local known = {}
    for _, gem in ipairs(grp.gemList) do
      if gem.gemData then
        table.insert(known, gem)
      elseif not grp.source and grp.enabled ~= false and gem.enabled ~= false then
        leaveOut(trimmed(gem.nameSpec) ~= "" and gem.nameSpec or "A gem", "Path of Building 2 does not know this gem.")
      end
    end
    allGems[grp], grp.gemList = grp.gemList, known
  end

  local spec = build.spec
  -- PoB2 counts an anointed passive as part of the tree. In the game it is on the amulet.
  spec:SetGrantedPassiveNodes()
  local specIdx = build.treeTab.activeSpec
  local okTbl, baseObj = pcall(expMod.BuildTable, build, {
    name = tostring(req.buildName or currentCharName or "PoE2 Companion Build"),
    author = "PoE2 Companion",
    description = "Generated by PoE2 Companion using Path of Building 2 calculations.",
    useGeneratedItemText = true,
  }, { specIndex = specIdx, skillSetId = build.skillsTab.activeSkillSetId, itemSetId = build.itemsTab.activeItemSetId })
  if not okTbl or type(baseObj) ~= "table" then
    error("PoB2 BuildExportPoE2 failed: " .. tostring(baseObj), 0)
  end

  -- Stock export replaces the entire item description with a slot note.
  -- Preserve the equipped unique independently of player-authored text.
  local helmSlot = build.itemsTab.activeItemSet.Helmet
  local helm = helmSlot and build.itemsTab.items[helmSlot.selItemId]
  if helm and (helm.rarity == "UNIQUE" or helm.rarity == "RELIC") then
    for _, slot in ipairs(baseObj.inventory_slots or {}) do
      if slot.inventory_id == "Helm1" then
        slot.unique_name = helm.title
        if helm.title == "Solus Ipse" and helmSlot.note and helmSlot.note ~= "" then
          slot.additional_text = expMod.ItemAdditionalText(helm) .. "\n" .. helmSlot.note
        end
      end
    end
  end

  -- Ask PoB2's exporter itself what each socket group becomes in the file. It leaves out disabled and empty groups
  -- and takes a group's MAIN skill, which is not always its first gem, so counting the groups here would drift.
  local function exportedSkillId(grp)
    local sets = build.skillsTab.skillSets
    sets.companionSingleGroup = { socketGroupList = { grp } }
    local okOne, one = pcall(expMod.BuildTable, build, { name = "group" }, { skillSetId = "companionSingleGroup" })
    sets.companionSingleGroup = nil
    local entry = okOne and type(one) == "table" and type(one.skills) == "table" and one.skills[1]
    return type(entry) == "table" and tostring(entry.id or "") or ""
  end

  local exportedByGroup = {} -- group number -> skill id, and which of the entries with that id it is
  local groupByName = {}
  local function rememberName(name, grpIdx)
    local key = tostring(name or ""):lower()
    if key ~= "" and not groupByName[key] then groupByName[key] = grpIdx end
  end
  -- The .build importer sockets every support_skills entry, including active
  -- spells inside a trigger. The stock exporter emits only support gems there.
  local function activeGemText(gem)
    if gem.note and gem.note ~= "" then return gem.note end
    if num(gem.level, 0) <= 0 then return nil end
    return "Level " .. gem.level .. (num(gem.quality, 0) > 0 and ", " .. gem.quality .. "% Quality" or "")
  end
  local function includeTriggeredGems(entry, grp)
    local trigger = triggerOf(grp)
    if not trigger or not trigger.gemData.gameId then return end
    entry.id, entry.additional_text = trigger.gemData.gameId, activeGemText(trigger)
    local sockets, children = {}, {}
    for _, gem in ipairs(grp.gemList) do
      if gem ~= trigger and not isSupportGem(gem.gemData) and gem.gemData.gameId then
        if gem.enabled == false then
          -- Stock ImportSkills enables every socket. Keep alternates in the
          -- trigger's notes so importing the plan cannot switch them on.
          entry.additional_text = (entry.additional_text or "") .. "\nSwitched off: " .. gemInstanceName(gem)
            .. " (" .. (activeGemText(gem) or "") .. ")"
        else
          table.insert(children, gem.gemData.gameId)
          table.insert(sockets, { id = gem.gemData.gameId, additional_text = activeGemText(gem) })
        end
      end
    end
    if #sockets > 0 then
      table.sort(children)
      for _, support in ipairs(entry.support_skills or {}) do table.insert(sockets, support) end
      entry.support_skills = sockets
    end
    return #children > 0 and children or { "__no_active_spells__" }
  end
  local entriesPerId, exportedCount = {}, 0
  for grpIdx, grp in ipairs(sgList) do
    local gid = exportedSkillId(grp)
    if gid ~= "" then
      exportedCount = exportedCount + 1
      local entry = baseObj.skills[exportedCount]
      local children
      if entry and entry.id == gid then
        children = includeTriggeredGems(entry, grp)
        gid = entry.id
      end
      local key = gid .. ":" .. table.concat(children or {}, ":")
      entriesPerId[key] = (entriesPerId[key] or 0) + 1
      local socketIds = {}
      for _, socket in ipairs(entry and entry.support_skills or {}) do
        table.insert(socketIds, type(socket) == "table" and socket.id or socket)
      end
      exportedByGroup[grpIdx] = { group = grp, id = gid, children = children, occurrence = entriesPerId[key], socketIds = socketIds }
      local fullLabel, shortLabel = formatGroupSkillLabels(grp, num(grp.mainActiveSkill, 1))
      rememberName(fullLabel, grpIdx)
      rememberName(shortLabel, grpIdx)
      rememberName(grp.label, grpIdx)
    end
  end
  for grpIdx, grp in ipairs(sgList) do
    if exportedByGroup[grpIdx] then
      local activeNames = {}
      for _, g in ipairs(grp.gemList) do
        if g.enabled ~= false and not isSupportGem(g.gemData) then
          local gname = tostring(g.nameSpec or g.gemData.name or "")
          rememberName(gname, grpIdx)
          if gname ~= "" then table.insert(activeNames, gname) end
        end
      end
      if #activeNames >= 2 then
        rememberName(activeNames[1] .. " -> " .. activeNames[2], grpIdx)
        rememberName(activeNames[1] .. " → " .. activeNames[2], grpIdx)
      end
    end
  end
  local mainEntry = exportedByGroup[tonumber(build.mainSocketGroup) or 1]
  for grp, gemList in pairs(allGems) do grp.gemList = gemList end

  -- Ticked passives are given back and taken on the tree itself: so what only hangs on an old one leaves the file with it, and
  -- the way to a new one is in it as well.
  local respecRows, passiveRows, ascendancyRows = tickedRows(req.selectedRespecs), tickedRows(req.selectedPassives), tickedRows(req.selectedAscendancy)
  if #respecRows + #passiveRows + #ascendancyRows > 0 then buildChanged = true end
  local remote = {}
  local function hasSocket()
    for _, node in pairs(spec.allocNodes) do
      if node.isJewelSocket or node.type == "Socket" then return true end
    end
  end
  if buildChanged and type(req.destinationTree) == "table" then
    -- A .build stores the socket and passives but not the jewel roll. The loaded character's jewels
    -- must never unlock paths in another file.
    spec.jewels = {}
    local unknown, disconnected, hasAscendancy = expMod.ImportTree(spec, req.destinationTree)
    if trimmed(req.destinationTree.ascendancy) ~= "" and not hasAscendancy then
      return { ok = false, error = "Path of Building 2 does not recognise the file's Ascendancy." }
    end
    if disconnected > 0 and hasSocket() then
      -- From Nothing permits remote passives in one small keystone radius. Keep these entries in
      -- the file without making them starting points for any new path.
      for _, entry in ipairs(req.destinationTree.passives) do
        local id = spec.tree.nodeIdByStringId[type(entry) == "string" and entry or entry.id]
        local node = spec.nodes[id]
        if node and not spec.allocNodes[id] and not node.ascendancyName and node.type ~= "Socket" then remote[id] = true end
      end
      for _, key in pairs(spec.tree.keystoneMap) do
        local radius = key.nodesInRadius and key.nodesInRadius[1]
        local covered = 0
        for id in pairs(remote) do
          if radius and radius[id] then covered = covered + 1 end
        end
        if covered == disconnected then disconnected = 0 break end
      end
    end
    if #unknown > 0 or disconnected > 0 then
      return { ok = false, error = "Path of Building 2 could not connect every passive in the selected file. Check its tree before merging." }
    end
  end
  local hadBefore = {}
  for id in pairs(spec.allocNodes) do hadBefore[id] = true end
  for id in pairs(remote) do hadBefore[id] = true end
  local function isAllocated(node) return spec.allocNodes[node.id] ~= nil end
  -- By its number, else by its exact name.
  local function findTicked(row)
    local node = spec.nodes[tonumber(row.nodeId or row.id) or 0]
    if not node then
      local found, isExact = findTreeNode(row.name, function() return true end, function(n) return n.pathDist or 1000 end)
      node = isExact and found or nil
    end
    return node and node.stringId and node or nil
  end

  local respecs = {}
  for _, row in ipairs(respecRows) do
    local node = findTicked(row)
    if node and remote[node.id] then
      remote[node.id] = nil
      table.insert(respecs, { name = row.name, node = node, gone = { node } })
    elseif node and isAllocated(node) then
      table.insert(respecs, { name = row.name, node = node, gone = { unpack(node.depends) } })
      spec:DeallocNode(node)
    elseif not node or not hadBefore[node.id] then
      leaveOut(row.name, "It is not allocated on your tree.")
    end
  end

  local textOf, wayTo = {}, {}
  local function takePassives(rows, label)
    for _, row in ipairs(rows) do
      local node = findTicked(row)
      if not node then
        leaveOut(row.name, "Path of Building 2 does not know this passive.")
      elseif remote[node.id] or hadBefore[node.id] and isAllocated(node) then
        leaveOut(row.name, "You already have it.")
      else
        local saved = node.ascendancyName and spec:CreateUndoState()
        local isTaken, option = allocPassive(node, row.name, build.calcsTab.mainEnv.weaponSet)
        local _, used = spec:CountAllocNodes()
        if saved and used > ASCENDANCY_POINTS then
          spec:RestoreUndoState(saved)
          leaveOut(row.name, "This would use more than eight Ascendancy points.")
        else
          for id in pairs(spec.allocNodes) do wayTo[id] = wayTo[id] or row.name end
          if isTaken then
            local note = trimmed(row.note)
            textOf[node.id] = stripMarkupBraces(label .. (note ~= "" and ": " .. note or "") .. (option and "\nChoose " .. option or ""))
          else
            leaveOut(row.name, "It cannot be reached from your tree.")
          end
        end
      end
    end
  end
  takePassives(passiveRows, "PoE2 Companion Recommended Passive")
  takePassives(ascendancyRows, "PoE2 Companion Recommended Ascendancy")

  -- Validate the combined destination with PoB2 after path additions. A formerly remote
  -- passive can now be connected without any socket, including through other remote nodes.
  if next(remote) and not hasSocket() then
    local final = expMod.BuildTable(build, {}, { specIndex = specIdx })
    for id in pairs(remote) do
      if not spec.allocNodes[id] then table.insert(final.passives, { id = spec.nodes[id].stringId }) end
    end
    local unknown, disconnected = expMod.ImportTree(spec, final)
    if #unknown == 0 and disconnected == 0 then remote = {} end
  end
  if next(remote) and not hasSocket() then
    return { ok = false, error = "This respec removes the jewel socket needed for the file's unconnected passives." }
  end
  local addedPassives, removedPassives, ascendancyIds = {}, {}, {}
  for id, node in pairs(spec.allocNodes) do
    if not hadBefore[id] and node.stringId then
      if node.ascendancyName then table.insert(ascendancyIds, node.stringId) end
      local weaponSet = num(node.allocMode, 0)
      if weaponSet < 0 or weaponSet > 2 or weaponSet ~= math.floor(weaponSet) then
        return { ok = false, error = "This export format cannot represent one of the weapon sets." }
      end
      table.insert(addedPassives, {
        id = node.stringId,
        name = textOf[id] and node.dn or nil,
        weapon_set = weaponSet,
        additional_text = textOf[id] or wayTo[id] and stripMarkupBraces("PoE2 Companion: On the Way to " .. wayTo[id]) or nil,
      })
    end
  end
  table.sort(addedPassives, function(a, b) return a.id < b.id end)
  for _, respec in ipairs(respecs) do
    local ids = {}
    for _, node in ipairs(respec.gone) do
      if node.stringId and not isAllocated(node) then table.insert(ids, node.stringId) end
    end
    if isAllocated(respec.node) then leaveOut(respec.name, "Another passive you ticked needs it.") end
    if #ids > 0 then table.insert(removedPassives, { name = respec.name, ids = ids }) end
  end
  -- Who has no ascendancy yet gets the one of the ticked passives.
  local treeAscendancy = buildChanged and expMod.BuildTable(build, {}, { specIndex = specIdx }).ascendancy or baseObj.ascendancy
  local ascendancyId = #ascendancyIds > 0 and treeAscendancy or nil

  -- An active skill can have the name of a support gem, such as Unleash.
  local supportByName = {}
  for _, g in pairs(build.data.gems) do
    if isSupportGem(g) and g.name and g.gameId then supportByName[g.name:lower()] = g end
  end
  -- What a support takes the place of: any other of its family, else the one the ticked swap names.
  local function idsToReplace(g, replacedName)
    local ids = {}
    for _, other in pairs(supportByName) do
      if other ~= g and isSameFamily(g.grantedEffect, other.grantedEffect) then table.insert(ids, other.gameId) end
    end
    table.sort(ids)
    local replaced = supportByName[trimmed(replacedName):lower()]
    if replaced then table.insert(ids, replaced.gameId) end
    return #ids > 0 and ids or nil
  end

  local addedSupports, skippedSupports = {}, {}
  local plannedUses, plannedLineage = {}, {}
  local supportChildren, supportCompatibility = {}, {}
  for _, row in ipairs(tickedRows(req.selectedSupports)) do
    local note = tostring(row.note or "")
    local targetGroupIdx = tonumber(row.targetSkillGroupIndex or row.socketGroupIndex)
    local targetSkillName = tostring(row.targetSkill or "")
    -- An explicitly chosen skill is used or the support is reported as skipped, never moved to the main skill.
    local target = mainEntry
    if targetGroupIdx ~= nil then
      target = exportedByGroup[targetGroupIdx]
    elseif targetSkillName ~= "" then
      target = exportedByGroup[groupByName[targetSkillName:lower()] or 0]
    end
    local g = supportByName[row.name:lower()]
    local limit = lineageLimit(g)
    local replaces = g and idsToReplace(g, row.replaces)
    local sockets = target and target.socketIds
    local replaceAt
    for _, id in ipairs(replaces or {}) do
      replaceAt = isValueInTable(sockets or {}, id)
      if replaceAt then break end
    end
    -- For merges only the destination knows which sockets and copies are free.
    local placing = not req.destinationTree and g and sockets and not isValueInTable(sockets, g.gameId)
      and (replaceAt or #sockets < MAX_SUPPORTS)
    if g and target and not canSupportGroup(g, target.group, target.id) then
      table.insert(skippedSupports, { name = row.name, targetSkill = targetSkillName, reason = "This support does not work with the selected skill." })
    elseif g and target then
      if placing then
        local released = sockets[replaceAt]
        if released then plannedUses[released] = (plannedUses[released] or 0) - 1 end
        sockets[replaceAt or #sockets + 1] = g.gameId
        plannedUses[g.gameId] = (plannedUses[g.gameId] or 0) + 1
        if limit then
          table.insert(plannedLineage, { index = #addedSupports + 1, gem = g, released = released, limit = limit })
        end
      end
      -- Record which effects PoB actually allows, so a partial trigger match
      -- cannot borrow compatibility from a spell absent in the destination.
      local compatible
      if target.children then
        compatible = {}
        -- The destination may socket different spells. Ask PoB about every
        -- active gem, then include the source's calculated effects below.
        for _, candidate in pairs(build.data.gems) do
          local effect = candidate.grantedEffect
          if candidate.gameId and not isSupportGem(candidate) and effect and effect.skillTypes then
            local skill = { activeEffect = { grantedEffect = effect, gemData = candidate },
              skillTypes = effect.skillTypes, minionSkillTypes = effect.minionSkillTypes, actor = build.calcsTab.mainEnv.player }
            if calcLib.canGrantedEffectSupportActiveSkill(g.grantedEffect, skill) then compatible[candidate.gameId] = true end
          end
        end
        for _, skill in ipairs(target.group.displaySkillList or {}) do
          local source = skill.activeEffect.srcInstance
          local id = source and source.gemData and source.gemData.gameId
          if id and calcLib.canGrantedEffectSupportActiveSkill(g.grantedEffect, skill) then compatible[id] = true end
        end
      end
      table.insert(supportChildren, target.children or "")
      table.insert(supportCompatibility, compatible or false)
      table.insert(addedSupports, {
        lineage_limit = limit,
        id = g.gameId,
        name = row.name,
        target_skill_id = target.id,
        target_skill_name = targetSkillName ~= "" and targetSkillName or nil,
        target_skill_group_index = targetGroupIdx or nil,
        target_skill_occurrence = target.occurrence,
        replaces_ids = replaces,
        additional_text = stripMarkupBraces(note ~= "" and ("PoE2 Companion: " .. note) or "PoE2 Companion Recommended Support"),
      })
    else
      table.insert(skippedSupports, {
        name = row.name,
        targetSkill = targetSkillName,
        reason = g and "That skill is switched off or no longer in this build."
          or "Path of Building 2 does not know this support gem.",
      })
    end
  end

  -- A new plan, like a merge, can transfer an existing copy. Account for
  -- every release before deciding which of the requested copies fit.
  local rejected = {}
  local i = #plannedLineage
  while i > 0 do
    local edit = plannedLineage[i]
    local id = edit.gem.gameId
    if lineageUses(edit.gem) + plannedUses[id] > edit.limit then
      local row = addedSupports[edit.index]
      table.insert(skippedSupports, { name = row.name, targetSkill = row.target_skill_name or "", reason = "Lineage support limit: " .. edit.limit })
      rejected[edit.index] = true
      plannedUses[id] = plannedUses[id] - 1
      if edit.released then plannedUses[edit.released] = plannedUses[edit.released] + 1 end
      table.remove(plannedLineage, i)
      i = #plannedLineage
    else
      i = i - 1
    end
  end
  for index = #addedSupports, 1, -1 do
    if rejected[index] then
      table.remove(addedSupports, index)
      table.remove(supportChildren, index)
      table.remove(supportCompatibility, index)
    end
  end

  -- Selected gear upgrades become notes on their slots.
  local addedItems = {}
  for _, it in ipairs(tickedRows(req.selectedItems)) do
    local title = stripMarkupBraces(it.title or (it.name ~= "" and it.name) or "Recommended Upgrade")
    local slot = trimmed(it.slot)
    local place = buildFileSlot(slot)
    if place then
      local note = stripMarkupBraces(it.note)
      table.insert(addedItems, {
        name = title,
        inventory_id = place.id,
        slot_x = place.slot_x or 0,
        additional_text = "PoE2 Companion Upgrade Target: " .. title .. (note ~= "" and ("\n" .. note) or ""),
      })
    elseif slot:lower():find("jewel") then
      leaveOut(title, "A .build file has no place for jewels.")
    else
      leaveOut(title, slot == "" and "It is not known which slot it is for." or "A .build file has no slot named " .. slot .. ".")
    end
  end

  local addedAnoints = {}
  local worn = readWornAnoints()
  local room = math.max(1, worn.capacity)
  for _, row in ipairs(tickedRows(req.selectedAnoints)) do
    local node = findTreeNode(row.name, function(n) return anointRecipe(n) ~= nil end, function() return 0 end)
    local isWorn = false
    for _, anoint in ipairs(worn) do isWorn = isWorn or isValueInTable(anoint.nodes, node) end
    if not node or tostring(node.dn):lower() ~= row.name:lower() then
      leaveOut(row.name, "Path of Building 2 does not know this anointment.")
    elseif isWorn then
      leaveOut(row.name, "Your amulet already has it.")
    elseif isAllocated(node) then
      leaveOut(row.name, "This passive is already on the tree.")
    elseif room == 0 then
      leaveOut(row.name, "An amulet has no room for another anointment.")
    else
      room = room - 1
      local place = data.buildFileInventorySlotMap["Amulet"]
      table.insert(addedAnoints, {
        name = row.name,
        inventory_id = place.id,
        slot_x = place.slot_x or 0,
        additional_text = "PoE2 Companion Anointment: " .. node.dn .. "\nEmotions: " .. table.concat(anointRecipe(node), ", ")
          .. (worn.problem and "\nNeeds another amulet: " .. worn.problem or ""),
      })
    end
  end

  return {
    ok = true,
    treeVersion = tostring(spec.treeVersion or "1_0"):gsub("_", "."),
    fullBuildObj = baseObj,
    mainSkillId = mainEntry and mainEntry.id or "",
    skippedSupports = skippedSupports,
    notAdded = notAdded,
    addedEntries = {
      ascendancy = ascendancyId,
      treeAscendancy = treeAscendancy,
      ascendancyIds = ascendancyIds,
      passives = addedPassives,
      removedPassives = removedPassives,
      supports = addedSupports,
      supportChildren = supportChildren,
      supportCompatibility = supportCompatibility,
      items = addedItems,
      anoints = addedAnoints,
    },
  }
end

emitJson({ ok = true, event = "ready", version = tostring(launch and launch.versionNumber or "unknown"), coachFixes = copyCoachFixes() })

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
        setRequestLiveLevel(req)
        if cmd == "PING" then
          return { ok = true, pong = true, hasBuild = (currentRawXml ~= nil) }
        elseif cmd == "LOAD_XML" then
          return loadBuildXml(req.xml, req.characterName, req)
        elseif cmd == "QUIT" then
          return { ok = true, quitting = true }
        end

        local opened = openRequestedBuild(req)
        if not opened.ok then return opened end
        if cmd == "COACH_SYNERGY_SCAN" then
          local startedAt = os.clock()
          local groups, unapplied, named = resolveTargetSkillGroups(req.selectedSkillGroups, true)
          if not req.socketGroupIndex and #groups == 0 and #unapplied > 0 then return { ok=false, error=table.concat(unapplied, "; ") } end
          local target = tonumber(req.socketGroupIndex) or groups[1]
          local exact
          for i, group in ipairs(groups) do if group == target then exact = named and named[i]; break end end
          local result = _G.__coachSynergyState.module.scan(_G.__coachSynergyState.pack, build, {
            startedAt=startedAt, slimMode=req.slimMode == true, socketGroupIndex=target, exactSkillInstance=exact,
            setupScenario=function()
              if req.farmingGoal or req.waystoneTier or req.campaignAct or req.liveCharLevel or req.resistancePenalty then
                local goal = tostring(req.farmingGoal or "balanced"):lower()
                applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
              end
              local set = tonumber(req.weaponSet)
              if set and set >= 1 and set <= 3 and build.itemsTab and build.itemsTab.activeItemSet then
                build.itemsTab.activeItemSet.weaponSet = set
                rebuildCalcs()
              end
              if calculationError then error("Synergy scenario recalculation failed") end
            end,
            saveSelection=saveSkillSelectionState,
            restoreSelection=function(state) restoreSkillSelectionState(state, true) end,
            rebuild=function() rebuildCalcs(); if calculationError then error("Synergy recalculation failed") end end,
            calculator=miscCalculatorForSelectedSkill,
            select=activateBestSubSkillForGroup,
          })
          if result.stateRestoreFailed then buildChanged = true end
          return result
        elseif cmd == "LAB_REPORT" then
          local savedSel = saveSkillSelectionState()
          local sgList = build.skillsTab and build.skillsTab.socketGroupList or {}
          local reqGroup = tonumber(req.socketGroupIndex)
          if req.socketGroupIndex ~= nil and (not reqGroup or not sgList[reqGroup]) then
            restoreSkillSelectionState(savedSel)
            return { ok = false, error = "Requested socketGroupIndex not found in loaded PoB2 build" }
          end
          local targetGroups, unapplied, named = resolveTargetSkillGroups(req.selectedSkillGroups, true)
          if #targetGroups == 0 and #unapplied > 0 then
            return { ok = false, error = table.concat(unapplied, "; ") .. "." }
          end
          local primaryGroup = (reqGroup and sgList[reqGroup] and hasActiveGem(sgList[reqGroup]))
            and reqGroup
            or (targetGroups[1] or num(build.mainSocketGroup, 1))
          if sgList[primaryGroup] and not hasActiveGem(sgList[primaryGroup]) then
            return { ok = false, error = "Path of Building 2 cannot calculate " .. describeSkillGroup(primaryGroup) .. "." }
          end
          local labPayload = nil
          local okLab, labErr = pcall(function()
            local goal = tostring(req.farmingGoal or "balanced"):lower()
            applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
            local primaryPos
            for pos, idx in ipairs(targetGroups) do
              if idx == primaryGroup then
                primaryPos = pos
                if named and named[pos] then break end
              end
            end
            local _, _, skillName = activateBestSubSkillForGroup(primaryGroup, named and named[primaryPos])
            local warnings = readPobWarnings()
            local mechanicProfile = buildMechanicProfile(build.calcsTab.mainOutput, req)
            local calcFunc, calcBase = miscCalculatorForSelectedSkill()
            local offeredSwitches = collectOfferedConfigSwitches()
            local supports = runSupportGemScan(calcFunc, calcBase, mechanicProfile)
            local treeData = runPassiveAndAnointScan(calcFunc, calcBase, req.focusTick or 4, req.includeAnoints ~= false, skillName, offeredSwitches)
            if treeData.anointProblem then
              local hasAmulet = build.itemsTab.slots["Amulet"].selItemId ~= 0
              table.insert(mechanicProfile.diagnostics, {
                code = "ANOINT_NOT_POSSIBLE",
                severity = "info",
                title = hasAmulet and "Your Current Amulet Cannot Be Anointed" or "No Amulet to Anoint",
                detail = hasAmulet and "You need another amulet for the anointments shown here, because " .. treeData.anointProblem .. "."
                  or "You need an amulet for the anointments shown here.",
              })
            end
            if treeData.bestWornAnoint then
              table.insert(mechanicProfile.diagnostics, {
                code = "ANOINT_ALREADY_BEST",
                severity = "info",
                title = "Keep Your Anointment " .. treeData.bestWornAnoint,
                detail = "No other anointment is better for " .. skillName .. " with your current focus, so none is listed.",
              })
            end
            local weights, jewelPriority = runStatWeights(calcFunc, calcBase, mechanicProfile)
            local outStats = extractOutput(calcBase)
            local activeGroupIdx = tonumber(build.mainSocketGroup) or primaryGroup

            -- Multi-skill rotation support scan (for 2nd-4th checked Main Damage Skills!)
            local additionalSkillSupports = {}
            for pos, gIdx in ipairs(targetGroups) do
              if gIdx ~= activeGroupIdx or (pos ~= primaryPos and named and named[pos]) then
                activateBestSubSkillForGroup(gIdx, named and named[pos])
                local subProf = buildMechanicProfile(build.calcsTab.mainOutput, req)
                local subCalc, subBase = miscCalculatorForSelectedSkill()
                local subSupps = runSupportGemScan(subCalc, subBase, subProf)
                if subSupps.mainSkill ~= "" then
                  subSupps.socketGroupIndex = gIdx
                  subSupps.mechanicProfile = subProf
                  table.insert(additionalSkillSupports, subSupps)
                end
              end
            end

            -- Also compute fresh multi-skill unbuffed/mapping/bossing snapshot for the Character Snapshot card!
            applyScenario("unbuffed", req)
            local unbuffedSnap = buildScenarioStatsWithPerSkill(targetGroups, named)
            applyScenario("mapping", req)
            local mappingSnap = buildScenarioStatsWithPerSkill(targetGroups, named)
            applyScenario("bossing", req)
            local bossingSnap = buildScenarioStatsWithPerSkill(targetGroups, named)
            -- Leave active scenario matching the user's requested farming goal (skip redundant rebuild when already bossing!).
            local wantScenario = (goal == "mapping" or goal == "mobs") and "mapping" or "bossing"
            if wantScenario ~= "bossing" then
              applyScenario(wantScenario, req)
            end

            local activeSkillComparisons = collectActiveSkillComparisons(activeGroupIdx, calcBase)
            local mainScore = extractSkillScore(calcBase)
            local mainSkillNoDamageWarning = (mainScore.rawDps <= 0 and mainScore.rawAvg <= 0)
              and ("Path of Building 2 reports 0 damage for \"" .. tostring(skillName ~= "" and skillName or describeSkillGroup(activeGroupIdx)) .. "\". Check if a utility, buff, or minion skill is selected as your main skill.")
              or nil

            labPayload = {
              ok = true,
              scenario = (goal == "mapping" or goal == "mobs") and "mapping" or "bossing",
              socketGroupIndex = activeGroupIdx,
              selectedSkillGroups = targetGroups,
              stats = outStats,
              defense = outStats.defense,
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
              explainedQuietPassives = treeData.explainedQuietPassives,
              bridgeNodes = treeData.bridgeNodes,
              allocatedPassives = treeData.allocatedPassives,
              ascendancyOrder = treeData.ascendancyOrder,
              anointments = treeData.anointments,
              statWeights = weights,
              jewelPriority = jewelPriority,
              activeSkillComparisons = activeSkillComparisons,
              offeredSwitches = offeredSwitches,
              mainSkillNoDamageWarning = mainSkillNoDamageWarning,
              coachFixes = copyCoachFixes(),
              manualBuffs = detectManualBuffs(),
              passiveTreeOutline = extractPassiveTreeOutline(),
              unapplied = unapplied,
              warnings = warnings,
            }
          end)

          -- UNCONDITIONAL restoration of original mainSocketGroup + active sub-skills + calcs even if an error occurred mid-scan!
          restoreSkillSelectionState(savedSel)

          if not okLab or not labPayload then
            return { ok = false, error = "PoB2 Lab scan failed: " .. tostring(labErr) }
          end
          return labPayload
        elseif cmd == "SIMULATE_ITEM" or cmd == "SIMULATE_BUNDLE" or cmd == "SIMULATE_WHATIF"
            or (cmd == "QUERY_POB" and req.queryType == "skills" and req.weaponSet ~= nil) then
          applyScenario(goalScenario(req), req)
          local simulate = cmd == "QUERY_POB" and queryPobData or cmd == "SIMULATE_ITEM" and simulateSingleItem
            or cmd == "SIMULATE_BUNDLE" and simulateBundle or simulateWhatIf
          local reqWeaponSet = tonumber(req.weaponSet)
          if req.weaponSet == nil then return simulate(req) end
          if reqWeaponSet ~= 1 and reqWeaponSet ~= 2 and reqWeaponSet ~= 3 then
            return { ok = false, weaponSetApplied = false, error = "Invalid weapon set." }
          end
          local tab = build.itemsTab
          local itemSet = tab and tab.activeItemSet
          local env = build.calcsTab and build.calcsTab.mainEnv
          local weaponSetCount = (tab and tab.GetWeaponSetCount and env and tab:GetWeaponSetCount(env.modDB)) or 2
          local savedWeaponSet = itemSet and itemSet.weaponSet
          local available = itemSet and reqWeaponSet <= weaponSetCount
          local switched = available and tonumber(savedWeaponSet) ~= reqWeaponSet
          -- Include the first rebuild in the protected operation. Read the
          -- measurement before restoring the original calculation environment.
          local ok, res = pcall(function()
            if switched then
              itemSet.weaponSet = reqWeaponSet
              rebuildCalcs()
            end
            local result = simulate(req)
            -- An inventory may contain skills locked to another set. Never
            -- present their calculations as evidence for the requested set.
            if cmd == "QUERY_POB" then
              for _, row in ipairs(result.skills or {}) do
                if tonumber(row.measuredWeaponSet) ~= reqWeaponSet then
                  return { ok = false, requestedWeaponSet = reqWeaponSet, weaponSetApplied = false,
                    measuredWeaponSet = row.measuredWeaponSet, error = "Skill weapon set mismatch." }
                end
              end
            end
            result.requestedWeaponSet = reqWeaponSet
            result.measuredWeaponSet = tonumber(result.measuredWeaponSet) or tonumber(result.after and result.after.weaponSet) or tonumber(result.weaponSet)
              or tonumber(build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.weaponSet)
            local beforeSet = tonumber(result.before and result.before.weaponSet)
            result.weaponSetApplied = available == true and result.measuredWeaponSet == reqWeaponSet
              and (not beforeSet or beforeSet == reqWeaponSet)
            if not available then
              result.scenarioNote = "Weapon Set " .. reqWeaponSet .. " is unavailable on this build."
            elseif not result.weaponSetApplied then
              result.scenarioNote = "Weapon set mismatch: requested Set " .. reqWeaponSet .. ", measured Set "
                .. tostring(result.measuredWeaponSet or "unknown") .. " (baseline Set " .. tostring(beforeSet or "unknown") .. ")."
            else
              result.scenarioNote = "Measured on Weapon Set " .. reqWeaponSet .. "."
            end
            return result
          end)
          if itemSet and (switched or itemSet.weaponSet ~= savedWeaponSet) then
            itemSet.weaponSet = savedWeaponSet
            local restored, err = pcall(rebuildCalcs)
            if not restored then error(err, 0) end
          end
          if not ok then error(res, 0) end
          return res
        elseif cmd == "QUERY_POB" then
          applyScenario(goalScenario(req), req)
          return queryPobData(req)
        elseif cmd == "EXPORT_POE2_BUILD" then
          return exportPoe2BuildPayload(req)
        else
          return { ok = false, error = "Unknown cmd: " .. cmd }
        end
      end)
      if not okRun then
        -- It may have stopped in the middle of a change.
        buildChanged = true
        emitJson({ ok = false, id = reqId, error = tostring(resp) })
      else
        resp.id = reqId
        emitJson(resp)
        if cmd == "QUIT" then break end
      end
    end
  end
end
