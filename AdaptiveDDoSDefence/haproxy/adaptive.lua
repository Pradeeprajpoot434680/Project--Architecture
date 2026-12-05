-- ==========================================================
-- Adaptive Resource-Aware DDoS Defence
-- ==========================================================

local STATE_PATH = "/state/thresholds.txt"
local REFRESH_INTERVAL_SECONDS = 1

local THRESHOLD_MIN = 10
local THRESHOLD_MAX = 300
local THRESHOLD_MIN_GAP = 10

-- Valid initial thresholds
local FALLBACK_THRESHOLDS = {
    t1 = 192,
    t2 = 230,
    t3 = 240
}

local thresholds = {
    t1 = FALLBACK_THRESHOLDS.t1,
    t2 = FALLBACK_THRESHOLDS.t2,
    t3 = FALLBACK_THRESHOLDS.t3
}

local thresholdsSource = "builtin-default"
local lastRefreshProblem = nil

-- ==========================================================
-- LOGGING HELPERS
-- ==========================================================

local function log_core(msg)

    if core ~= nil and core.log ~= nil then

        pcall(function()
            core.log(core.info, msg)
        end)

    else

        print("[adaptive] " .. msg)

    end

end

local function txn_info(txn, msg)

    local ok = pcall(function()
        txn:Info("[adaptive] " .. msg)
    end)

    if not ok then
        log_core(msg)
    end

end

-- ==========================================================
-- VALIDATE THRESHOLDS
-- ==========================================================

local function parse_thresholds(text)

    if type(text) ~= "string" then
        return nil
    end

    local raw1, raw2, raw3 = text:match(
        "^%s*(-?%d+)%s+(-?%d+)%s+(-?%d+)%s*$"
    )

    if raw1 == nil then
        return nil
    end

    local t1 = tonumber(raw1)
    local t2 = tonumber(raw2)
    local t3 = tonumber(raw3)

    -- Validate minimum and maximum
    if t1 < THRESHOLD_MIN or t3 > THRESHOLD_MAX then
        return nil
    end

    -- Validate ordering
    if not (t1 < t2 and t2 < t3) then
        return nil
    end

    -- Validate minimum gap
    if t2 - t1 < THRESHOLD_MIN_GAP then
        return nil
    end

    if t3 - t2 < THRESHOLD_MIN_GAP then
        return nil
    end

    return {
        t1 = t1,
        t2 = t2,
        t3 = t3
    }

end

-- ==========================================================
-- READ THRESHOLD FILE
-- ==========================================================

local function read_threshold_file()

    local fh, openerr = io.open(STATE_PATH, "r")

    if fh == nil then
        return nil, "open failed: " .. tostring(openerr)
    end

    local content = fh:read("*a")

    fh:close()

    local parsed = parse_thresholds(content)

    if parsed == nil then
        return nil, "invalid threshold values"
    end

    return parsed

end

-- ==========================================================
-- APPLY NEW THRESHOLDS
-- ==========================================================

local function apply_thresholds(next_values, source)

    if next_values == nil then
        return false
    end

    local changed =
           next_values.t1 ~= thresholds.t1
        or next_values.t2 ~= thresholds.t2
        or next_values.t3 ~= thresholds.t3

    thresholds = next_values
    thresholdsSource = source

    if changed then

        log_core(string.format(
            "thresholds updated: T1=%d T2=%d T3=%d source=%s",
            thresholds.t1,
            thresholds.t2,
            thresholds.t3,
            thresholdsSource
        ))

    end

    return changed

end

-- ==========================================================
-- REFRESH THRESHOLDS
-- ==========================================================

local function refresh_once()

    local parsed, reason = read_threshold_file()

    if parsed ~= nil then

        lastRefreshProblem = nil

        apply_thresholds(parsed, "file")

    else

        local msg = string.format(
            "threshold refresh failed: %s; " ..
            "retaining T1=%d T2=%d T3=%d source=%s",
            tostring(reason),
            thresholds.t1,
            thresholds.t2,
            thresholds.t3,
            thresholdsSource
        )

        if msg ~= lastRefreshProblem then

            lastRefreshProblem = msg

            log_core(msg)

        end

    end

end

-- ==========================================================
-- BACKGROUND REFRESH TASK
-- ==========================================================

local function refresh_task()

    while true do

        local ok, err = pcall(refresh_once)

        if not ok then

            log_core(
                "threshold refresh error: " .. tostring(err)
            )

        end

        core.sleep(REFRESH_INTERVAL_SECONDS)

    end

end

-- Load thresholds during startup
refresh_once()

-- Refresh thresholds every second
core.register_task(refresh_task)

-- ==========================================================
-- BACKEND CLASSIFICATION
-- ==========================================================

core.register_action(
    "select_backend",
    { "http-req" },

    function(txn)

        -- Actual network source IP
        local source_ip = tostring(
            txn:get_var("txn.source_ip") or "unknown"
        )

        -- Forwarded IP for tracing
        local forwarded_ip = tostring(
            txn:get_var("txn.forwarded_ip") or "missing"
        )

        -- Effective tracked client IP
        local client_ip = tostring(
            txn:get_var("txn.client_ip") or "unknown"
        )

        -- Request rate from HAProxy stick table
        local rate = tonumber(
            txn:get_var("txn.rate")
        ) or 0

        if rate < 0 then
            rate = 0
        end

        -- Current thresholds
        local t1 = thresholds.t1
        local t2 = thresholds.t2
        local t3 = thresholds.t3

        -- Default backend
        local band = 1

        -- Adaptive classification
        if rate >= t3 then

            band = 4

        elseif rate >= t2 then

            band = 3

        elseif rate >= t1 then

            band = 2

        else

            band = 1

        end

        -- Pass selected band to HAProxy
        txn:set_var("txn.band", band)

        -- Detailed classification log
        txn_info(txn, string.format(
            "source_ip=%s " ..
            "forwarded_ip=%s " ..
            "client_ip=%s " ..
            "rate=%d " ..
            "T1=%d T2=%d T3=%d " ..
            "band=%d backend=c%d",

            source_ip,
            forwarded_ip,
            client_ip,
            rate,
            t1,
            t2,
            t3,
            band,
            band
        ))

    end
)


-- --[[ adaptive.lua - HAProxy Lua integration for the adaptive resource-aware
-- DDoS defense prototype.

-- Responsibilities:
--   1. Register the "select_backend" HTTP request action. HAProxy stores the
--      tracked per-source-IP request rate in txn.rate (see haproxy.cfg);
--      registered Lua actions cannot take sample arguments in HAProxy 3.2,
--      so the hand-off goes through transaction variables.
--   2. Select the routing band per request using the CURRENT thresholds:
--        band 1 -> b_c1   rate <  T1
--        band 2 -> b_c2   T1 <= rate < T2
--        band 3 -> b_c3   T2 <= rate < T3
--        band 4 -> b_c4   rate >= T3
--      and store it in the transaction variable "txn.band", which haproxy.cfg
--      consumes with use_backend.
--   3. A background task refreshes T1/T2/T3 from /state/thresholds.txt about
--      once per second. NO file I/O happens inside the per-request action.

-- Validated against HAProxy 3.2 with Lua support (official haproxy:3.2 image):
-- core.register_action, core.register_task, core.sleep, txn:set_var, txn:Info.
-- Lua validation rules: three integers, strictly increasing, all positive.
-- When the file is unreadable or invalid, the last valid values are retained.
-- ]]

-- local STATE_PATH = "/state/thresholds.txt"
-- local REFRESH_INTERVAL_SECONDS = 1
-- local FALLBACK_THRESHOLDS = { t1 = 190, t2 = 300, t3 = 350 }
-- local THRESHOLD_MIN = 10
-- local THRESHOLD_MAX = 300
-- local THRESHOLD_MIN_GAP = 10

-- local thresholds = {
--   t1 = FALLBACK_THRESHOLDS.t1,
--   t2 = FALLBACK_THRESHOLDS.t2,
--   t3 = FALLBACK_THRESHOLDS.t3
-- }
-- local thresholdsSource = "builtin-default"
-- local lastRefreshProblem = nil

-- -- --------------------------------------------------------------------------
-- -- Logging helpers. Task context has no transaction object, so fall back to
-- -- core.log/print there. pcall keeps a logging hiccup from killing a request.
-- -- --------------------------------------------------------------------------

-- local function log_core(msg)
--   if core ~= nil and core.log ~= nil then
--     pcall(function() core.log(core.info, msg) end)
--   else
--     print("[adaptive] " .. msg)
--   end
-- end

-- local function txn_info(txn, msg)
--   local ok = pcall(function() txn:Info("[adaptive] " .. msg) end)
--   if not ok then
--     log_core(msg)
--   end
-- end

-- -- --------------------------------------------------------------------------
-- -- Threshold file parsing and refresh task
-- -- --------------------------------------------------------------------------

-- -- Parse "T1 T2 T3"; return a table only when all three are positive integers
-- -- in strictly increasing order, otherwise nil.
-- local function parse_thresholds(text)
--   if type(text) ~= "string" then
--     return nil
--   end
--   local raw1, raw2, raw3 = text:match("^%s*(-?%d+)%s+(-?%d+)%s+(-?%d+)%s*$")
--   if raw1 == nil then
--     return nil
--   end
--   local t1, t2, t3 = tonumber(raw1), tonumber(raw2), tonumber(raw3)
--   if t1 < THRESHOLD_MIN or t3 > THRESHOLD_MAX then
--     return nil
--   end
--   if not (t1 < t2 and t2 < t3
--       and t2 - t1 >= THRESHOLD_MIN_GAP
--       and t3 - t2 >= THRESHOLD_MIN_GAP) then
--     return nil
--   end
--   return { t1 = t1, t2 = t2, t3 = t3 }
-- end

-- local function read_threshold_file()
--   local fh, openerr = io.open(STATE_PATH, "r")
--   if fh == nil then
--     return nil, "open failed: " .. tostring(openerr)
--   end
--   local content = fh:read("*a")
--   fh:close()
--   local parsed = parse_thresholds(content)
--   if parsed == nil then
--     return nil, "malformed or unordered values"
--   end
--   return parsed
-- end

-- local function apply_thresholds(next_values, source)
--   if next_values == nil then
--     return false
--   end
--   local changed = next_values.t1 ~= thresholds.t1
--     or next_values.t2 ~= thresholds.t2
--     or next_values.t3 ~= thresholds.t3
--   thresholds = next_values
--   thresholdsSource = source
--   if changed then
--     log_core(string.format(
--       "thresholds updated: T1=%d T2=%d T3=%d (source=%s)",
--       next_values.t1, next_values.t2, next_values.t3, source))
--   end
--   return true
-- end

-- -- Synchronous refresh; called by the background task and once at load time.
-- local function refresh_once()
--   local parsed, reason = read_threshold_file()
--   if parsed ~= nil then
--     lastRefreshProblem = nil
--     local changed = apply_thresholds(parsed, "file")
--     log_core(string.format(
--       "threshold-refresh status=success applied=%s T1=%d T2=%d T3=%d source=file",
--       tostring(changed), parsed.t1, parsed.t2, parsed.t3))
--   else
--     local msg = string.format(
--       "threshold file unavailable or invalid (%s); " ..
--       "keeping last valid values T1=%d T2=%d T3=%d (source=%s)",
--       tostring(reason), thresholds.t1, thresholds.t2, thresholds.t3,
--       thresholdsSource)
--     if msg ~= lastRefreshProblem then
--       lastRefreshProblem = msg
--       log_core(msg)
--     end
--   end
-- end

-- local function refresh_task()
--   while true do
--     local ok, err = pcall(refresh_once)
--     if not ok then
--       log_core("threshold-refresh status=error message=" .. tostring(err))
--     end
--     core.sleep(REFRESH_INTERVAL_SECONDS)
--   end
-- end

-- -- Load thresholds immediately at startup so early requests never run on
-- -- builtin defaults unnecessarily.
-- refresh_once()
-- core.register_task(refresh_task)

-- -- --------------------------------------------------------------------------
-- -- Per-request routing action
-- -- --------------------------------------------------------------------------

-- core.register_action("select_backend", { "http-req" }, function(txn)
--   local r = tonumber(txn:get_var("txn.rate")) or 0
--   if r < 0 then
--     r = 0
--   end

--   -- Source-IP classification policy (NOT a per-request quota policy):
--   local band = 1
--   if r >= thresholds.t3 then
--     band = 4
--   elseif r >= thresholds.t2 then
--     band = 3
--   elseif r >= thresholds.t1 then
--     band = 2
--   end

--   txn:set_var("txn.band", band)
--   txn_info(txn, string.format(
--     "src-rate=%d band=%d thresholds=[T1=%d T2=%d T3=%d]",
--     r, band, thresholds.t1, thresholds.t2, thresholds.t3))
-- end)
