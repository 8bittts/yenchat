--- @since 26.9.1
-- Starts Yazi's search through the tool named in the key's argument, which
-- YEN does not bundle. Yazi drops the error when it cannot start the tool, so
-- without this check a missing tool looks like a key that does nothing.
-- Yazi 26.9.1 also drops the query of a `search` a plugin emits, so the guard
-- asks for it at the preset prompt's place and emits `search_do`
-- (tests/438-file-browser-external-calls.test.ts).

local M = {}

function M:entry(job)
	local tool = job.args[1]
	local status = Command(tool):arg("--version"):stdout(Command.NULL):stderr(Command.NULL):status()
	if not status then
		return ya.notify {
			title = "Search",
			content = string.format("Install `%s` to search here; YEN does not include it.", tool),
			timeout = 5,
			level = "warn",
		}
	end

	local query, event = ya.input {
		title = string.format("Search via %s:", tool),
		pos = { "top-center", y = 2, w = 50 },
	}
	if event == 1 then
		ya.emit("search_do", { query, via = tool })
	end
end

return M
