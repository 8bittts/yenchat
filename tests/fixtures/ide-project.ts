import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CliBundle } from "./cli-bundle";

/** A project with a home, a state folder and a PATH of its own, for `yen ide`. */
export class IdeProject extends CliBundle {
	readonly project = join(this.root, "project");
	readonly state = join(this.root, "state");

	constructor(dir: string) {
		super(dir);
		mkdirSync(this.project);
	}

	write(files: Record<string, string>, root = this.project): void {
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		}
	}

	git(args: string[], cwd = this.project): string {
		const r = spawnSync("/usr/bin/git", args, {
			cwd,
			encoding: "utf8",
			env: {
				GIT_AUTHOR_EMAIL: "a@example.com",
				GIT_AUTHOR_NAME: "A",
				GIT_COMMITTER_EMAIL: "a@example.com",
				GIT_COMMITTER_NAME: "A",
				GIT_CONFIG_GLOBAL: "/dev/null",
				HOME: this.home,
				NODE_ENV: "test",
				PATH: "/usr/bin:/bin",
			},
		});
		if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
		return r.stdout.trim();
	}

	/** A repository with everything in the project committed on `main`. */
	commit(cwd = this.project): void {
		this.git(["init", "-q", "-b", "main"], cwd);
		this.git(["add", "-A"], cwd);
		this.git(["commit", "-q", "--allow-empty", "-m", "start"], cwd);
	}

	/** A PATH with the system's tools and the stand-ins, but not `names`. */
	without(...names: string[]): string {
		const dir = join(this.root, `without-${names.join("-")}`);
		mkdirSync(dir);
		for (const from of ["/bin", "/usr/bin", "/usr/sbin"])
			for (const name of readdirSync(from))
				if (!(names.includes(name) || existsSync(join(dir, name))))
					symlinkSync(join(from, name), join(dir, name));
		return `${this.path}:${dir}`;
	}

	private environment(env: Record<string, string>): Record<string, string> {
		return {
			GIT_CONFIG_GLOBAL: "/dev/null",
			YEN_IDE_STATE_DIR: this.state,
			YEN_IDE_VERIFY_LOGIN_SHELL: "0",
			...env,
		};
	}

	ide(
		args: string[],
		over: { cwd?: string; env?: Record<string, string>; input?: string } = {},
	): SpawnSyncReturns<string> {
		return this.run(["ide", ...args], {
			cwd: over.cwd ?? this.project,
			env: this.environment(over.env ?? {}),
			input: over.input ?? "",
		});
	}

	/** `yen ide` on a terminal whose user types `answer` and Return. */
	ideOnTerminal(args: string[], answer: string): SpawnSyncReturns<string> {
		// expect gives the command a terminal, waits for its question and types.
		const drive = join(this.root, "drive.exp");
		writeFileSync(
			drive,
			[
				"set timeout 20",
				"spawn -noecho {*}$argv",
				"expect -re {> $|\\[y/N\\] $}",
				'send -- "$env(ANSWER)\\r"',
				"expect eof",
				"exit [lindex [wait] 3]",
			].join("\n"),
		);
		return spawnSync(
			"/usr/bin/expect",
			[drive, join(this.resources, "bin/yen"), "ide", ...args],
			{
				cwd: this.project,
				encoding: "utf8",
				env: {
					HOME: this.home,
					NODE_ENV: "test",
					PATH: `${this.path}:/usr/bin:/bin:/usr/sbin:/sbin`,
					ANSWER: answer,
					TERM: "xterm",
					TMPDIR: this.root,
					...this.environment({}),
				},
				timeout: 30_000,
			},
		);
	}
}
