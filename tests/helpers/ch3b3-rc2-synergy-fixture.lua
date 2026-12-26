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
