-- YEN native archive previewer
-- Uses macOS bsdtar/libarchive instead of 7zip.

local M = {}
local MAX_INDEXED_ENTRIES = 5000
local MAX_STDERR_LINES = 80

local function trim_eol(s)
    return (s:gsub("[\r\n]+$", ""))
end

local function normalize_entry(raw)
    local path = trim_eol(raw):gsub("^%./", "")
    if path == "." or path == "__MACOSX" or path:sub(1, 9) == "__MACOSX/" then
        return nil
    end

    local is_dir = path:sub(-1) == "/"
    if is_dir then
        path = path:sub(1, -2)
    end
    if path == "" then
        return nil
    end

    return path, is_dir
end

--- A key that puts a folder right before its own entries. Lua compares the parts
--- between zero bytes one by one, in the order of the user's language, which can
--- call 2 names equal (any 2 kanji on macOS), so the bytes of each name follow it.
local function sort_key(entry)
    return (entry:gsub("([^/]+)/?", function(name)
        return name .. "\0" .. ("%03d"):rep(#name):format(name:byte(1, -1)) .. "\0"
    end))
end

local function listing_error(stderr)
    local s = stderr:lower()
    local encrypted = s:find("encrypted", 1, true)
    if encrypted and s:find("currently not supported", 1, true) then
        return Err("Encrypted 7z headers are unsupported by native backend (`bsdtar`)")
    elseif encrypted or s:find("passphrase", 1, true) or s:find("password", 1, true) then
        return Err("File list in this archive is password-protected or unsupported by native backend")
    end
    return Err("bsdtar errored while listing files:\n%s", stderr)
end

function M.treelize(files, parents, f)
    while #parents > 0 and not f.path:starts_with(parents[#parents]) do
        parents[#parents] = nil
    end

    -- The parent of a top-level path is an empty path, which is no folder.
    local buf, it = {}, f.path.parent
    while it and #it ~= 0 and it ~= parents[#parents] do
        buf[#buf + 1], it = it, it.parent
    end
    for i = #buf, 1, -1 do
        files[#files + 1] = { path = buf[i], depth = #parents, is_dir = true }
        parents[#parents + 1] = buf[i]
    end

    f.depth = #parents
    if not f.is_dir then
        files[#files + 1] = f
    elseif f.path ~= parents[#parents] then
        files[#files + 1], parents[#parents + 1] = f, f.path
    end
end

function M.list_archive(path)
    local child, err = Command("bsdtar")
        :arg({ "-tf", tostring(path) })
        :stdout(Command.PIPED)
        :stderr(Command.PIPED)
        :spawn()
    if not child then
        return {}, Err("Failed to start `bsdtar`, error: %s", err)
    end

    local indexed, flat, stderr = {}, {}, {}
    while #flat < MAX_INDEXED_ENTRIES do
        local next, event = child:read_line()
        if event == 0 then
            local entry, is_dir = normalize_entry(next)
            if entry and not indexed[entry] then
                local file = { path = Path.os(entry), is_dir = is_dir, order = sort_key(entry) }
                indexed[entry], flat[#flat + 1] = file, file
            elseif entry and is_dir then
                indexed[entry].is_dir = true
            end
        elseif event == 1 then
            if #stderr < MAX_STDERR_LINES then
                stderr[#stderr + 1] = trim_eol(next)
            end
        else
            break
        end
    end

    child:start_kill()

    table.sort(flat, function(a, b)
        return a.order < b.order
    end)

    local files, parents = {}, {}
    for _, file in ipairs(flat) do
        M.treelize(files, parents, file)
    end

    if #stderr > 0 and #files == 0 then
        return {}, listing_error(table.concat(stderr, "\n"))
    end

    return files, nil
end

function M:peek(job)
    local limit = job.area.h
    local files, err = self.list_archive(job.file.path)
    if err then
        return ya.preview_widget(job, err)
    elseif job.skip > 0 and #files < job.skip + limit then
        return ya.emit("peek", { math.max(0, #files - limit), only_if = job.file.url, upper_bound = true })
    elseif #files == 0 then
        return ya.preview_widget(job, ui.Text({ "(empty archive)" }):area(job.area))
    end

    local left = {}
    for i = job.skip + 1, math.min(#files, job.skip + limit) do
        local f = files[i]
        -- th.icon:match replaced File:icon(), which now raises a deprecation
        -- notice over the browser.
        local icon = th.icon:match(File({
            url = Url(f.path),
            cha = Cha { mode = tonumber(f.is_dir and "40700" or "100644", 8) },
        }))

        if icon then
            left[#left + 1] = ui.Span(" " .. icon.text .. " "):style(icon.style)
        else
            left[#left + 1] = " "
        end

        left[#left] = ui.Line {
            string.rep(" │", f.depth),
            left[#left],
            -- A path such as "/" or ".." has no `name`.
            ui.truncate(f.path.name or tostring(f.path), {
                rtl = true,
                max = math.max(0, job.area.w - f.depth * 2 - ui.width(left[#left])),
            }),
        }
    end

    ya.preview_widget(job, ui.Text(left):area(job.area))
end

function M:seek(job)
    require("code"):seek(job)
end

return M
