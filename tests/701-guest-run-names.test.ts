// The private names that a guest record is searched for: the user and the name
// of the guest host, which the command line gives, and those of the guest,
// which its first step says. A run that lacks one cannot search for it, so it
// must end: before the guest host is asked for anything, or before the next
// step. No connection is made: `ssh` is a stand-in. The 2 functions that need
// the finished app or release are replaced, because no commit holds either.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubSsh } from "./fixtures/stub-ssh";

const ROOT = join(import.meta.dir, "..");
const scratch: string[] = [];
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const SHA = "a".repeat(64);
const WITHOUT_THE_APP = `
const fakes = {
	"guest-built.ts": ["builtFromTar", { archive: Buffer.from("app"), record: {
		archive_sha256: "${SHA}", bundle_id: "com.yenchat.yen", commit: "0000000", version: "2.000",
		candidate: { commit: "0000000", manifest_sha256: "${SHA}", tar_sha256: "${SHA}" } } }],
	"rehearsal-release.ts": ["readRelease", { version: "2.000", deltas: [], feeds: { shipped: "" },
		archive: { name: "yen-2000.dmg", data: Buffer.from("image"), sha256: "${SHA}" } }],
};
globalThis.fakes = fakes;
Bun.plugin({ name: "no-app", setup(build) {
	build.onLoad({ filter: /(guest-built|rehearsal-release)\\.ts$/ }, async ({ path }) => {
		const file = path.split("/").pop();
		const real = "export function " + fakes[file][0] + "(";
		const text = await Bun.file(path).text();
		if (!text.includes(real)) throw new Error("no " + real);
		const fake = real + ") { return globalThis.fakes['" + file + "'][1]; }\\n";
		return { contents: text.replace(real, fake + "export function replaced("), loader: "ts" };
	});
} });
// 2 runs pack the bun that runs them, and packing 60 MB takes most of a minute.
Object.defineProperty(process, "execPath", { value: "/usr/bin/true" });
`;

const RUNS: Record<string, string[]> = {
	"101-guest-isolation.ts": ["--run"],
	"12-guest-privacy.ts": ["--run"],
	"13-guest-automation.ts": ["--run", "au-script-candidate"],
	"119-guest-tests.ts": ["--run", "gt-candidate"],
	"125-guest-rehearsal.ts": ["--run", "ur-fresh"],
	"131-guest-config-path.ts": ["--run", "cp-candidate"],
};

function start(script: string, forbid: string, fail = "") {
	const dir = mkdtempSync(join(tmpdir(), "yen-701-"));
	scratch.push(dir);
	const work = join(dir, "work");
	const app = join(dir, "YEN.app");
	mkdirSync(work);
	mkdirSync(join(app, "Contents"), { recursive: true });
	writeFileSync(join(app, "Contents/Info.plist"), "");
	writeFileSync(join(dir, "preload.ts"), WITHOUT_THE_APP);
	const r = spawnSync(
		process.execPath,
		[
			"--preload",
			join(dir, "preload.ts"),
			join(ROOT, "scripts/rebuild", script),
			...(RUNS[script] as string[]),
			...["--ssh", "dev@build-host", "--work", work, "--tar", "any"],
			...["--verify", app, "--release", app],
			...(forbid === "" ? [] : ["--forbid", forbid]),
		],
		{ cwd: ROOT, encoding: "utf8", env: stubSsh(dir, fail) },
	);
	return {
		status: r.status,
		text: `${r.stdout}${r.stderr}`,
		asked: readFileSync(join(dir, "log"), "utf8"),
		left: existsSync(join(dir, "clone")),
	};
}

describe("a guest run needs the names that its record must not hold", () => {
	for (const script of Object.keys(RUNS)) {
		test(`${script} asks the guest host for nothing without both names of --forbid`, () => {
			for (const forbid of ["", "someuser"]) {
				const r = start(script, forbid);
				expect(r.text).toContain("--run needs --forbid");
				expect({ status: r.status, asked: r.asked }).toEqual({
					status: 1,
					asked: "",
				});
			}
		}, 60_000);

		test(`${script} ends at the first step when the guest does not say its user or its name`, () => {
			for (const missing of ["nouser", "nohost"]) {
				const r = start(script, "someuser,somehost", missing);
				expect(r.text).toContain("last_finished_step=identify");
				expect({ status: r.status, left: r.left }).toEqual({
					status: 1,
					left: false,
				});
			}
			const named = start(script, "someuser,somehost");
			expect(named.text).toContain("last_finished_step=");
			expect(named.text).not.toContain("last_finished_step=identify");
		}, 120_000);
	}
});
