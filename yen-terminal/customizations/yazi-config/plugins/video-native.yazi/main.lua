-- YEN native video previewer
-- Uses yen-vidthumb (AVFoundation) for video preview rendering instead of ffmpeg thumbnails.
-- yen-vidthumb is found via PATH (set by browse wrapper).
--
-- Seek pattern follows Yazi convention:
--   seek() calculates new skip and emits peek with updated value
--   peek() uses job.skip as percentage of video duration
--   preload() caches the default thumbnail (1s)

local M = {}

local function duration_of(path)
    local output = Command("yen-vidthumb"):arg({ path, "--duration" }):output()
    local seconds = output and output.status.success and tonumber(output.stdout)
    return seconds and seconds > 0 and seconds or nil
end

function M:peek(job)
    local start, cache = os.clock(), ya.file_cache(job)
    if not cache then
        return
    end

    local ok, err = self:preload(job)
    if not ok or err then
        return ya.preview_widget(job, err)
    end

    ya.sleep(math.max(0, rt.preview.image_delay / 1000 + start - os.clock()))

    local _, show_err = ya.image_show(cache, job.area)
    ya.preview_widget(job, show_err)
end

function M:seek(job)
    -- Yazi convention: accumulate skip units and re-peek
    -- seek() receives job.units; current skip lives in cx.active.preview.skip
    local h = cx.active.current.hovered
    if h and h.url == job.file.url then
        local new_skip = ya.clamp(0, cx.active.preview.skip + job.units, 100)
        ya.emit("peek", { new_skip, only_if = job.file.url })
    end
end

function M:preload(job)
    local cache = ya.file_cache(job)
    if not cache then
        return true
    end

    local cha = fs.cha(cache)
    if cha and cha.len > 0 then
        return true
    end

    local path, seek = tostring(job.file.path), {}
    if job.skip > 0 then
        local duration = duration_of(path)
        if not duration then
            return true, Err("Failed to get video duration")
        end
        seek = { "--seek", string.format("%.2f", duration * math.min(job.skip, 100) / 100) }
    end

    -- stylua: ignore
    local output, err = Command("yen-vidthumb"):arg({ path, tostring(cache) }):arg(seek):arg({
        "--max-width", rt.preview.max_width,
        "--max-height", rt.preview.max_height,
    }):output()
    if not output then
        return true, Err("Failed to start `yen-vidthumb`, error: %s", err)
    elseif not output.status.success then
        local stderr = output.stderr:gsub("[\r\n]+$", "")
        return false, Err("`yen-vidthumb` exited with error code %s: %s", output.status.code or "?", stderr)
    end
    return true
end

return M
