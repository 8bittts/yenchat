// The guest runs that push a verify copy (102, 104, 105 and 106): what they
// refuse before the guest host is asked for anything, because each refusal
// that comes later costs a started guest. No connection is made: `ssh` is a
// stand-in, whose clone command fails so that no run gets past it.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	guestNames,
	writeGuestRecord,
} from "../scripts/rebuild/lib/guest-record";
import { stubSsh } from "./fixtures/stub-ssh";

const ROOT = join(import.meta.dir, "..");
const scratch: string[] = [];
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const RUNS: Record<string, string[]> = {
	"102-guest-runtime-capture.ts": ["--run", "--app", "candidate"],
	"104-guest-pane-contracts.ts": ["--run", "pc-candidate"],
	"105-guest-telemetry-watch.ts": ["--run", "tw-candidate"],
	"106-guest-session-dir.ts": ["--run", "sd-candidate"],
};
const SIGNED = (
	JSON.parse(
		readFileSync(join(ROOT, "rebuild/build/candidate/signed.json"), "utf8"),
	) as { source: { commit: string } }
).source.commit.slice(0, 7);

/** A bundle with the verify copy's names; nothing in it can run. */
async function fakeCopy(dir: string, commit: string, id: string) {
	const app = join(dir, "YENVerify.app");
	const entries = {
		CFBundleIdentifier: id,
		CFBundleExecutable: "yenverify",
		CFBundleShortVersionString: "2.000",
		YENCommit: commit,
	};
	const plist = Object.entries(entries)
		.map(([k, v]) => `<key>${k}</key><string>${v}</string>`)
		.join("");
	await Bun.write(
		join(app, "Contents/Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${plist}</dict></plist>`,
	);
	await Bun.write(join(app, "Contents/MacOS/yenverify"), "no program\n");
	return app;
}

interface Given {
	commit?: string;
	id?: string;
	forbid?: string;
	before?: (work: string) => Promise<unknown>;
}

async function start(script: string, given: Given = {}) {
	const dir = mkdtempSync(join(tmpdir(), "yen-700-"));
	scratch.push(dir);
	const work = join(dir, "work");
	mkdirSync(work);
	await given.before?.(work);
	const copy = await fakeCopy(
		dir,
		given.commit ?? SIGNED,
		given.id ?? "com.yenchat.yenverify",
	);
	const forbid = given.forbid ?? "someuser,somehost";
	const r = spawnSync(
		process.execPath,
		[
			join(ROOT, "scripts/rebuild", script),
			...(RUNS[script] as string[]),
			"--ssh",
			"dev@build-host",
			"--work",
			work,
			"--verify",
			copy,
			...(forbid === "" ? [] : ["--forbid", forbid]),
		],
		{ cwd: ROOT, encoding: "utf8", env: stubSsh(dir, "clone") },
	);
	return {
		status: r.status,
		text: `${r.stdout}${r.stderr}`,
		asked: readFileSync(join(dir, "log"), "utf8"),
		work,
	};
}

describe("a guest run of the verify copy", () => {
	for (const script of Object.keys(RUNS)) {
		test(`${script} refuses a copy of another commit before it asks the guest host`, async () => {
			const r = await start(script, { commit: "0000000" });
			expect(r.text).toContain("0000000");
			expect({ status: r.status, asked: r.asked }).toEqual({
				status: 1,
				asked: "",
			});
		}, 30_000);

		test(`${script} refuses a copy with the release app's identifier`, async () => {
			const r = await start(script, { id: "com.yenchat.yen" });
			expect({ status: r.status, asked: r.asked }).toEqual({
				status: 1,
				asked: "",
			});
		}, 30_000);

		test(`${script} needs both private names it must keep out of its record`, async () => {
			for (const forbid of ["", "someuser"]) {
				const r = await start(script, { forbid });
				expect(r.text).toContain("--forbid");
				expect({ status: r.status, asked: r.asked }).toEqual({
					status: 1,
					asked: "",
				});
			}
		}, 30_000);

		// 102 packs bun beside the copy, which takes half a minute; the copy's own archive comes from the same function.
		if (script === "102-guest-runtime-capture.ts") continue;
		test(`${script} packs no file of an earlier run in the same work folder`, async () => {
			const run = RUNS[script]?.[1] as string;
			const r = await start(script, {
				before: (work) =>
					Bun.write(
						join(work, run, "app/YENVerify.app/Contents/old.txt"),
						"left by a run of another build\n",
					),
			});
			expect(r.asked).toContain(" clone ");
			const packed = spawnSync(
				"/usr/bin/tar",
				["-tzf", join(r.work, run, "app.tgz")],
				{ encoding: "utf8" },
			);
			expect(packed.stdout).toContain("YENVerify.app/Contents/MacOS/yenverify");
			expect(packed.stdout).not.toContain("old.txt");
		}, 30_000);
	}
});

describe("the private names of a guest record", () => {
	test("a guest that says no user or no host has no names to check for", () => {
		const id = { user: "someuser", host: "somehost" };
		expect(guestNames(new Map(Object.entries(id)))).toEqual([
			"someuser",
			"somehost",
		]);
		for (const missing of ["user", "host"]) {
			const said = new Map(Object.entries(id));
			said.delete(missing);
			expect(() => guestNames(said)).toThrow("did not say");
			expect(() => guestNames(said.set(missing, ""))).toThrow("did not say");
		}
	});

	test("a record that holds one is kept in scratch and never written", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-700-"));
		scratch.push(dir);
		const path = "rebuild/guest/yen-700-never-written.json";
		const text = '{"path":"/Volumes/somehost/x"}\n';
		expect(() => writeGuestRecord(path, text, ["somehost"], dir)).toThrow(
			"forbidden name",
		);
		expect(existsSync(join(ROOT, path))).toBe(false);
		expect(readFileSync(join(dir, "rejected.json"), "utf8")).toBe(text);
	});
});
