// A pid that a test reads from a file or from a command's output and then
// signals. An empty or partial read gives 0 or NaN through Number(), and
// process.kill(0, ...) signals the test's own process group, so a stray
// SIGKILL ends the test worker and its siblings. Pid 1 is launchd, and a
// negative pid names a process group. Only an integer above 1 names one
// process this test may have started.

/** `pid` itself when it names one process; throws otherwise. */
export function checkedPid(pid: number): number {
	if (!Number.isInteger(pid) || pid <= 1)
		throw new Error(`not a pid: ${String(pid)}`);
	return pid;
}

/** The pid in `text`, which must be only digits around whitespace; throws otherwise. */
export function pidIn(text: string): number {
	const trimmed = text.trim();
	if (!/^\d+$/.test(trimmed))
		throw new Error(`not a pid: ${JSON.stringify(text)}`);
	return checkedPid(Number(trimmed));
}
