// The release that users get is the one that was rehearsed: `--publish` uploads
// the files of a `--no-upload` folder and makes none of them again, because a
// new signature or image has another digest than the one the rehearsal judged.

import {
	afterAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { readFileSync } from "node:fs";
import {
	at,
	calls,
	commit,
	contents,
	DELTA,
	finalize,
	makeRelease,
	put,
	removeReleases,
	tool,
} from "./fixtures/finalizer-release";

setDefaultTimeout(120_000);
afterAll(removeReleases);

const GATE = "scripts/05-detect-failures.sh";
beforeEach(() => {
	makeRelease();
	const r = finalize("--no-upload", at("out"));
	expect(r.status, r.out).toBe(0);
	tool(GATE, `echo "gate $*" >> '${at("calls")}'`);
	put("calls", "");
	for (const name of ["sign_update", "generate_appcast"])
		tool(`tools/sparkle/bin/${name}`, `echo "${name}" >> '${at("calls")}'`);
});

/** The run fails for the reason, uploads nothing and leaves the live files. */
function refuses(reason: string, ...args: string[]) {
	const live = contents("public/stable");
	const r = finalize(...args);
	expect(r.out).toContain(reason);
	expect(r.status).toBe(1);
	expect(calls()).not.toMatch(/^release (create|upload)/m);
	expect(contents("public/stable")).toEqual(live);
}

describe("finalize-build.sh --publish", () => {
	test("uploads the files of the folder after the gate, and makes none", () => {
		const made = contents("out");
		const r = finalize("--publish", at("out"));
		expect(r.status, r.out).toBe(0);
		const lines = calls().split("\n");
		const first = (start: string) =>
			lines.findIndex((line) => line.startsWith(start));
		expect(lines[first("gate ")]).toContain(`--commit ${commit}`);
		expect(lines[first("gate ")]).toContain("--release-dir ");
		expect(first("gate ")).toBeLessThan(first("release create"));
		expect(calls()).toContain(`--target ${commit}`);
		for (const name of ["yen-9001.dmg", "yen-9001.dmg.sha256", DELTA])
			expect(calls()).toMatch(
				new RegExp(
					`^release upload v9\\.001 .*/${name.replaceAll(".", "\\.")} `,
					"m",
				),
			);
		expect(calls()).not.toMatch(/^(sign_update|generate_appcast)/m);
		expect(contents("public/stable")).toEqual(made);
		expect(contents("out")).toEqual(made);
		expect(r.out).toContain("RAN|finalize-build|uploaded=yes files=6 ");
	});

	test("publishes nothing that the gate refuses", () => {
		tool(GATE, "echo 'the gate says no'; exit 1");
		refuses("the gate says no", "--publish", at("out"));
	});

	test("refuses the files of another version", () => {
		const version = readFileSync(at("public/stable/version.json"), "utf8");
		put("public/stable/version.json", version.replace("9.001", "9.002"));
		refuses("not of version 9.002", "--publish", at("out"));
	});

	test("refuses a folder that is absent or without an image", () => {
		refuses("no folder", "--publish", at("absent"));
		refuses("holds no version.json", "--publish", at("home"));
	});

	test("does not run with --no-upload", () => {
		refuses(
			"--publish and --no-upload",
			"--publish",
			at("out"),
			"--no-upload",
			at("other"),
		);
	});
});
