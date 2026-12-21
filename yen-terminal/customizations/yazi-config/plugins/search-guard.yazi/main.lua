--- @since 26.9.1
-- Starts Yazi's search through the tool named in the key's argument, which
-- YEN does not bundle. Yazi drops the error when it cannot start the tool, so
-- without this check a missing tool looks like a key that does nothing.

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
	ya.emit("search", { via = tool })
end

return M
