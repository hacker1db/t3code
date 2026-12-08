/**
 * Runs first in every fresh Lua state. It keeps private references to `load` and friends, strips
 * the standard library down to the sandbox, installs `zerobit` and a `require` confined to the
 * config directory, runs the entry file and returns its value encoded as JSON (`luaJson.ts`).
 */
export const BOOTSTRAP_LUA = String.raw`
local native = __zb_native
__zb_native = nil

local load, setmetatable, type, pairs, next, error, pcall, tostring =
  load, setmetatable, type, pairs, next, error, pcall, tostring
local string_format, math_type, math_huge = string.format, math.type, math.huge

io = nil
debug = nil
package = nil
dofile = nil
loadfile = nil
_G.load = nil
coroutine = nil
print = nil
collectgarbage = nil
string.dump = nil
local os_clock, os_date, os_difftime, os_time = os.clock, os.date, os.difftime, os.time
os = { clock = os_clock, date = os_date, difftime = os_difftime, time = os_time }

local weak = { __mode = "k" }
local origins = setmetatable({}, weak)
local locked = setmetatable({}, weak)
local boxes = setmetatable({}, weak)

local function lock(value)
  if type(value) == "table" then
    if boxes[value] == nil then locked[value] = true end
    return value
  end
  if value == nil then error("zerobit.lock: a value is required", 2) end
  local box = setmetatable({}, {
    __metatable = "zerobit.locked",
    __newindex = function() error("cannot modify a locked value", 2) end,
  })
  boxes[box] = value
  return box
end

local function is_sequence(t)
  local n = #t
  if n == 0 then return false end
  local count = 0
  for _ in next, t do count = count + 1 end
  return count == n
end

local function merge2(a, b)
  if type(a) ~= "table" or type(b) ~= "table" or boxes[a] ~= nil or boxes[b] ~= nil
    or is_sequence(a) or is_sequence(b) then
    return b
  end
  local out = {}
  for k, v in next, a do out[k] = v end
  for k, v in next, b do out[k] = merge2(out[k], v) end
  if locked[a] or locked[b] then locked[out] = true end
  if origins[a] then origins[out] = origins[a] end
  return out
end

local function merge(...)
  local count = select("#", ...)
  local out = nil
  for i = 1, count do
    local value = select(i, ...)
    if value ~= nil then
      if type(value) ~= "table" then error("zerobit.merge: argument #" .. i .. " is not a table", 2) end
      out = out == nil and value or merge2(out, value)
    end
  end
  return out or {}
end

local function check_string(fn, value)
  if type(value) ~= "string" then error("zerobit." .. fn .. ": expected a string", 3) end
  return value
end

local api = {
  host = native.host,
  hostname = native.hostname,
  os = native.os,
  arch = native.arch,
  channel = native.channel,
  home = native.home,
  config_dir = native.config_dir,
  data_dir = native.data_dir,
  lock = lock,
  merge = merge,
  env = function(name) return native.env(check_string("env", name)) end,
  expand_path = function(p) return native.expand_path(check_string("expand_path", p)) end,
  path_exists = function(p) return native.path_exists(check_string("path_exists", p)) end,
  is_file = function(p) return native.is_file(check_string("is_file", p)) end,
  is_executable = function(p) return native.is_executable(check_string("is_executable", p)) end,
  which = function(cmd) return native.which(check_string("which", cmd)) end,
  glob = function(pattern) return native.glob(check_string("glob", pattern)) end,
  secret = function(provider, reference)
    return { provider = check_string("secret", provider), reference = check_string("secret", reference) }
  end,
}
zerobit = setmetatable({}, {
  __index = api,
  __newindex = function() error("zerobit is read-only", 2) end,
  __metatable = false,
})
zb = zerobit

local loaded = {}
local LOADING = {}
require = function(name)
  if type(name) ~= "string" then error("bad argument #1 to 'require' (string expected)", 2) end
  local cached = loaded[name]
  if cached == LOADING then error("circular require of '" .. name .. "'", 2) end
  if cached ~= nil then return cached end
  local found = native.resolve(name)
  if found.error then error(found.error, 2) end
  local chunk, err = load(found.source, "@" .. found.chunk, "t", _G)
  if not chunk then error(err, 0) end
  loaded[name] = LOADING
  local ok, value = pcall(chunk, name, found.path)
  if not ok then
    loaded[name] = nil
    error(value, 0)
  end
  if value == nil then value = true end
  if type(value) == "table" and origins[value] == nil then origins[value] = found.path end
  loaded[name] = value
  return value
end

local escapes = {
  ['"'] = '\\"', ['\\'] = '\\\\', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t',
  ['\b'] = '\\b', ['\f'] = '\\f',
}
local function quote(s)
  return '"' .. s:gsub('[%c"\\]', function(c)
    return escapes[c] or string_format("\\u%04x", c:byte())
  end) .. '"'
end

local files, file_index = {}, {}
local function file_ref(path)
  local index = file_index[path]
  if not index then
    files[#files + 1] = path
    index = #files
    file_index[path] = index
  end
  return index
end

local visiting = {}
local function encode(value, path, depth, out)
  local kind = type(value)
  if value == nil then
    out[#out + 1] = "null"
  elseif kind == "boolean" then
    out[#out + 1] = value and "true" or "false"
  elseif kind == "number" then
    if value ~= value or value == math_huge or value == -math_huge then
      error(path .. ": numbers must be finite", 0)
    end
    out[#out + 1] = math_type(value) == "integer" and string_format("%d", value)
      or string_format("%.17g", value)
  elseif kind == "string" then
    out[#out + 1] = quote(value)
  elseif kind == "table" then
    if depth > 32 then error(path .. ": tables nest deeper than 32 levels", 0) end
    local boxed = boxes[value]
    if boxed ~= nil then
      out[#out + 1] = '{"l":1,"v":'
      encode(boxed, path, depth + 1, out)
      out[#out + 1] = "}"
      return
    end
    if visiting[value] then error(path .. ": the table refers to itself", 0) end
    visiting[value] = true
    out[#out + 1] = '{"e":['
    local first = true
    for k, v in next, value do
      local key_kind = type(k)
      local is_integer = key_kind == "number" and math_type(k) == "integer"
      if key_kind ~= "string" and not is_integer then
        error(path .. ": keys must be strings or integers, not " .. key_kind, 0)
      end
      if not first then out[#out + 1] = "," end
      first = false
      out[#out + 1] = "["
      out[#out + 1] = is_integer and string_format("%d", k) or quote(k)
      out[#out + 1] = ","
      encode(v, path .. "." .. tostring(k), depth + 1, out)
      out[#out + 1] = "]"
    end
    out[#out + 1] = "]"
    if locked[value] then out[#out + 1] = ',"l":1' end
    local origin = origins[value]
    if origin then out[#out + 1] = ',"f":' .. file_ref(origin) end
    out[#out + 1] = "}"
    visiting[value] = nil
  else
    error(path .. ": a " .. kind .. " cannot be stored in the config", 0)
  end
end

local entry, err = load(native.entry_source, "@" .. native.entry_chunk, "t", _G)
if not entry then error(err, 0) end
local result = entry()
if type(result) == "table" and origins[result] == nil then origins[result] = native.entry_path end
local out = {}
encode(result, "config", 0, out)
local encoded_files = {}
for i = 1, #files do encoded_files[i] = quote(files[i]) end
return '{"value":' .. table.concat(out) .. ',"files":[' .. table.concat(encoded_files, ",") .. "]}"
`;
