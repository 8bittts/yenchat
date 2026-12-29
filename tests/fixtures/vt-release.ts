// Releases of the terminal library, made here and signed with a key made here.
// They have the names, the list and the signatures of a real one.

import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const SUMS = "SHA256SUMS";
export const digest = (path: string) =>
	createHash("sha256").update(readFileSync(path)).digest("hex");

/** Makes releases below `root`, which also holds the keys `release` and `other`. */
export function releaseMaker(root: string) {
	const run = (command: string, args: string[], cwd = root) => {
		const r = spawnSync(command, args, { cwd, encoding: "utf8" });
		expect(r.status, `${command}: ${r.stdout}${r.stderr}`).toBe(0);
	};
	const key = (name: string) => {
		const files = ["-p", `${name}.pub`, "-s", `${name}.key`];
		// The release key is an Ed25519 key.
		run("minisign", ["-G", "-E", "-W", "-f", ...files]);
		return readFileSync(join(root, `${name}.pub`), "utf8").split("\n")[1] ?? "";
	};
	const publicKey = key("release");
	key("other");
	const stage = (top: string, files: Record<string, string>) => {
		const dir = mkdtempSync(join(root, "stage-"));
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(dirname(join(dir, top, name)), { recursive: true });
			writeFileSync(join(dir, top, name), text);
		}
		return dir;
	};
	return {
		publicKey,
		sign(dir: string, name: string, file = SUMS) {
			const signature = `${file}.minisig`;
			rmSync(join(dir, signature), { force: true });
			const secret = join(root, `${name}.key`);
			run("minisign", ["-S", "-s", secret, "-x", signature, "-m", file], dir);
		},
		tar(dir: string, top: string, files: Record<string, string>) {
			const archive = join(dir, `${top}.tar.gz`);
			run("tar", ["-czf", archive, "-C", stage(top, files), top]);
		},
		zip(dir: string, name: string, top: string, files: Record<string, string>) {
			run("zip", ["-qr", join(dir, name), top], stage(top, files));
		},
		/** Checksums as the release lists them. */
		list(dir: string, names: string[]) {
			writeFileSync(
				join(dir, SUMS),
				names.map((name) => `${digest(join(dir, name))}  ${name}\n`).join(""),
			);
		},
	};
}
