-- Deterministic scan fixture. Only the module named on the command line is loaded.
-- Run with an already approved LuaJIT on an offline synthetic-verification host.
local scanner = dofile(assert(arg[1], "Pass overlay/pob-headless/coach_synergy.lua"))
local pack = { stateGraph={}, switches={}, stacks={} }

local function close(actual, expected)
  assert(type(actual)=="number" and math.abs(actual-expected)<0.000001,
    "expected "..tostring(expected)..", got "..tostring(actual))
end

local function run(output, slim, workMs)
  local now = 0
  local originalClock = os.clock
  local originalInput = { conditionEnemyShocked=false, multiplierWitheredStackCount=5 }
  local build = {
    configTab={ input=originalInput, varControls={} }, spec={ allocNodes={}, nodes={} },
    skillsTab={ socketGroupList={{enabled=true},{enabled=true}} }, mainSocketGroup=1,
    itemsTab={ activeItemSet={ weaponSet=1 } },
  }
  os.clock = function() return now/1000 end
  local ok, out = pcall(scanner.scan, pack, build, {
    slimMode=slim, socketGroupIndex=2,
    saveSelection=function() return build.mainSocketGroup end,
    restoreSelection=function(v) build.mainSocketGroup=v end,
    setupScenario=function() originalInput.conditionEnemyShocked=true; build.itemsTab.activeItemSet.weaponSet=2 end,
    select=function(group) build.mainSocketGroup=group end,
    calculator=function()
      now=now+(workMs or 0)
      return function() return output end, output
    end,
    rebuild=function() end,
  })
  os.clock=originalClock
  assert(ok,out)
  assert(out.ok and out.stateRestored)
  assert(out.socketGroupIndex==2)
  assert(build.configTab.input==originalInput)
  assert(originalInput.conditionEnemyShocked==false and originalInput.multiplierWitheredStackCount==5)
  assert(build.mainSocketGroup==1 and build.itemsTab.activeItemSet.weaponSet==1)
  return out
end

local minion=run({ Minion={ CombinedDPS=34.9, AverageDamage=60 } }, false)
close(minion.baseline.dps,34.9)
assert(minion.baseline.metricLabel=="DPS")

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
print("RC2 synthetic Lua fixture passed (5 cases)")
