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

	/**
	 * `dir` is an empty folder that the caller tracks, or a new one; `app` is
	 * the bundle's folder name, so a test can stand for a renamed copy.
	 */
	constructor(
		dir = mkdtempSync(join(tmpdir(), "yen-cli-bundle-")),
		app = "YEN.app",
	) {
		this.root = realpathSync(dir);
		this.resources = join(this.root, app, "Contents/Resources");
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

	/** The bundle's `Contents` folder. */
	get contents(): string {
		return dirname(this.resources);
	}

	/** Write the bundle's `Info.plist` with these string keys. */
	infoPlist(keys: Record<string, string>): string {
		const esc = (v: string) =>
			v
				.replaceAll("&", "&amp;")
				.replaceAll("<", "&lt;")
				.replaceAll(">", "&gt;");
		const body = Object.entries(keys)
			.map(([k, v]) => `\t<key>${esc(k)}</key>\n\t<string>${esc(v)}</string>`)
			.join("\n");
		const path = join(this.contents, "Info.plist");
		writeFileSync(
			path,
			`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${body}\n</dict>\n</plist>\n`,
		);
		return path;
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

/**
 * Bundle identifiers and the folder each names: `own` names its own
 * Application Support folder, `fallback` names the release one. The CLI's
 * `yen_app_support_dir` and the engine's `usableBundleId` share this rule.
 */
export const BUNDLE_ID_CASES = {
	own: ["com.yenchat.yen.debug", "com.Yen-Chat.v2"],
	fallback: [
		"",
		"../../victim",
		"com yen chat",
		"a/b",
		".",
		"..",
		"café",
		"x\ny",
	],
} as const;
