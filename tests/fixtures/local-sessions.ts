import { afterAll, describe, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { requireGeneratedPath } from "../../scripts/rebuild/lib/generated-tree";
import {
	allowLongRuns,
	RUN_LIMIT_MS,
	repoRoot,
	sessionEnvironment,
	yen,
} from "./sessions-remote-harness";

// Sessions of the real vendored zmx for one test file, in a home and a session
// folder of their own. No run reaches the tester's sessions, session folder or
// shell startup files.

export const zmx = join(repoRoot, "yen-terminal/customizations/vendor/zmx/zmx");

export class LocalSessions {
	// Under /tmp, because a Unix socket path caps at 104 bytes.
	readonly root = mkdtempSync("/tmp/yst-");
	readonly directory = join(this.root, "z");

	constructor() {
		allowLongRuns();
		mkdirSync(this.directory, { mode: 0o700 });
		// Without one, an interactive zsh offers to write it.
		writeFileSync(join(this.root, ".zshrc"), "");
	}

	environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
		return sessionEnvironment(this.root, { SHELL: "/bin/zsh", ...extra });
	}

	private run(command: string, args: string[], extra: Record<string, string>) {
		return spawnSync(command, args, {
			encoding: "utf8",
			env: this.environment(extra),
			timeout: RUN_LIMIT_MS,
		});
	}

	zmx(args: string[], extra: Record<string, string> = {}) {
		const own = { ZMX_DIR: this.directory, ZMX_DIR_MODE: "0700" };
		return this.run(zmx, args, { ...own, ...extra });
	}

	yen(args: string[], extra: Record<string, string> = {}) {
		const own = { YEN_SESSIONS_DIR: this.directory };
		return this.run(yen, ["sessions", ...args], { ...own, ...extra });
	}

	private names(): string[] {
		const { stdout } = this.zmx(["ls", "--short"]);
		return stdout.split("\n").filter((name) => name !== "");
	}

	/// Start a detached session and wait until zmx lists it.
	start(name: string, ...command: string[]) {
		const run = this.zmx(["run", name, "-d", ...command]);
		if (run.status !== 0) throw new Error(`zmx run ${name}: ${run.stderr}`);
		for (const end = Date.now() + 30_000; !this.names().includes(name); ) {
			if (Date.now() > end) throw new Error(`zmx does not list ${name}`);
			Bun.sleepSync(50);
		}
	}

	/// Whether the session's socket goes, given 20 seconds.
	ended(name: string): boolean {
		const socket = join(this.directory, name);
		const end = Date.now() + 20_000;
		while (existsSync(socket) && Date.now() < end) Bun.sleepSync(50);
		return !existsSync(socket);
	}

	/// A session folder beside the usual one, with these modes.
	folder(name: string, modes: { own: number; logs: number; bin: number }) {
		const directory = join(this.root, name);
		for (const [path, mode] of [
			[join(directory, "logs"), modes.logs],
			[join(directory, "bin"), modes.bin],
			[directory, modes.own],
		] as const) {
			mkdirSync(path, { recursive: true });
			chmodSync(path, mode);
		}
		return directory;
	}

	/// End what still runs, also after a test that failed, and remove the folder.
	end() {
		if (existsSync(zmx))
			for (const name of this.names()) this.zmx(["kill", name, "--force"]);
		rmSync(this.root, { recursive: true, force: true });
	}
}

/// The tests of one file that need the vendored zmx. Without it the first test
/// fails, unless the opt-out is set, and the others are skipped.
export function describeWithZmx(
	title: string,
	tests: (sessions: LocalSessions, zmxTest: typeof test) => void,
) {
	describe(title, () => {
		const sessions = new LocalSessions();
		afterAll(() => sessions.end(), 60_000);
		test("the vendored zmx is present", () => {
			requireGeneratedPath(
				zmx,
				"the zmx session tests",
				"run scripts/48-vendor-zmx.sh",
			);
		});
		tests(sessions, existsSync(zmx) ? test : (test.skip as typeof test));
	});
}
