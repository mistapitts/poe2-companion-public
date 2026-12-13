-- PoE2 Companion Read-Only Headless Path of Building 2 Worker
-- Runs locally using the user's installed Path of Building Community (PoE2) LuaJIT runtime.
-- 100% read-only: never writes to PoB2's install folder, Settings.xml, or saved Builds/.

arg = {}
local pobDir = os.getenv("POE2_POB_DIR") or "."
local headlessDir = os.getenv("POE2_HEADLESS_DIR") or "."

package.path = pobDir .. "\\lua\\?.lua;" .. pobDir .. "\\lua\\?\\init.lua;" .. pobDir .. "\\?.lua;" .. package.path
package.cpath = pobDir .. "\\?.dll;" .. package.cpath

dofile(headlessDir .. "\\_SimpleGraphic.def.lua")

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

dofile("Launch.lua")
__mainObject__.continuousIntegrationMode = true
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
  if b <= 0.0001 then
    if a > 0.0001 then return 100.0 end
    return 0.0
  end
  return round1(((a - b) / b) * 100)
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
  local charLvl = num(build.characterLevel, 1)
  local _, autoResPen = inferCampaignActFromLevel(charLvl)
  local wt = tostring(opts.waystoneTier or "auto"):lower()
  local resPen = autoResPen
  if wt == "t1-5" or wt == "t6-10" or wt == "t11-15" or wt == "t16+" or wt == "pinnacle" then
    resPen = -60
  elseif opts.resistancePenalty ~= nil then
    resPen = num(opts.resistancePenalty, autoResPen)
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
    local bossType = (charLvl >= 66 or wt == "t11-15" or wt == "t16+" or wt == "pinnacle") and "Pinnacle" or "Boss"
    cfg.enemyIsBoss = bossType
    cfg.enemyLevel = math.max(inferEnemyLevel(wt, charLvl), bossType == "Pinnacle" and 82 or math.floor(charLvl))
    cfg.resistancePenalty = resPen
    -- Bossing: NEVER assume "killed recently" or rare mapping-only procs!
    cfg.conditionKilledRecently = false
    cfg.conditionUsingFlask = false
  end
  rebuildCalcs()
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
  if not xmlText or xmlText == "" then
    return { ok = false, error = "Empty PoB2 XML" }
  end
  if GlobalCache and GlobalCache.cachedData then
    pcall(wipeGlobalCache)
  end
  local nextCharName = name or "Exile"
  __mainObject__.main:SetMode("BUILD", false, nextCharName, xmlText, true)
  -- PoB2 needs 2 frames to finish Init -> load xmlSectionList (Skills/Items/Tree) -> BuildOutput!
  runCallback("OnFrame")
  runCallback("OnFrame")
  build = __mainObject__.main.modes["BUILD"]
  if not build or not build.calcsTab or not build.calcsTab.mainOutput then
    currentRawXml = nil
    return { ok = false, error = "PoB2 failed to initialize build state" }
  end
  -- Commit active state ONLY after PoB2 validates & computes the build cleanly!
  currentRawXml = xmlText
  currentCharName = nextCharName

  local rawUnbuffed = extractOutput(build.calcsTab.mainOutput)
  local charLvl = num(build.characterLevel, 1)
  local actGuess, actResPen = inferCampaignActFromLevel(charLvl)

  applyScenario("unbuffed", opts)
  local unbuffedActAdjusted = extractOutput(build.calcsTab.mainOutput)

  applyScenario("mapping", opts)
  local mappingStats = extractOutput(build.calcsTab.mainOutput)

  applyScenario("bossing", opts)
  local bossingStats = extractOutput(build.calcsTab.mainOutput)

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

  local mainSkillName = (grp.gemList[1].gemData and grp.gemList[1].gemData.name) or grp.gemList[1].nameSpec or "Main Skill"
  local equippedNames = {}
  local currentSupports = {}
  for i = 2, #grp.gemList do
    local g = grp.gemList[i]
    local gName = (g.gemData and g.gemData.name) or g.nameSpec or ""
    if gName ~= "" then
      equippedNames[gName:lower()] = true
      table.insert(currentSupports, gName)
    end
  end

  local baseDps = num(calcBase.CombinedDPS, num(calcBase.TotalDPS, num(calcBase.AverageDamage, 0)))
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
            local newDps = num(out.CombinedDPS, num(out.TotalDPS, num(out.AverageDamage, 0)))
            local dPct = pctDelta(baseDps, newDps)
            local tip = extractSupportTooltipInfo(gemData)
            local desc = tip.description
            local warnings, tags = analyzeSupportTraps(gName, desc, tip.statLines, calcBase, out, mechanicProfile)
            local entry = {
              name = gName,
              dpsDeltaPct = dPct,
              dpsAbs = round1(newDps - baseDps),
              manaCostDelta = round1(num(out.ManaCost, 0) - num(calcBase.ManaCost, 0)),
              lineage = isLineageSupport(gemData),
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

  return {
    mainSkill = mainSkillName,
    currentSupports = currentSupports,
    availableNow = takeTop(availableNow, 12),
    lineageSupports = takeTop(lineageSupports, 8),
    utilityOptions = takeTop(utilityOptions, 8),
    synergySupports = takeTop(synergySupports, 6),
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
          local newDps = num(out.CombinedDPS, num(out.TotalDPS, num(out.AverageDamage, 0)))
          local newEhp = num(out.TotalEHP, 0)
          local dPct = pctDelta(baseDps, newDps)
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
          local newDps = num(out.CombinedDPS, num(out.TotalDPS, num(out.AverageDamage, 0)))
          local newEhp = num(out.TotalEHP, 0)
          local lossDps = round1(-pctDelta(baseDps, newDps))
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
            local newDps = num(out.CombinedDPS, num(out.TotalDPS, num(out.AverageDamage, 0)))
            local newEhp = num(out.TotalEHP, 0)
            local dPct = pctDelta(baseDps, newDps)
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
          local newDps = num(out.CombinedDPS, num(out.TotalDPS, num(out.AverageDamage, 0)))
          local newEhp = num(out.TotalEHP, 0)
          local dPct = pctDelta(baseDps, newDps)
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
        local newDps = num(out.CombinedDPS, num(out.TotalDPS, num(out.AverageDamage, 0)))
        local newEhp = num(out.TotalEHP, 0)
        local dPct = pctDelta(baseDps, newDps)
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

local function simulateSingleItem(slotRaw, itemText)
  if not build or not build.calcsTab then return { ok = false, error = "No build loaded" } end
  if not itemText or itemText == "" then return { ok = false, error = "Empty item text" } end
  local okItem, itemObj = pcall(function() return new("Item"):Item(itemText) end)
  if not okItem or not itemObj or not itemObj.base then
    return { ok = false, error = "PoB2 could not parse item text" }
  end
  local slot = normalizeSlotName(slotRaw ~= "" and slotRaw or (itemObj.GetPrimarySlot and itemObj:GetPrimarySlot()) or "Weapon 1")
  local calcFunc, calcBase = build.calcsTab:GetMiscCalculator()
  local cOk, out = pcall(calcFunc, { repSlotName = slot, repItem = itemObj }, false, nil, false)
  if not cOk or not out then
    return { ok = false, error = "PoB2 simulation failed for slot " .. tostring(slot) }
  end
  local b = extractOutput(calcBase)
  local a = extractOutput(out)
  local warnings = {}
  if a.fireRes < 75 and a.fireRes < b.fireRes then table.insert(warnings, string.format("Fire Res drops %d%% → %d%%", b.fireRes, a.fireRes)) end
  if a.coldRes < 75 and a.coldRes < b.coldRes then table.insert(warnings, string.format("Cold Res drops %d%% → %d%%", b.coldRes, a.coldRes)) end
  if a.lightningRes < 75 and a.lightningRes < b.lightningRes then table.insert(warnings, string.format("Lightning Res drops %d%% → %d%%", b.lightningRes, a.lightningRes)) end
  if itemObj.requirements then
    if num(itemObj.requirements.str, 0) > a.str then table.insert(warnings, string.format("Short %d Strength", num(itemObj.requirements.str, 0) - a.str)) end
    if num(itemObj.requirements.dex, 0) > a.dex then table.insert(warnings, string.format("Short %d Dexterity", num(itemObj.requirements.dex, 0) - a.dex)) end
    if num(itemObj.requirements.int, 0) > a.int then table.insert(warnings, string.format("Short %d Intelligence", num(itemObj.requirements.int, 0) - a.int)) end
  end
  return {
    ok = true,
    slot = slot,
    itemName = itemObj.name or itemObj.baseName or "Simulated Item",
    dpsDeltaPct = pctDelta(b.combinedDps, a.combinedDps),
    ehpDeltaPct = pctDelta(b.totalEhp, a.totalEhp),
    lifeDelta = a.life - b.life,
    esDelta = a.energyShield - b.energyShield,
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

local function simulateBundle(itemsList)
  if not build or not build.itemsTab or not build.calcsTab then return { ok = false, error = "No build loaded" } end
  if type(itemsList) ~= "table" or #itemsList == 0 then return { ok = false, error = "Empty bundle" } end
  local before = extractOutput(build.calcsTab.mainOutput)
  local savedSlots = {}
  local addedIds = {}
  local simulatedSlots = {}

  local usedSlots = {}
  local okSim, after = pcall(function()
    for _, entry in ipairs(itemsList) do
      local okItem, itemObj = pcall(function() return new("Item"):Item(entry.itemText or "") end)
      if okItem and itemObj and itemObj.base then
        local slotName = normalizeSlotName(entry.slot or (itemObj.GetPrimarySlot and itemObj:GetPrimarySlot()) or "")
        if slotName == "Ring 1" and usedSlots["Ring 1"] and build.itemsTab.slots["Ring 2"] then
          slotName = "Ring 2"
        end
        local slotObj = build.itemsTab.slots and build.itemsTab.slots[slotName]
        if slotObj then
          usedSlots[slotName] = true
          if savedSlots[slotName] == nil then
            savedSlots[slotName] = slotObj.selItemId or 0
          end
          build.itemsTab:AddItem(itemObj, true)
          if itemObj.id then
            table.insert(addedIds, itemObj.id)
            slotObj:SetSelItemId(itemObj.id)
            table.insert(simulatedSlots, slotName)
          end
        end
      end
    end
    rebuildCalcs()
    return extractOutput(build.calcsTab.mainOutput)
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
    rebuildCalcs()
  end)

  if not okSim or type(after) ~= "table" then
    return { ok = false, error = "Bundle simulation failed: " .. tostring(after) }
  end

  local warnings = {}
  if after.fireRes < 75 and after.fireRes < before.fireRes then table.insert(warnings, string.format("Fire Res drops %d%% → %d%%", before.fireRes, after.fireRes)) end
  if after.coldRes < 75 and after.coldRes < before.coldRes then table.insert(warnings, string.format("Cold Res drops %d%% → %d%%", before.coldRes, after.coldRes)) end
  if after.lightningRes < 75 and after.lightningRes < before.lightningRes then table.insert(warnings, string.format("Lightning Res drops %d%% → %d%%", before.lightningRes, after.lightningRes)) end

  return {
    ok = true,
    slots = simulatedSlots,
    dpsDeltaPct = pctDelta(before.combinedDps, after.combinedDps),
    ehpDeltaPct = pctDelta(before.totalEhp, after.totalEhp),
    lifeDelta = after.life - before.life,
    esDelta = after.energyShield - before.energyShield,
    before = before,
    after = after,
    warnings = warnings,
  }
end

local function simulateWhatIf(req)
  if not build or not build.calcsTab then return { ok = false, error = "No build loaded" } end
  local ABSENT = {}
  local before = extractOutput(build.calcsTab.mainOutput)
  local notes = {}
  local savedCfg = {}
  local savedGemSlot = nil
  local savedGemPrev = nil
  local targetGrp = nil
  local cfg = build.configTab and build.configTab.input
  local out = nil
  local exportedXml = nil
  local exportErr = nil
  local needsFullReload = false

  local okSim, simErr = pcall(function()
    -- Optional type-checked PoB2 Config overrides (toggling charges, ailments, enemyDistance 0..150)
    if cfg and type(req.configOverrides) == "table" then
      local boolKeys = {
        useFrenzyCharges = true,
        usePowerCharges = true,
        useEnduranceCharges = true,
        conditionEnemyShocked = true,
        conditionEnemyFrozen = true,
        conditionEnemyIgnited = true,
        conditionEnemyArmourBroken = true,
      }
      local touchedCfg = false
      for k, v in pairs(req.configOverrides) do
        if boolKeys[k] then
          local bVal = (v == true or tostring(v):lower() == "true" or v == 1)
          savedCfg[k] = (cfg[k] == nil) and ABSENT or cfg[k]
          cfg[k] = bVal
          touchedCfg = true
          table.insert(notes, "Config " .. tostring(k) .. "=" .. tostring(bVal))
        elseif k == "enemyDistance" then
          local nVal = tonumber(v)
          if nVal then
            nVal = math.max(0, math.min(150, math.floor(nVal + 0.5)))
            savedCfg[k] = (cfg[k] == nil) and ABSENT or cfg[k]
            cfg[k] = nVal
            touchedCfg = true
            table.insert(notes, "Config enemyDistance=" .. tostring(nVal))
          end
        end
      end
      if touchedCfg then rebuildCalcs() end
    end

    -- Optional temporary support gem swap on main skill (for live Build Coach support what-if!)
    if req.addSupportName and req.addSupportName ~= "" and build.data and build.data.gems then
      local targetLower = tostring(req.addSupportName):lower()
      local matchedGem = nil
      for _, gd in pairs(build.data.gems) do
        if gd and gd.grantedEffect and gd.grantedEffect.support and tostring(gd.name or ""):lower() == targetLower then
          matchedGem = gd
          break
        end
      end
      targetGrp = findMainSocketGroup()
      if matchedGem and targetGrp and targetGrp.gemList then
        savedGemSlot = #targetGrp.gemList + 1
        if req.removeSupportName and req.removeSupportName ~= "" then
          local remLower = tostring(req.removeSupportName):lower()
          for idx = 2, #targetGrp.gemList do
            local gn = tostring((targetGrp.gemList[idx].gemData and targetGrp.gemList[idx].gemData.name) or targetGrp.gemList[idx].nameSpec or ""):lower()
            if gn == remLower then
              savedGemSlot = idx
              savedGemPrev = targetGrp.gemList[idx]
              break
            end
          end
        end
        targetGrp.gemList[savedGemSlot] = {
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
        table.insert(notes, savedGemPrev and ("Swap Support -> " .. matchedGem.name) or ("+Support: " .. matchedGem.name))
        rebuildCalcs()
      end
    end

    local calcFunc = build.calcsTab:GetMiscCalculator()
    local override = {}

    if type(req.addNodeNames) == "table" and #req.addNodeNames > 0 then
      override.addNodes = {}
      for _, targetName in ipairs(req.addNodeNames) do
        local tl = tostring(targetName):lower()
        for _, node in pairs(build.spec.nodes or {}) do
          if node.dn and node.dn:lower() == tl then
            if node.path then
              for _, pNode in ipairs(node.path) do
                override.addNodes[pNode] = true
              end
            end
            override.addNodes[node] = true
            table.insert(notes, "+Node: " .. node.dn .. (node.pathDist and (" (" .. tostring(node.pathDist) .. " pts)") or ""))
            break
          end
        end
      end
    end
    if type(req.removeNodeNames) == "table" and #req.removeNodeNames > 0 then
      override.removeNodes = {}
      for _, targetName in ipairs(req.removeNodeNames) do
        local tl = tostring(targetName):lower()
        for _, node in pairs(build.spec.nodes or {}) do
          if node.dn and node.dn:lower() == tl then
            override.removeNodes[node] = true
            table.insert(notes, "-Node: " .. node.dn)
            break
          end
        end
      end
    end

    if req.itemText and req.itemText ~= "" then
      local okItem, itemObj = pcall(function() return new("Item"):Item(req.itemText) end)
      if okItem and itemObj and itemObj.base then
        local slot = normalizeSlotName((req.slot and req.slot ~= "") and req.slot or (itemObj.GetPrimarySlot and itemObj:GetPrimarySlot()) or "Weapon 1")
        override.repSlotName = slot
        override.repItem = itemObj
        table.insert(notes, "Equip " .. slot .. ": " .. (itemObj.name or itemObj.baseName or "Item"))
      end
    end

    local cOk, resOut = pcall(calcFunc, override, false, nil, false)
    if cOk and resOut then
      out = extractOutput(resOut)
    end

    -- Serialize complete tested state BEFORE cleanup when exportXml is requested!
    if out and req.exportXml and currentRawXml and build.SaveDB then
      needsFullReload = true
      local okExp, expRes = pcall(function()
        if override.addNodes then
          for node in pairs(override.addNodes) do
            if node.path then
              for _, pNode in ipairs(node.path) do
                build.spec.allocNodes[pNode.id] = pNode
              end
            end
            build.spec.allocNodes[node.id] = node
          end
        end
        if override.removeNodes then
          for node in pairs(override.removeNodes) do
            build.spec.allocNodes[node.id] = nil
          end
        end
        if build.spec.BuildAllDependsAndPaths then
          build.spec:BuildAllDependsAndPaths()
        end
        return build:SaveDB("code")
      end)
      if okExp and type(expRes) == "string" and expRes:find("<PathOfBuilding") then
        exportedXml = expRes
      elseif not okExp then
        exportErr = tostring(expRes)
      end
    end
  end)

  -- UNCONDITIONAL cleanup: restore gem swap, config overrides (deleting originally-nil keys!), or reload XML!
  if needsFullReload and currentRawXml then
    pcall(loadBuildXml, currentRawXml, currentCharName, req)
  else
    pcall(function()
      if targetGrp and savedGemSlot then
        targetGrp.gemList[savedGemSlot] = savedGemPrev
      end
      if cfg then
        for k, prevV in pairs(savedCfg) do
          if prevV == ABSENT then cfg[k] = nil else cfg[k] = prevV end
        end
      end
      if (targetGrp and savedGemSlot) or next(savedCfg) ~= nil then
        rebuildCalcs()
      end
    end)
  end

  if not okSim or not out then
    return { ok = false, error = "PoB2 what-if calculation failed" .. (simErr and (": " .. tostring(simErr)) or "") }
  end

  return {
    ok = true,
    notes = notes,
    dpsDeltaPct = pctDelta(before.combinedDps, out.combinedDps),
    ehpDeltaPct = pctDelta(before.totalEhp, out.totalEhp),
    lifeDelta = out.life - before.life,
    esDelta = out.energyShield - before.energyShield,
    before = before,
    after = out,
    exportedXml = exportedXml,
    exportErr = exportErr,
  }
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
  -- Map ALL active skill names -> gameIds so multi-skill rotation builds attach each support to its exact skill!
  local mainSkillId = ""
  local skillIdByLower = {}
  if build.skillsTab and build.skillsTab.socketGroupList then
    local mainIdx = tonumber(build.mainSocketGroup) or 1
    for grpIdx, grp in ipairs(build.skillsTab.socketGroupList) do
      if grp and grp.gemList then
        for _, g in ipairs(grp.gemList) do
          if g.enabled ~= false and g.gemData and g.gemData.gameId and not (g.gemData.grantedEffect and g.gemData.grantedEffect.support) then
            local gid = tostring(g.gemData.gameId)
            local gname = tostring(g.nameSpec or g.gemData.name or ""):lower()
            if gname ~= "" and not skillIdByLower[gname] then
              skillIdByLower[gname] = gid
            end
            if grpIdx == mainIdx and mainSkillId == "" then
              mainSkillId = gid
            end
            break
          end
        end
      end
    end
  end

  if type(req.selectedSupports) == "table" then
    for _, item in ipairs(req.selectedSupports) do
      local nm = type(item) == "table" and tostring(item.name or "") or tostring(item or "")
      local note = type(item) == "table" and tostring(item.note or "") or ""
      local targetSkillName = type(item) == "table" and tostring(item.targetSkill or "") or ""
      local targetSkillId = (targetSkillName ~= "" and skillIdByLower[targetSkillName:lower()]) or mainSkillId
      local g = gemByLower[nm:lower()]
      if g and g.gameId then
        table.insert(addedSupports, {
          id = g.gameId,
          target_skill_id = targetSkillId ~= "" and targetSkillId or nil,
          target_skill_name = targetSkillName ~= "" and targetSkillName or nil,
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
          local prevGroup = build.mainSocketGroup
          local reqGroup = tonumber(req.socketGroupIndex)
          local groupTouched = false
          local labPayload = nil
          local okLab, labErr = pcall(function()
            if reqGroup and build.skillsTab and build.skillsTab.socketGroupList and build.skillsTab.socketGroupList[reqGroup] then
              build.mainSocketGroup = reqGroup
              groupTouched = true
            end
            local goal = tostring(req.farmingGoal or "balanced"):lower()
            applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
            local mechanicProfile = buildMechanicProfile(build.calcsTab.mainOutput, req)
            local calcFunc, calcBase = build.calcsTab:GetMiscCalculator()
            local supports = runSupportGemScan(calcFunc, calcBase, mechanicProfile)
            local treeData = runPassiveAndAnointScan(calcFunc, calcBase, req.focusTick or 4, req.includeAnoints ~= false)
            local weights, jewelPriority = runStatWeights(calcFunc, calcBase, mechanicProfile)
            local outStats = extractOutput(calcBase)
            local activeGroupIdx = tonumber(build.mainSocketGroup) or 1

            -- Multi-skill rotation support scan (for 2nd-4th checked Main Damage Skills!)
            local additionalSkillSupports = {}
            if type(req.selectedSkillGroups) == "table" and build.skillsTab and build.skillsTab.socketGroupList then
              local seenGrp = { [activeGroupIdx] = true }
              for _, rawGIdx in ipairs(req.selectedSkillGroups) do
                local gIdx = tonumber(rawGIdx)
                if gIdx and not seenGrp[gIdx] and build.skillsTab.socketGroupList[gIdx] and #additionalSkillSupports < 3 then
                  seenGrp[gIdx] = true
                  build.mainSocketGroup = gIdx
                  groupTouched = true
                  rebuildCalcs()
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

            labPayload = {
              ok = true,
              scenario = (goal == "mapping" or goal == "mobs") and "mapping" or "bossing",
              socketGroupIndex = activeGroupIdx,
              stats = outStats,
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

          -- UNCONDITIONAL restoration of original mainSocketGroup + calcs even if an error occurred mid-scan!
          pcall(function()
            build.mainSocketGroup = prevGroup
            if groupTouched or reqGroup then
              rebuildCalcs()
            end
          end)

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
          return simulateSingleItem(req.slot or "", req.itemText or "")
        elseif cmd == "SIMULATE_BUNDLE" then
          if req.xml and req.xml ~= currentRawXml then
            local loaded = loadBuildXml(req.xml, req.characterName, req)
            if not loaded.ok then return loaded end
          end
          if not currentRawXml then return { ok = false, error = "No build XML loaded" } end
          local goal = tostring(req.farmingGoal or "balanced"):lower()
          applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
          return simulateBundle(req.items or {})
        elseif cmd == "SIMULATE_WHATIF" then
          if req.xml and req.xml ~= currentRawXml then
            local loaded = loadBuildXml(req.xml, req.characterName, req)
            if not loaded.ok then return loaded end
          end
          if not currentRawXml then return { ok = false, error = "No build XML loaded" } end
          local goal = tostring(req.farmingGoal or "balanced"):lower()
          applyScenario((goal == "mapping" or goal == "mobs") and "mapping" or "bossing", req)
          return simulateWhatIf(req)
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
