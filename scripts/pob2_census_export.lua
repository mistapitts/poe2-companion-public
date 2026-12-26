-- Called inside the existing Headless Lua runtime, not a standalone PoB launcher.
-- Exports normalized, non-proprietary switch metadata only. No profile or network reads.
local M = {}
function M.export(configOptions)
  local output, seen = {}, {}
  for _, row in ipairs(configOptions or {}) do
    local kind = row.type == "check" and "bool"
      or (row.type == "float" or row.type == "integer" or row.type == "count" or row.type == "countAllowZero") and "number"
      or row.type == "list" and "list"
    if kind and type(row.var) == "string" and row.var:match("^[a-zA-Z][a-zA-Z0-9_]*$") and not seen[row.var] then
      local values = {}
      if kind == "list" then
        for _, value in ipairs(row.list or {}) do
          if type(value) == "string" then values[#values + 1] = value end
        end
      end
      seen[row.var] = true
      output[#output + 1] = { var=row.var, type=kind, pobType=row.type, allowZero=row.type=="countAllowZero",
        min=tonumber(row.min), max=tonumber(row.max), allowedValues=values,
        condition=row.ifCond, enemyCondition=row.ifEnemyCond, multiplier=row.ifMult }
    end
  end
  table.sort(output, function(a,b) return a.var < b.var end)
  return { schemaVersion=1, switches=output }
end
return M
