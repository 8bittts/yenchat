-- YEN code preview guard
-- Uses built-in `code` preview for normal files, but downgrades very large or
-- minified text files to a plain wrapped preview to keep rendering responsive.

local M = {}

local MAX_CODE_BYTES = 1024 * 1024
local SAMPLE_BYTES = 64 * 1024
local MAX_PLAIN_BYTES = 256 * 1024
local MINIFIED_LINE_THRESHOLD = 1200
local MINIFIED_NEWLINE_LIMIT = 12

local function readable_size(bytes)
    if bytes >= 1024 * 1024 then
        return string.format("%.1f MB", bytes / (1024 * 1024))
    end
    return string.format("%.1f KB", bytes / 1024)
end

--- Why a file gets the plain preview, and its size; nil for a normal file.
local function plain_reason(path)
    local f = io.open(path, "rb")
    if not f then
        return nil
    end

    local size = f:seek("end") or 0
    f:seek("set", 0)
    local sample = size <= MAX_CODE_BYTES and f:read(SAMPLE_BYTES) or ""
    f:close()

    if size > MAX_CODE_BYTES then
        return "large file", size
    end

    local newlines, longest, from = 0, 0, 1
    while newlines <= MINIFIED_NEWLINE_LIMIT do
        local at = sample:find("\n", from, true)
        longest = math.max(longest, (at or #sample + 1) - from)
        if not at then
            return longest >= MINIFIED_LINE_THRESHOLD and "minified content" or nil, size
        end
        newlines, from = newlines + 1, at + 1
    end
end

-- The pane does not wrap, so a line is cut at `width` bytes: a character never
-- takes more columns than bytes. A cut moves back to the start of a character.
local function append_wrapped(lines, text, limit, width)
    if text == "" then
        lines[#lines + 1] = ""
        return
    end

    local i = 1
    while i <= #text and #lines < limit do
        local stop = i + width
        for back = 0, 3 do
            local b = text:byte(stop - back)
            if stop - back > i and (not b or b < 0x80 or b > 0xBF) then
                stop = stop - back
                break
            end
        end
        lines[#lines + 1] = text:sub(i, stop - 1)
        i = stop
    end
end

--- The first `limit` lines of the plain preview.
local function plain_lines(path, reason, size, limit, width)
    local f = io.open(path, "rb")
    if not f then
        return { "Unable to open file for preview." }
    end

    local data = f:read(MAX_PLAIN_BYTES) or ""
    local has_more = f:read(1) ~= nil
    f:close()

    local lines = {
        string.format("Plain preview (%s, %s).", reason, readable_size(size)),
        "Syntax highlighting disabled for responsiveness.",
        "",
    }

    local from = 1
    while from <= #data and #lines < limit do
        local at = data:find("\n", from, true) or #data + 1
        local line = data:sub(from, at - 1):gsub("\r", ""):gsub("\t", "    ")
        append_wrapped(lines, line, limit, width)
        from = at + 1
    end

    if has_more and #lines < limit then
        lines[#lines + 1] = ""
        lines[#lines + 1] = string.format("… truncated after %s of data", readable_size(MAX_PLAIN_BYTES))
    end

    return lines
end

function M:peek(job)
    local path = tostring(job.file.path)
    local reason, size = plain_reason(path)
    if not reason then
        return require("code"):peek(job)
    end

    local limit = job.skip + job.area.h
    local lines = plain_lines(path, reason, size, limit, math.max(1, job.area.w))
    if job.skip > 0 and #lines < limit then
        return ya.emit("peek", { math.max(0, #lines - job.area.h), only_if = job.file.url, upper_bound = true })
    end

    ya.preview_widget(job, ui.Text({ table.unpack(lines, job.skip + 1, math.min(#lines, limit)) }):area(job.area))
end

function M:seek(job)
    require("code"):seek(job)
end

return M
