-- Deterministic scan fixture. Only the module named on the command line is loaded.
-- Run with an already approved LuaJIT on an offline synthetic-verification host.
local scanner = dofile(assert(arg[1], "Pass overlay/pob-headless/coach_synergy.lua"))
local pack = { stateGraph={}, switches={}, stacks={} }

local function close(actual, expected)
  assert(type(actual)=="number" and math.abs(actual-expected)<0.000001,
    "expected "..tostring(expected)..", got "..tostring(actual))
end

local function run(output, slim, workMs, priorMs, tooLate, withCondition)
  local now = priorMs or 0
  local originalClock = os.clock
  local originalInput = { conditionEnemyShocked=false, multiplierWitheredStackCount=5 }
  local build = {
    configTab={ input=originalInput, varControls={} }, spec={ allocNodes={}, nodes={} },
    skillsTab={ socketGroupList={{enabled=true},{enabled=true}} }, mainSocketGroup=1,
    itemsTab={ activeItemSet={ weaponSet=1 } },
  }
  local usedPack = pack
  local fixtureNode
  if withCondition then
    fixtureNode = { id=42, type="Notable", dn="Fixture Minion Node" }
    fixtureNode.path = { fixtureNode }
    build.spec.nodes[42] = fixtureNode
    build.configTab.varControls.conditionEnemyShocked = { IsShown=function() return true end }
    usedPack = {
      stateGraph = { conditionEnemyShocked={{ "fixture", "Measured", {}, {{42,"Fixture Minion Node"}}, {}, {}, false }} },
      switches = { conditionEnemyShocked={ "bool", 0, 0, {}, {true}, {} } },
      stacks = {},
    }
  end
  os.clock = function() return now/1000 end
  local ok, out = pcall(scanner.scan, usedPack, build, {
    startedAt=0, slimMode=slim, socketGroupIndex=2,
    saveSelection=function() return build.mainSocketGroup end,
    restoreSelection=function(v) build.mainSocketGroup=v end,
    setupScenario=function() originalInput.conditionEnemyShocked=true; build.itemsTab.activeItemSet.weaponSet=2 end,
    select=function(group) build.mainSocketGroup=group end,
    calculator=function()
      now=now+(workMs or 0)
      return function(change)
        if withCondition and change.addNodes and change.addNodes[fixtureNode] and originalInput.conditionEnemyShocked then
          return { Minion={ CombinedDPS=34.9, Life=1300, ActiveMinionLimit=4 } }
        end
        return output
      end, output
    end,
    rebuild=function() end,
  })
  os.clock=originalClock
  assert(ok,out)
  assert(out.ok == (not tooLate) and out.stateRestored)
  if not tooLate then assert(out.socketGroupIndex==2) end
  assert(build.configTab.input==originalInput)
  assert(originalInput.conditionEnemyShocked==false and originalInput.multiplierWitheredStackCount==5)
  assert(build.mainSocketGroup==1 and build.itemsTab.activeItemSet.weaponSet==1)
  return out
end

local minion=run({ Minion={ CombinedDPS=34.9, AverageDamage=60, Life=1000, ActiveMinionLimit=3 } }, false)
close(minion.baseline.dps,34.9)
assert(minion.baseline.metricLabel=="DPS")
close(minion.baseline.minion.life,1000)
close(minion.baseline.minion.limit,3)

local moving=run({ _showAverage=true, CombinedDPS=100, AverageDamage=100, TotalDPS=50, TotalDotDPS=10, Speed=1.1 }, false)
close(moving.baseline.dps,60)
assert(moving.baseline.metricLabel=="DPS")

local stationary=run({ _showAverage=true, CombinedDPS=100, CombinedAvg=100, TotalDPS=50, Speed=0 }, true)
close(stationary.baseline.dps,0)
close(stationary.baseline.avgHit,100)
assert(stationary.baseline.metricLabel=="Avg Hit")

for _, case in ipairs({ {true,2360,3000}, {false,4900,6000} }) do
  local receipt=run({ Duration=2, Minion={ CombinedDPS=50.5 } },case[1],case[2])
  close(receipt.baseline.dps,50.5)
  assert(receipt.truncated and receipt.budgetMsUsed<=case[3])
end
local life=run({ Minion={ CombinedDPS=34.9, Life=1000, ActiveMinionLimit=3 } }, false, 0, 0, false, true)
assert(#life.wokeUp==1 and life.wokeUp[1].node=="Fixture Minion Node")
close(life.wokeUp[1].deltaOff.minionLife,0)
close(life.wokeUp[1].deltaOn.minionLife,30)
close(life.wokeUp[1].deltaOn.minionLimit,100/3)

for _, fixture in ipairs({ {true,1750,1800,3000}, {false,2400,3850,6000} }) do
  local receipt=run({ Minion={ CombinedDPS=50.5 } },fixture[1],fixture[3],fixture[2],true)
  assert(receipt.truncated and receipt.budgetMsUsed>fixture[4] and receipt.error:match("too long"))
end
print("RC3 synthetic Lua fixture passed (8 cases)")

-- RC18: the calculator's selected set, not the saved item-set, governs each gem.
local function meleeSource(gemFlags, measured, linked)
  local key = "conditionHitMeleeRecently"
  local gem = {enabled=true, gemData={name="Mace Strike", tags={melee=true, attack=true}, grantedEffect={}}}
  for field,value in pairs(gemFlags) do gem[field]=value end
  local fixture = {
    configTab={input={},varControls={[key]={IsShown=function() return true end}}},
    spec={allocNodes={},nodes={}},
    skillsTab={socketGroupList={{enabled=true,weaponSets={1,2},gemList={gem,linked}}}},
    mainSocketGroup=1, itemsTab={activeItemSet={weaponSet=2}}, calcsTab={mainEnv={weaponSet=measured}},
  }
  local pack = {stateGraph={[key]={}},switches={[key]={"bool",0,0,{},{true},{}}},stacks={}}
  local receipt=scanner.scan(pack,fixture,{
    saveSelection=function() return fixture.mainSocketGroup end,
    restoreSelection=function(value) fixture.mainSocketGroup=value end,
    calculator=function() return function() return { CombinedDPS=10 } end,{ CombinedDPS=10 } end,
    rebuild=function() end,
  })
  assert(receipt.ok and receipt.stateRestored and receipt.measuredWeaponSet==measured)
  assert(fixture.itemsTab.activeItemSet.weaponSet==2)
  return assert(receipt.states[1])
end
for _, flags in ipairs({{set1=false,set2=true},{set1=false,set2=false},{weaponSets={2}},{weaponSets={}},{enabled=false}}) do
  local state=meleeSource(flags,1)
  assert(state.sourceName==nil and state.status=="scenario_only")
end
for _, set in ipairs({1,2}) do
  local flags={set1=set==1,set2=set==2}
  local state=meleeSource(flags,set)
  assert(state.sourceName=="Mace Strike" and state.status=="build_attainable")
end
print("RC18 synthetic Lua melee eligibility fixture passed (7 cases)")

-- A secondary effect does not make its initiating attack a triggered socket.
local palm = {gemData={name="Shattering Palm",tags={Melee=true,Attack=true,Trigger=true},grantedEffect={}}}
assert(meleeSource(palm,1).sourceName=="Shattering Palm")
local meta = {gemData={name="Cast on Critical Hit",tags={Meta=true},grantedEffect={}}}
assert(meleeSource(palm,1,meta).sourceName==nil)
for _,name in ipairs({"Intimidate","Ancestral Cry"}) do
  local cry = {gemData={name=name,tags={Attack=true,Melee=true,Warcry=true,Trigger=true},grantedEffect={}}}
  assert(meleeSource(cry,1).sourceName==nil)
end
local hand = {gemData={name="Hand of Chayula",tags={attack=true,melee=true,meta=true},grantedEffect={}}}
assert(meleeSource(hand,1).sourceName=="Hand of Chayula")
assert(meleeSource(hand,1,meta).sourceName==nil)
palm.triggeredBy=meta
assert(meleeSource(palm,1).sourceName==nil)
local arrows = scanner.gemMetadata({name="Ice-Tipped Arrows",tags={Trigger=true},
  grantedEffect={description="This Skill's cooldown can be bypassed by expending a Frenzy Charge."}},1)
assert(arrows.frenzyChargeSpender==true)
print("Synthetic self-use and linked trigger checks passed")

local quake = {gemData={name="Earthquake",tags={Attack=true,Melee=true},grantedEffect={}}}
local totem = {gemData={name="Ancestral Warrior Totem",tags={Totem=true,Meta=true,Attack=true,Melee=true},grantedEffect={}}}
assert(meleeSource(quake,1,totem).sourceName==nil)
assert(meleeSource(totem,1,quake).sourceName==nil)
assert(meleeSource(quake,1).sourceName=="Earthquake")
