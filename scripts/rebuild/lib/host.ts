// Process, git and download helpers for the rebuild capture scripts.
// Every helper fails closed: a non-zero exit or a digest mismatch throws.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { sha256 } from "../../lib/rebuild-data";

export const REPO_ROOT = realpathSync(join(import.meta.dir, "../../.."));

export interface RunResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

export function run(
	cmd: string,
	args: string[],
	options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {},
): RunResult {
	const result = spawnSync(cmd, args, {
		cwd: options.cwd ?? REPO_ROOT,
		env: options.env ?? process.env,
		input: options.input,
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	return {
		status: result.status,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
	};
}

/** Run and return stdout; any non-zero exit throws with the command's stderr. */
export function mustRun(
	cmd: string,
	args: string[],
	options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {},
): string {
	const result = run(cmd, args, options);
	if (result.status !== 0) {
		throw new Error(
			`${cmd} ${args.join(" ")} exited ${result.status}: ${result.stderr.trim()}`,
		);
	}
	return result.stdout;
}

export function git(args: string[], cwd: string = REPO_ROOT): string {
	return mustRun("git", args, { cwd }).trim();
}

const shownAtCommit = new Map<string, string>();

/**
 * A file as it is at a commit, read from git rather than the working tree.
 * A full commit hash names fixed bytes, so one process reads each such file
 * once; a branch or short name is read every time.
 */
export function gitShow(commit: string, path: string): string {
	const spec = `${commit}:${path}`;
	if (!/^[0-9a-f]{40}$/.test(commit)) return mustRun("git", ["show", spec]);
	const known = shownAtCommit.get(spec);
	if (known !== undefined) return known;
	const text = mustRun("git", ["show", spec]);
	shownAtCommit.set(spec, text);
	return text;
}

/** A fresh, empty directory under the scratch work directory. */
export function freshDir(work: string, label: string): string {
	return mkdtempSync(join(work, `${label}-`));
}

/** The scratch work directory must exist and sit outside the repository. */
export function checkWorkDir(work: string | undefined): string {
	if (!work) throw new Error("--work <scratch directory> is required");
	const real = realpathSync(work);
	if (!relative(REPO_ROOT, real).startsWith("..")) {
		throw new Error("--work must be outside the repository");
	}
	return real;
}

/** Download over HTTPS into a new directory and require the expected digest. */
export function download(
	url: string,
	work: string,
	label: string,
	expectedSha256?: string,
): { path: string; sha256: string; bytes: number } {
	const dir = freshDir(work, label);
	const name = url.split("/").pop() || "download";
	const path = join(dir, name);
	mustRun("curl", ["-fsSL", "--proto", "=https", "-o", path, url]);
	const data = readFileSync(path);
	const digest = sha256(data);
	if (expectedSha256 && digest !== expectedSha256) {
		throw new Error(
			`${name}: sha256 ${digest} does not match ${expectedSha256}`,
		);
	}
	return { path, sha256: digest, bytes: data.length };
}

export function argValue(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
}

/** A value of an app's Info.plist; null when the key, its value or the plist is absent. */
export function plistValue(app: string, key: string): string | null {
	const plist = resolve(app, "Contents/Info.plist");
	const r = run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist]);
	return (r.status === 0 && r.stdout.trim()) || null;
}

/** The value; throws when it is absent. */
export function mustPlistValue(app: string, key: string): string {
	const value = plistValue(app, key);
	if (value === null) throw new Error(`${app} has no ${key} in its Info.plist`);
	return value;
}

/** Every value of a flag that may repeat; a flag without a value throws. */
export function argValues(name: string, argv = process.argv): string[] {
	return argv.flatMap((arg, i, all) => {
		if (arg !== name) return [];
		const value = all[i + 1];
		if (!value) throw new Error(`${name} needs a value`);
		return [value];
	});
}

let toolchain: string | null = null;

/** The folder the `/usr/bin` shims of lipo, strings and vtool resolve to, so a run does not resolve each call again. */
export function toolchainBin(): string {
	toolchain ??= dirname(mustRun("/usr/bin/xcrun", ["-f", "lipo"]).trim());
	return toolchain;
}
