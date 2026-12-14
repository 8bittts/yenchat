// A stand-in for the verify copy (tests/279): it starts a shell that waits
// for a probe-go file that never comes, ignoring SIGHUP as a pane shell may
// outlive its app, writes the shell's pid, and exits on SIGTERM without
// ending it, so the shell is reparented and keeps running.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] as string;
const shell = spawn(
	"/bin/zsh",
	[
		"-f",
		"-c",
		`trap '' HUP; while [[ ! -e ${join(dir, "never", "probe-go")} ]]; do /bin/sleep 0.1; done`,
	],
	{ stdio: "ignore", detached: true },
);
shell.unref();
writeFileSync(join(dir, "shell.pid"), String(shell.pid));
process.on("SIGTERM", () => process.exit(0));
setInterval(() => undefined, 1000);
