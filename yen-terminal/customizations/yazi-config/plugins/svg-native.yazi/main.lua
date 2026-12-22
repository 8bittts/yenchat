-- YEN native SVG previewer
-- Renders through yen-svgthumb, which also inflates gzip-compressed .svgz files.
-- yen-svgthumb is found via PATH (set by browse wrapper).

local M = {}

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

function M:seek() end

function M:preload(job)
    local cache = ya.file_cache(job)
    if not cache then
        return true
    end

    local cha = fs.cha(cache)
    if cha and cha.len > 0 then
        return true
    end

    -- stylua: ignore
    local output, start_err = Command("yen-svgthumb"):arg({
        tostring(job.file.path), tostring(cache),
        "--max-dimension", math.max(rt.preview.max_width, rt.preview.max_height),
    }):output()
    if output and output.status.success then
        return true
    end

    local reason = output and output.stderr:gsub("[\r\n]+$", "") or tostring(start_err)
    return false, Err("SVG preview unavailable: %s", reason)
end

return M
