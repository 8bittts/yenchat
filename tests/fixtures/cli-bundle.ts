import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

/**
 * The CLI in the folder shape of the app, `YEN.app/Contents/Resources`, with a
 * home and a PATH of its own: the product's scripts, and stand-ins for the
 * programs they start. A stand-in writes one line per call to `calls`, so a
 * test sees what reached a program and what reached none.
 */
export class CliBundle {
	readonly root: string;
	readonly resources: string;
	readonly home: string;
	readonly path: string;
	private readonly log: string;

	/** `dir` is an empty folder that the caller tracks, or a new one. */
	constructor(dir = mkdtempSync(join(tmpdir(), "yen-cli-bundle-"))) {
		this.root = realpathSync(dir);
		this.resources = join(this.root, "YEN.app/Contents/Resources");
		this.home = join(this.root, "home");
		this.path = join(this.root, "path");
		this.log = join(this.root, "calls.log");
		cpSync(join(ROOT, "yen-cli"), this.resources, { recursive: true });
		mkdirSync(join(this.resources, "yen"), { recursive: true });
		cpSync(
			join(ROOT, "public/stable/version.json"),
			join(this.resources, "yen/version.json"),
		);
		mkdirSync(this.home);
		mkdirSync(this.path);
	}

	/** An executable file with a bash body. */
	script(path: string, body: string): string {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, `#!/bin/bash\n${body}\n`);
		chmodSync(path, 0o755);
		return path;
	}

	/** A stand-in that records its name and each argument, then runs `body`. */
	stub(path: string, name: string, body = ""): string {
		return this.script(
			path,
			`{ printf '%s' '${name}'; for a in "$@"; do printf '\\037%s' "$a"; done; printf '\\036'; } >> '${this.log}'\n${body}`,
		);
	}

	/** A stand-in in the app's own `Resources/bin`. */
	bundled(name: string, body = ""): string {
		return this.stub(
			join(this.resources, "bin", name),
			`bundled ${name}`,
			body,
		);
	}

	/** A stand-in on PATH. */
	onPath(name: string, body = ""): string {
		return this.stub(join(this.path, name), name, body);
	}

	/** Each recorded call as its name and arguments, oldest first. */
	calls(): string[][] {
		if (!existsSync(this.log)) return [];
		return readFileSync(this.log, "utf8")
			.split("\x1e")
			.filter(Boolean)
			.map((c) => c.split("\x1f"));
	}

	forget(): void {
		rmSync(this.log, { force: true });
	}

	run(
		args: string[],
		over: { cwd?: string; env?: Record<string, string>; input?: string } = {},
	): SpawnSyncReturns<string> {
		return spawnSync(join(this.resources, "bin/yen"), args, {
			cwd: over.cwd ?? this.home,
			encoding: "utf8",
			env: {
				HOME: this.home,
				NODE_ENV: "test",
				PATH: `${this.path}:/usr/bin:/bin:/usr/sbin:/sbin`,
				TMPDIR: this.root,
				...over.env,
			},
			input: over.input ?? "",
			timeout: 30_000,
		});
	}

	remove(): void {
		rmSync(this.root, { force: true, recursive: true });
	}
}

const ESC = String.fromCharCode(27);
/** Text without its color codes. */
export const plain = (text: string): string =>
	text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
