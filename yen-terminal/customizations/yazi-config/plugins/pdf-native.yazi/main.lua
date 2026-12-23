-- YEN native PDF previewer
-- Uses yen-pdfthumb (PDFKit) instead of pdftoppm.
-- yen-pdfthumb is found via PATH (set by browse wrapper).

local M = {}

function M:peek(job)
    local start, cache = os.clock(), ya.file_cache(job)
    if not cache then
        return
    end

    local ok, err, bound = self:preload(job)
    -- The page has to go down each time, whatever text a file's name puts in the error.
    if bound and bound <= job.skip then
        return ya.emit("peek", { bound - 1, only_if = job.file.url, upper_bound = true })
    elseif not ok or err then
        return ya.preview_widget(job, err)
    end

    ya.sleep(math.max(0, rt.preview.image_delay / 1000 + start - os.clock()))

    local _, show_err = ya.image_show(cache, job.area)
    ya.preview_widget(job, show_err)
end

function M:seek(job)
    -- Yazi convention: accumulate skip units and re-peek.
    local h = cx.active.current.hovered
    if h and h.url == job.file.url then
        local step = ya.clamp(-1, job.units, 1)
        ya.emit("peek", { math.max(0, cx.active.preview.skip + step), only_if = job.file.url })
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

    -- stylua: ignore
    local output, err = Command("yen-pdfthumb"):arg({
        tostring(job.file.path), tostring(cache),
        "--page", job.skip,
        "--max-width", rt.preview.max_width,
        "--max-height", rt.preview.max_height,
    }):output()

    if not output then
        return true, Err("Failed to start `yen-pdfthumb`, error: %s", err)
    elseif not output.status.success then
        -- Past the last page the helper names the number of pages.
        local pages = tonumber(output.stderr:match("page index out of range: %d+ %(pages: (%d+)%)"))
        local stderr = output.stderr:gsub("[\r\n]+$", "")
        return true, Err("`yen-pdfthumb` exited with error code %s: %s", output.status.code or "?", stderr), pages
    end
    return true
end

return M
