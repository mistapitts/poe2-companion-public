-- Read-only, batched scenario probes. A ticked switch is a scenario, not proof of uptime.
local M = {}
local function copy(t)
  local out = {}
  for k, v in pairs(t or {}) do out[k] = v end
  return out
end
local function replace(t, saved)
  for k in pairs(t) do t[k] = nil end
  for k, v in pairs(saved) do t[k] = v end
end
local function has(values, look)
  for _, v in ipairs(values or {}) do if v == look then return true end end
  return false
end
local function on(v)
  return v == true or (type(v) == "number" and v ~= 0)
end
local function number(v)
  if type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge then return v end
end
local function descriptorAccepts(desc, v)
  if not desc then return false end
  if desc[1] == "bool" then return type(v) == "boolean" end
  if desc[1] == "list" then return has(desc[4], v) end
  if desc[1] == "number" and number(v) and v >= desc[2] and v <= desc[3] then
    return desc[7] == "float" or v == math.floor(v)
  end
  return false
end

function M.open(headlessDir)
  local file = io.open(headlessDir .. "/coach_pack_runtime.json", "rb")
  if not file then return nil end
  local raw = file:read("*a")
  file:close()
  local pack = require("dkjson").decode(raw, 1, false)
  if type(pack) ~= "table" or pack.schemaVersion ~= 1 then return nil end
  return pack
end

function M.validateOverrides(pack, input)
  local clean, rejected = {}, {}
  if type(input) ~= "table" or not pack then return clean, { "PoB2 settings are not available for this pack" } end
  local count = 0
  for raw, value in pairs(input) do
    count = count + 1
    if count > 32 then return {}, { "Too many PoB2 settings were requested" } end
    local key = pack.aliases[raw] or raw
    if type(key) ~= "string" or not descriptorAccepts(pack.switches[key], value)
        or (clean[key] ~= nil and clean[key] ~= value) then
      rejected[#rejected + 1] = "PoB2 cannot apply one of the requested settings here"
    else
      clean[key] = value
    end
  end
  if #rejected > 0 then return {}, rejected end
  for k, v in pairs(clean) do
    if on(v) then
      for _, excluded in ipairs(pack.switches[k][6]) do
        if on(clean[excluded]) then return {}, { "Two requested settings cannot be active together" } end
      end
    end
  end
  local chargeToggles = { overrideFrenzyCharges="useFrenzyCharges", overridePowerCharges="usePowerCharges", overrideEnduranceCharges="useEnduranceCharges" }
  for key, toggle in pairs(chargeToggles) do
    if clean[key] ~= nil and clean[toggle] == nil and pack.switches[toggle] then clean[toggle] = clean[key] > 0 end
  end
  return clean, rejected
end

-- Use the same damage units and fallback order as the ordinary worker.
local function damage(values, averageMode)
  local function n(key) return number(values[key]) or 0 end
  local combined, combinedAvg = n("CombinedDPS"), n("CombinedAvg")
  local average = math.max(n("AverageDamage"), averageMode and combinedAvg or 0)
  if average <= 0 then average = n("AverageHit") end
  local hitDps, dot = n("TotalDPS"), n("TotalDotDPS")
  if n("AverageDamage") <= 0 and n("AverageHit") <= 0 and dot > 0 then
    return math.max(combined, dot), 0, false
  end
  if averageMode then
    local realDps = hitDps + dot
    if realDps >= 1.0 and n("Speed") >= 0.001 then return realDps, average, false end
    return 0, average, true
  end
  local dps = combined > 0 and math.max(combined, dot) or hitDps + dot
  if dps >= 1.0 then return dps, average, false end
  if average > 0 or combinedAvg > 0 then return 0, average > 0 and average or combinedAvg, true end
  return dps, average, false
end

local function profile(out)
  out = out or {}
  local function n(k) return number(out[k]) end
  local dps, average, averageMode = damage(out, out._showAverage == true)
  local minion = type(out.Minion) == "table" and out.Minion or {}
  if dps <= 0 and not averageMode and type(out.Minion) == "table" then
    local childDps, childAverage, childAverageMode = damage(minion, minion._showAverage == true)
    if childDps > 0 or average <= 0 then dps, average, averageMode = childDps, childAverage, childAverageMode end
  end
  return {
    dps = dps, avgHit = average, metricLabel = averageMode and "Avg Hit" or "DPS",
    maxHit = { physical=n("PhysicalMaximumHitTaken"), fire=n("FireMaximumHitTaken"), cold=n("ColdMaximumHitTaken"),
      lightning=n("LightningMaximumHitTaken"), chaos=n("ChaosMaximumHitTaken") },
    avoidance = { evade=n("EvadeChance"), block=n("BlockChance"), spellBlock=n("SpellBlockChance") },
    recovery = { life=n("LifeRegenRecovery"), energyShield=n("EnergyShieldRegenRecovery"), mana=n("ManaRegenRecovery") },
    control = { freeze=n("FreezeDuration"), stun=n("StunDuration"), slow=n("ChillEffect") },
    minion = { life=number(minion.Life) or n("MinionLife"), limit=n("ActiveMinionLimit") or number(minion.ActiveMinionLimit) },
    duration = n("Duration"), cooldown = n("Cooldown")
  }
end

local function ratio(a, b)
  if number(a) and number(b) and b > 0 then return 100 * (a / b - 1) end
end

local function gain(out, base)
  local hits = {}
  for k, v in pairs(out.maxHit) do hits[k] = ratio(v, base.maxHit[k]) end
  local worst, count = nil, 0
  for k, v in pairs(base.maxHit) do
    if number(v) and v > 0 and number(out.maxHit[k]) and out.maxHit[k] > 0 then
      worst, count = worst and math.min(worst, v) or v, count + 1
    end
  end
  local weak = nil
  if count >= 2 then
    local nextWorst = nil
    for k, v in pairs(base.maxHit) do
      if v > 0 and number(out.maxHit[k]) and out.maxHit[k] > 0 then
        local nv = out.maxHit[k]
        nextWorst = nextWorst and math.min(nextWorst, nv) or nv
      end
    end
    weak = ratio(nextWorst, worst)
  end
  return { dps=ratio(out.dps, base.dps), avgHit=ratio(out.avgHit, base.avgHit), maxHit=hits, weakestMaxHit=weak,
    minionLife=ratio(out.minion.life,base.minion.life), minionLimit=ratio(out.minion.limit,base.minion.limit) }
end
local function notable(node)
  return node and (node.type == "Notable" or node.type == "Keystone" or node.isNotable or node.isKeystone)
end

-- Only compare paths/branches where the actual change is known. Do not invent a cost or simulate an unreachable one-point pick.
local function addition(node, alloc, maxPath)
  local path = node.path
  if type(path) ~= "table" or #path == 0 or #path > maxPath then return end
  local additions, points = {}, 0
  for _, step in ipairs(path) do
    if type(step) ~= "table" or step.isAttribute or (step.allocMode and step.allocMode ~= 0) then return end
    if not alloc[step.id] then additions[step], points = true, points + 1 end
  end
  if additions[node] and points > 0 then return additions, points end
end

local function removal(node)
  if node.allocMode and node.allocMode ~= 0 then return end
  local dropped, points = { [node] = true }, 1
  for _, dep in pairs(node.depends or {}) do
    if type(dep) == "table" and not dropped[dep] then dropped[dep], points = true, points + 1 end
  end
  return dropped, points
end

-- Extract the mechanic from the unshortened built-in description, not the display excerpt.
local function frenzyChargeSpender(value)
  if type(value) ~= "string" then return false end
  for raw in value:sub(1, 16000):lower():gsub(",%s+and%s+", ";"):gmatch("[^.!?;\r\n]+") do
    local clause = raw:gsub("^%s+", ""):gsub("^this skill's cooldown can be bypassed by%s+", "")
      :gsub("^supported skills?%s+", ""):gsub("^this skill%s+", "")
      :gsub("^the skill%s+", ""):gsub("^it%s+", ""):gsub("^will%s+", ""):gsub("^can%s+", "")
      :gsub("^also%s+", ""):gsub("^always%s+", "")
    local rest = clause:match("^consumes?%s+(.+)$") or clause:match("^spends?%s+(.+)$")
      or clause:match("^expends?%s+(.+)$") or clause:match("^expended%s+(.+)$")
      or clause:match("^consumed%s+(.+)$") or clause:match("^spent%s+(.+)$")
    local consuming = clause:match("^consuming%s+(.+)$") or clause:match("^spending%s+(.+)$")
      or clause:match("^expending%s+(.+)$")
    local function spendText(text)
      return text:gsub("^up to%s+", ""):gsub("^all%s+", ""):gsub("^a%s+", "")
        :gsub("^an%s+", ""):gsub("^one%s+", ""):gsub("^your%s+", ""):gsub("^%d+%s+", "")
    end
    if rest and spendText(rest):match("^frenzy charges?%f[%A]") then return true end
    if consuming then
      if spendText(consuming):match("^frenzy charges?%s*$") then return true end
      local suffix = spendText(consuming):match("^frenzy charges?%s+(.+)$")
      if suffix and (suffix:match("^causes?%f[%A]") or suffix:match("^allows?%f[%A]") or
        suffix:match("^empowers?%f[%A]") or suffix:match("^to%s+")) then return true end
    end
  end
  return false
end

-- These are projections of installed PoB2 data, not guessed requirements.
function M.gemMetadata(gd, level)
  local out = {}
  if type(gd) ~= "table" then return out end
  local effect = gd.grantedEffect or {}
  local tags = {}
  for key, value in pairs(type(gd.tags) == "table" and gd.tags or {}) do
    local tag = type(key) == "string" and value and key or type(value) == "string" and value
    if tag then tags[#tags + 1] = tag:sub(1, 24) end
  end
  table.sort(tags)
  local curse = false
  for _, tag in ipairs(tags) do if tag:lower() == "curse" then curse = true end end
  for n = #tags, 25, -1 do tags[n] = nil end
  if #tags > 0 then out.tags = tags end
  -- Some gems have no description, or an empty one. Those rows are sent without it.
  local description = type(effect.description) == "string" and effect.description ~= "" and effect.description or gd.description
  if type(description) == "string" and description ~= "" then
    if frenzyChargeSpender(description) then out.frenzyChargeSpender = true end
    out.description = description:sub(1, 180)
  end
  level = math.max(1, math.min(40, math.floor(tonumber(level) or 1)))
  local function reqAt(n)
    local row = type(effect.levels) == "table" and effect.levels[n] or nil
    local extra = type(gd.levels) == "table" and gd.levels[n] or nil
    local req = {level=n}
    local fields = {
      reqLevel={"reqLevel","levelRequirement"}, reqStr={"reqStr","strengthRequirement","strRequirement"},
      reqDex={"reqDex","dexterityRequirement","dexRequirement"}, reqInt={"reqInt","intelligenceRequirement","intRequirement"},
    }
    local known = false
    for field, aliases in pairs(fields) do
      for _, key in ipairs(aliases) do
        local raw = (row and row[key]) or (extra and extra[key])
        if field == "reqLevel" and raw == nil and n == 1 then raw = gd.reqLevel end
        if type(raw) == "number" and raw == math.floor(raw) and raw >= 0 and raw <= 10000 then
          req[field], known = raw, true
          break
        end
      end
    end
    -- PoB2 0.27.0 stores a character level and gem multipliers, not the
    -- per-level attribute values. Use precisely the calculation SkillsTab uses.
    if req.reqLevel and req.reqLevel > 0 and calcLib and type(calcLib.getGemStatRequirement) == "function" then
      for _, field in ipairs({"reqStr", "reqDex", "reqInt"}) do
        local multiplier = gd[field]
        if req[field] == nil and type(multiplier) == "number" and multiplier >= 0 and multiplier < math.huge then
          local ok, value = pcall(calcLib.getGemStatRequirement, req.reqLevel, multiplier, effect.support == true)
          if ok and type(value) == "number" and value == math.floor(value) and value >= 0 and value <= 10000 then
            req[field], known = value, true
          end
        end
      end
    end
    return known and req or nil
  end
  local current = reqAt(level)
  if current then
    for _, key in ipairs({"reqLevel","reqStr","reqDex","reqInt"}) do out[key]=current[key] end
  end
  local levels = {}
  local function remember(n)
    local req = reqAt(n)
    if req then levels[#levels + 1] = req end
  end
  remember(level)
  if level < 40 then remember(level + 1) end
  if curse and level ~= 18 and level + 1 ~= 18 then remember(18) end
  if #levels > 0 then out.requirementsByLevel = levels end
  return out
end

function M.projectWeaponSets(source)
  if type(source) ~= "table" then return end
  local reported = type(source.weaponSets) == "table" and source.weaponSets or nil
  local only = type(source.weaponSet) == "number" and source.weaponSet or nil
  if only ~= 1 and only ~= 2 and only ~= 3 then only = nil end
  local selected, known = setmetatable({}, {__jsontype = "array"}), reported ~= nil or only ~= nil
  for n = 1, 3 do
    local assigned = source and source["set" .. n]
    local weapon = source and source["weaponSet" .. n]
    local no = assigned == false or assigned == "false" or weapon == false or weapon == "false"
    known = known or type(assigned) == "boolean" or type(weapon) == "boolean" or
      assigned == "true" or assigned == "false" or weapon == "true" or weapon == "false"
    local inList = not reported
    if reported then
      if type(reported[n]) == "boolean" then
        inList = reported[n]
      else
        for _, value in ipairs(reported) do
          if value == n or value == tostring(n) then inList = true; break end
        end
      end
    end
    if inList and not no and (not only or only == n) then selected[#selected + 1] = n end
  end
  if known then return selected end
end

-- Used by queries and by the scan, without adding worker upvalues.
function M.gemAvailableOnWeaponSet(gem, activeSet)
  if type(gem) ~= "table" or gem.enabled == false or gem.enabled == "false" then return false end
  local slot = tostring(gem.slot or "")
  local bound = tonumber(slot:match("Set ([23])$")) or (slot:match(" Swap$") and 2) or (slot:match("^Weapon [12]$") and 1)
  if bound and bound ~= activeSet then return false end
  local sets = M.projectWeaponSets(gem)
  if not sets then return true end
  for _, set in ipairs(sets) do if set == activeSet then return true end end
  return false
end

function M.groupGemRows(group)
  local rows = {}
  for _, gem in ipairs(group and group.gemList or {}) do
    local gd = gem.gemData
    local name = gd and gd.name or gem.nameSpec
    if type(name) == "string" and name ~= "" then
      local row = M.gemMetadata(gd, gem.level)
      row.name, row.level, row.quality = name, tonumber(gem.level) or 1, tonumber(gem.quality) or 0
      row.enabled, row.isSupport = gem.enabled ~= false and gem.enabled ~= "false", gd and gd.grantedEffect and gd.grantedEffect.support == true or false
      row.enableGlobal1, row.enableGlobal2 = gem.enableGlobal1, gem.enableGlobal2
      row.weaponSets = M.projectWeaponSets(gem)
      rows[#rows + 1] = row
    end
  end
  return rows
end

function M.flaskRows(build)
  local tab = build.itemsTab or {}
  local set = tab.activeItemSet or {}
  local out = {}
  for _, slot in ipairs(tab.orderedSlots or {}) do
    local slotName = slot.slotName
    if type(slotName) == "string" and slotName:match("^Flask %d+$") then
      local item = tab.items and tab.items[slot.selItemId]
      if item then
        local name = tostring(item.title or item.name or item.baseName or "")
        local base = tostring(item.baseName or (item.base and item.base.name) or "")
        local class = tostring(item.base and item.base.subType or ""):lower()
        local label = (base .. " " .. class):lower()
        local kind = label:find("life",1,true) and "life" or label:find("mana",1,true) and "mana" or
          label:find("utility",1,true) and "utility" or "unknown"
        local active = set[slotName] and set[slotName].active
        if type(active) ~= "boolean" then active = slot.active end
        if type(active) ~= "boolean" then active = "unknown" end
        out[#out + 1] = { slot=slotName, name=name, baseType=base, type=kind, active=active }
      end
    end
  end
  return out
end

-- Conservative source hints: an enabled, in-set attack or an explicit
-- applier line can make a scenario attainable, not prove live uptime.
local function equippedAppliers(build, activeSet, expired)
  local out = {}
  -- The saved selection can disagree with the set used for this calculation.
  if activeSet ~= 1 and activeSet ~= 2 and activeSet ~= 3 then return out end
  local itemTab = build.itemsTab or {}
  local function gemActiveOnWeaponSet(gem)
    return M.gemAvailableOnWeaponSet(gem, activeSet)
  end
  local function add(key, kind, name)
    if not out[key] and type(name) == "string" and name ~= "" then
      out[key] = { kind=kind, name=name:sub(1,100) }
    end
  end
  local effects = {
    conditionEnemyShocked={"shock","shocks"}, conditionEnemyChilled={"chill","chills"},
    conditionEnemyIgnited={"ignite","ignites"}, conditionEnemyBleeding={"bleeding","bleeding"},
    conditionEnemyPoisoned={"poison","poisons"},
  }
  -- Warcries can carry the tags of the attacks they empower.
  local function directMelee(tags)
    return (tags.melee or tags.Melee) and (tags.attack or tags.Attack) and not (tags.warcry or tags.Warcry)
  end
  local function lineSources(line, kind, name)
    local text = tostring(line or ""):lower()
    if text:find("chance",1,true) or text:find("cannot",1,true) or text:find(" if ",1,true)
      or text:find(" when ",1,true) or text:find(" would ",1,true) or text:find("prevent",1,true) then return end
    for id, words in pairs(effects) do
      if text:match("^hits? always " .. words[1] .. "%f[%A]") or text:match("^inflicts? " .. words[1] .. " on hit%f[%A]") or
          text:match("^" .. words[2] .. " enemies on hit%f[%A]") then
        add(id,kind,name)
      end
    end
  end
  for _, group in ipairs(build.skillsTab and build.skillsTab.socketGroupList or {}) do
    if expired() then return out end
    local hand = tostring(group.slot or "")
    local slotSet = tonumber(hand:match("Set ([23])$")) or (hand:match(" Swap$") and 2) or (hand:match("^Weapon [12]$") and 1)
    if gemActiveOnWeaponSet(group) and (not slotSet or slotSet == activeSet) then
      -- Trigger can refer to the gem's own secondary effect. Check its socket group.
      local triggered = group.triggeredBy or group.triggered or group.isMetaGroup or group.pendingNoteOnly
      for _, link in ipairs(group.gemList or {}) do
        local data = link.gemData
        local tags = data and data.tags or {}
        -- A totem performs its socketed attacks, even when the totem gem itself has melee tags.
        if data and not (data.grantedEffect and data.grantedEffect.support) and gemActiveOnWeaponSet(link) and
            (tags.totem or tags.Totem or ((tags.meta or tags.Meta) and not directMelee(tags)) or
              tostring(data.name):lower():match("^cast on%s")) then
          triggered = true
          break
        end
      end
      local usable, attack = false, false
      for _, gem in ipairs(group.gemList or {}) do
        local gd = gem.gemData
        local effect = gd and gd.grantedEffect
        if gemActiveOnWeaponSet(gem) and effect and not effect.support and not effect.minion and
            not triggered and not gem.triggeredBy and not effect.triggered and not effect.triggeredBy then
          local tags = gd.tags or {}
          if not tags.minion and not tags.Minion and not tags.totem and not tags.Totem then
            usable = true
            if directMelee(tags) then
              attack = true
              add("conditionHitMeleeRecently","skill",gd.name)
            end
            lineSources(effect.description,"skill",gd.name)
          end
        end
      end
      if usable then
        for _, gem in ipairs(group.gemList or {}) do
          local gd = gem.gemData
          local effect = gd and gd.grantedEffect
          if gemActiveOnWeaponSet(gem) and effect and effect.support then
            -- Support evidence is just a candidate until PoB2 verifies that it affects the active skill.
            if attack and tostring(gd.name or ""):match("^Rage") then add("multiplierRage","linked support",gd.name) end
          end
        end
      end
    end
  end
  for _, flask in ipairs(M.flaskRows(build)) do
    if expired() then return out end
    if flask.active == true then
      local kind = flask.name:lower() == "lavianga's spirits" and "calculator flask only" or "calculator flask"
      add("conditionUsingFlask",kind,flask.name)
      if flask.type == "mana" then add("conditionUsingManaFlask",kind,flask.name) end
      if flask.type == "life" and kind ~= "calculator flask only" then add("conditionUsingLifeFlask",kind,flask.name) end
    end
  end
  for _, slot in ipairs(itemTab.orderedSlots or {}) do
    if expired() then return out end
    local name = tostring(slot.slotName or "")
    local set = tonumber(name:match("Set ([23])$")) or (name:match(" Swap$") and 2) or (name:match("^Weapon [12]$") and 1)
    local item = itemTab.items and itemTab.items[slot.selItemId]
    if item and not name:match("^Flask ") and not name:match("^Charm ") and (not set or set == activeSet) then
      for _, mods in ipairs({item.explicitModLines or {}, item.implicitModLines or {}}) do
        for _, mod in ipairs(mods) do
          if expired() then return out end
          if not mod.extra then lineSources(mod.line,"gear",item.title or item.name or item.baseName) end
        end
      end
    end
  end
  return out
end

function M.scan(pack, build, opts)
  if not pack or not build.configTab or not build.configTab.input or not build.spec then
    return { ok=false, error="This Path of Building setup does not offer synergy checks." }
  end
  local started = opts.startedAt or os.clock()
  local capMs = opts.slimMode and 3000 or 6000
  local reserveMs = opts.slimMode and 750 or 1050 -- cleanup plus one in-flight calculation
  local observedMs = 0
  local truncated = false
  local function elapsed() return (os.clock() - started) * 1000 end
  local function expired(margin)
    local used = elapsed()
    if used >= capMs * (margin or 0.85) or used + math.max(reserveMs, observedMs * 1.5 + 350) >= capMs then truncated = true end
    return truncated
  end
  local function limited(fn, ...)
    if expired() then return nil end
    local begin = elapsed()
    local a, b = fn(...)
    observedMs = math.max(observedMs, elapsed() - begin)
    return a, b
  end
  local tab, input = build.configTab, build.configTab.input
  local original = copy(input)
  local item = build.itemsTab and build.itemsTab.activeItemSet
  local weapon, selected = item and item.weaponSet, build.mainSocketGroup
  local groupSelected = opts.saveSelection()
  local cfgSet = tab.configSets and tab.configSets[tab.activeConfigSetId]
  local blocks = cfgSet and cfgSet.customModsList
  local savedBlocks = blocks and copy(blocks)
  local function sameMap(a, b)
    for k, v in pairs(a) do if b[k] ~= v then return false end end
    for k, v in pairs(b) do if a[k] ~= v then return false end end
    return true
  end
  local function modelModifier(line, fn)
    local existing = input.customMods
    local tempBlock
    for _, block in ipairs(blocks or {}) do
      if block.enabled ~= false and type(block.text) == "string" and #block.text > 0 then
        tempBlock = { title="Temporary probe", text=line, enabled=true }
        blocks[#blocks+1] = tempBlock
        break
      end
    end
    if not tempBlock then input.customMods = (existing and existing ~= "" and existing .. "\n" or "") .. line end
    local ok, value = pcall(function() limited(opts.rebuild); if not expired() then return fn() end end)
    if tempBlock then
      for i = #blocks, 1, -1 do if blocks[i] == tempBlock then table.remove(blocks,i) end end
    else input.customMods = existing end
    if ok then return value end
  end
  local function restore()
    tab.input = input
    replace(input, original)
    if item then item.weaponSet = weapon end
    build.mainSocketGroup = selected
    if blocks then cfgSet.customModsList = blocks; replace(blocks, savedBlocks) end
    opts.restoreSelection(groupSelected)
    opts.rebuild()
    return tab.input == input and sameMap(tab.input, original)
      and build.mainSocketGroup == selected and (not item or item.weaponSet == weapon)
      and input.customMods == original.customMods
      and (not blocks or (cfgSet.customModsList == blocks and sameMap(blocks, savedBlocks)))
  end
  local ok, result = pcall(function()
    if opts.setupScenario then limited(opts.setupScenario) end
    local spec, index, available = build.spec, {}, {}
    local alloc = spec.allocNodes or {}
    local controls = tab.varControls or {}
    local selectedGroup = tonumber(opts.socketGroupIndex)
    if selectedGroup then
      if expired(0.78) then return {ok=true} end
      local groups = build.skillsTab and build.skillsTab.socketGroupList or {}
      if not groups[selectedGroup] or groups[selectedGroup].enabled == false then
        return { ok=false, error="That skill group is not enabled." }
      end
      limited(opts.select, selectedGroup, opts.exactSkillInstance)
    end
    local measuredWeaponSet = tonumber(build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.weaponSet)
    -- Stage 0: current-tree index. Census identities must still match the live node.
    local registryKeys = {}
    for key in pairs(pack.stateGraph) do registryKeys[#registryKeys + 1] = key end
    table.sort(registryKeys)
    local function collect(rows, into, seen)
      for _, row in ipairs(rows) do
        local id, name, unread = row[1], row[2], row[3]
        local node = spec.nodes[id]
        if not seen[id] and notable(node) and (node.dn == name or node.name == name) then
          local active = not not alloc[id]
          local set, points
          if active then set, points = removal(node) else set, points = addition(node, alloc, opts.slimMode and 8 or 10) end
          if set then
            seen[id] = true
            into[#into + 1] = { node=node, name=name, active=active, set=set, points=points, unread=unread }
          end
        end
      end
    end
    local equipped = equippedAppliers(build, measuredWeaponSet, function() return expired(0.78) end)
    for _, key in ipairs(registryKeys) do
      if expired(0.78) then break end
      local ctl, desc = controls[key], pack.switches[key]
      if ctl and type(ctl.IsShown) == "function" and ctl:IsShown() then
        local a, b, sa, sb = {}, {}, {}, {}
        local consumes, manuals = false, false
        for _, row in ipairs(pack.stateGraph[key]) do
          collect(row[3], a, sa); collect(row[4], b, sb); collect(row[5], b, sb)
          consumes, manuals = consumes or row[7], manuals or #row[6] > 0
        end
        local source = equipped[key]
        local definiteSource = source and (source.kind == "skill" or source.kind == "gear")
        local score, provenApplier = 0, false
        for _, row in ipairs(b) do score = score + (row.active and 3 or 1) end
        if not manuals and not consumes then
          provenApplier = not not definiteSource
          for _, row in ipairs(a) do
            if row.active and not row.unread then provenApplier = true; break end
          end
        end
        local status = on(input[key]) and "already_on"
          or (provenApplier and "build_attainable" or (score > 0 and "one_step_bridgeable" or "scenario_only"))
        available[#available + 1] = { switchId=key, status=status, consumed=consumes, triggerCheck=manuals,
          sourceName=source and source.name, sourceKind=source and source.kind }
        if score > 0 and #desc[5] > 0 then
          index[#index + 1] = { key=key, desc=desc, a=a, b=b, score=score, status=status, consumed=consumes }
        end
      end
    end
    table.sort(index, function(a,b) if a.score == b.score then return a.key < b.key end return a.score > b.score end)
    local wake, pairsOut, stacks, secondary = {}, {}, {}, {}
    local measuredGroup = tonumber(build.mainSocketGroup)
    if expired(0.78) then return { ok=true, states=available, socketGroupIndex=measuredGroup, measuredWeaponSet=measuredWeaponSet } end
    local calculator, off = limited(opts.calculator)
    if not calculator then return {ok=true, states=available, socketGroupIndex=measuredGroup, measuredWeaponSet=measuredWeaponSet} end
    local baseline = profile(off)
    local maxStates, maxPairs = opts.slimMode and 6 or 12, opts.slimMode and 16 or 40
    local comparisonByState = {}
    local function conditionalLift(a, b)
      local lift = 0
      for _, key in ipairs({ "dps", "avgHit", "weakestMaxHit", "minionLife", "minionLimit" }) do
        if number(a[key]) and number(b[key]) then lift = math.max(lift, math.abs(a[key] - b[key])) end
      end
      return lift
    end
    if build.skillsTab and build.skillsTab.socketGroupList then
      local primary = build.mainSocketGroup
      for i, group in ipairs(build.skillsTab.socketGroupList) do
        if expired() or #secondary >= (opts.slimMode and 3 or 6) then break end
        if i ~= primary and group.enabled ~= false then
          local okSecondary, out = pcall(limited, calculator, { mainSocketGroup=i })
          if okSecondary and type(out) == "table" then secondary[#secondary + 1] = { index=i, stats=profile(out) } end
        end
      end
    end
    local function modified(cf, row, base)
      local change = row.active and { removeNodes=row.set } or { addNodes=row.set }
      local out = limited(cf, change)
      if type(out) ~= "table" then return end
      out = profile(out)
      if row.active then return gain(base, out) end
      return gain(out, base)
    end
    for i, state in ipairs(index) do
      if i > maxStates or expired(0.78) then break end
      -- Stage 1: only the nodes indexed under this switch; reset it between probes.
      for _, v in ipairs(state.desc[5]) do
        if expired() then break end
        local offValue
        if state.desc[1] == "bool" then offValue = false
        elseif state.desc[1] == "number" then offValue = 0 end
        if offValue ~= nil and v ~= offValue and descriptorAccepts(state.desc, v) then
          local saved, offMemo = copy(input), {}
          for _, key in ipairs(state.desc[6]) do input[key] = nil end
          input[state.key] = offValue
          limited(opts.rebuild)
          local freshOff, freshBase = limited(opts.calculator)
          if not freshOff then replace(input, saved); break end
          freshBase = profile(freshBase)
          for j, row in ipairs(state.b) do
            if j > 24 or expired() then break end
            if not offMemo[row.node.id] then offMemo[row.node.id] = modified(freshOff, row, freshBase) or {} end
          end
          if expired() then replace(input, saved); break end
          input[state.key] = v
          limited(opts.rebuild)
          local cf, out = limited(opts.calculator)
          if not cf then replace(input, saved); break end
          local base = profile(out)
          for j, row in ipairs(state.b) do
            if j > 24 or expired() then break end
            local offGain = offMemo[row.node.id]
            local delta = modified(cf, row, base)
            if delta and offGain then
              local lift = conditionalLift(delta, offGain)
              if lift >= 2 then
                wake[#wake + 1] = { node=row.name, active=row.active, points=row.points, state=state.key, alsoRemoves=row.active and row.points-1 or nil,
                  probeValue=v, deltaOff=offGain, deltaOn=delta, conditional=true, conditionalLift=lift }
              elseif not row.active and lift < 0.1 and number(offGain.dps) and offGain.dps > 0 and row.points > 0 then
                local prior = comparisonByState[state.key]
                if not prior or offGain.dps / row.points > prior.dpsDeltaPct / prior.points then
                  comparisonByState[state.key] = { name=row.name, points=row.points, dpsDeltaPct=offGain.dps, state=state.key, socketGroupIndex=measuredGroup, unconditional=true }
                end
              end
            end
          end
          replace(input, saved); limited(opts.rebuild)
        end
      end
      -- Stage 2: producer/reward candidates, never measure a fabricated toggle as earned uptime.
      for ai, a in ipairs(state.a) do
        if ai > 5 or #pairsOut >= maxPairs or expired(0.78) then break end
        for bi, b in ipairs(state.b) do
          if bi > 8 or #pairsOut >= maxPairs or expired() then break end
          if a.node ~= b.node and (not a.active or not b.active) then
            local pair = { a=a.name, b=b.name, state=state.key, conditional=true,
              kind=(a.unread or b.unread) and "unread_synergy_pair" or "producer_reward_pair" }
            if a.unread or b.unread then
              pair.confidence = "mechanics_map_plus_pob2_probe"
              pair.caution = "Part of this interaction is not read by Path of Building."
            elseif not a.active and not b.active then
              local cf, raw = limited(opts.calculator)
              if not cf then break end
              local base = profile(raw)
              local adding = copy(a.set)
              for k in pairs(b.set) do adding[k] = true end
              local xa = limited(cf, { addNodes=a.set })
              local xb = limited(cf, { addNodes=b.set })
              local xy = limited(cf, { addNodes=adding })
              if type(xa) == "table" and type(xb) == "table" and type(xy) == "table" then
                local aa, bb, ab = gain(profile(xa), base), gain(profile(xb), base), gain(profile(xy), base)
                pair.aDelta, pair.bDelta, pair.pairDelta = aa, bb, ab
                if aa.dps and bb.dps and ab.dps then pair.lift = ab.dps - aa.dps - bb.dps end
              end
            end
            pairsOut[#pairsOut + 1] = pair
          end
        end
      end
    end
    -- Stage 3: measured output totals. Do not attribute unnamed output to a gear slot.
    if baseline.duration and baseline.duration > 0 then
      local row = { family="duration", total=baseline.duration, scope="measured_selected_skill_only" }
      if baseline.cooldown and baseline.cooldown > 0 then
        row.cooldown, row.overlap = baseline.cooldown, baseline.duration / baseline.cooldown
        row.durationSensitivity = 10
      end
      stacks[#stacks + 1] = row
    end
    if baseline.avoidance.block then stacks[#stacks + 1] = { family="block", total=baseline.avoidance.block } end
    if baseline.minion.limit then stacks[#stacks + 1] = { family="minions", total=baseline.minion.limit } end
    local nextPieces, seen = {}, {}
    local maxPieces = opts.slimMode and 8 or 16
    if baseline.duration and baseline.duration > 0 and not expired(0.78) then
      for _, id in ipairs({ "skill_duration", "cooldown_recovery" }) do
        local row = pack.stacks[id]
        for _, candidate in ipairs(row and row[4] or {}) do
          if expired() or #nextPieces >= maxPieces then break end
          if not seen[candidate[3]] then
            seen[candidate[3]] = true
            local after = modelModifier(candidate[3], function()
              local calculate, out = limited(opts.calculator)
              return calculate and profile(out) or nil
            end)
            if after and after.duration then
              local before = baseline.duration
              local measured = after.duration
              if baseline.cooldown and baseline.cooldown > 0 and after.cooldown and after.cooldown > 0 then
                before, measured = before / baseline.cooldown, measured / after.cooldown
              end
              nextPieces[#nextPieces + 1] = { slot=candidate[1], source=candidate[2], costClass=candidate[4], before=before,
                after=measured, percent=ratio(measured,before), caution="Isolated stat probe, not an equipped-item comparison." }
            end
          end
        end
      end
    end
    table.sort(nextPieces, function(a,b) return (a.percent or 0) > (b.percent or 0) end)
    table.sort(wake, function(a,b)
      if a.conditionalLift ~= b.conditionalLift then return a.conditionalLift > b.conditionalLift end
      return a.node < b.node
    end)
    local unconditional = {}
    for _, row in pairs(comparisonByState) do unconditional[#unconditional + 1] = row end
    table.sort(unconditional, function(a,b) return a.state < b.state end)
    return { ok=true, socketGroupIndex=measuredGroup, measuredWeaponSet=measuredWeaponSet, baseline=baseline, secondary=secondary, states=available, wokeUp=wake, synergyPairs=pairsOut, stacks=stacks, nextPieces=nextPieces,
      unconditionalAlternatives=unconditional,
      limitations={ "Scenario switches do not prove uptime.", "Per-slot attribution is shown only where measured.", "Missing values are not zero." } }
  end)
  local cleanupOk, restored = pcall(restore)
  local used = math.ceil(elapsed())
  if not cleanupOk or not restored then
    return { ok=false, stateRestored=false, stateRestoreFailed=true, budgetMsUsed=used,
      error="Path of Building could not restore the original calculation." }
  end
  if used > capMs then
    -- A native calculation cannot be interrupted here. Never report an over-budget run as a pass.
    return { ok=false, stateRestored=true, truncated=true, budgetMsUsed=used,
      error="Path of Building took too long for this check." }
  end
  if not ok then return { ok=false, stateRestored=true, budgetMsUsed=used, error="Path of Building could not finish these synergy checks." } end
  result.stateRestored, result.truncated, result.budgetMsUsed = true, truncated, used
  return result
end
return M
