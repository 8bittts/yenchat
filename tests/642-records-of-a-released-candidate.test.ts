// A record of a candidate is evidence for the sources it was made from. Until
// that version is public, those are the sources of this tree, and any change
// makes the record worthless. After the release the app goes on changing, and
// the record must go on proving the candidate that shipped: a later app fix or
// version bump is no fault of the record, but a changed record still is.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hostInputs } from "../scripts/rebuild/lib/host-inputs";
import {
	fileAt,
	recordCommit,
	recordTree,
} from "../scripts/rebuild/lib/record-tree";

// Each case makes a repository and starts Git many times.
setDefaultTimeout(60_000);

const RECORD = "rebuild/build/candidate/root.json";
const APP = "yen-app/App.swift";
const ROWS = "rebuild/guest/rows/rr-display.json";
const VERSION = "public/stable/version.json";
const roots: string[] = [];
afterEach(() => {
	for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** Packaging writes the image's digest and the day of the release into the file. */
const version = (v: string, sha256 = "") =>
	JSON.stringify({ version: v, sha256, releaseDate: sha256 && "2026-12-22" });

/** A repository whose first commit is a candidate, and whose second holds its record. */
function candidate() {
	const root = mkdtempSync(join(tmpdir(), "yen-records-"));
	roots.push(root);
	const git = (...args: string[]): string => {
		const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
		if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
		return r.stdout.trim();
	};
	const commit = (files: Record<string, string>): string => {
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		}
		git("add", "-A");
		git("commit", "-qm", "change");
		return git("rev-parse", "HEAD");
	};
	git("init", "-q", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");
	const built = commit({
		[APP]: "app 1\n",
		[VERSION]: version("2.000"),
		"rebuild/tracked/project-model.json": JSON.stringify({
			bundle: { scripts: [{ view: [{ from: VERSION }] }] },
		}),
	});
	const record = (over = {}) =>
		JSON.stringify({ commit: built, host_inputs: hostInputs(root), ...over });
	const recorded = record();
	commit({ [RECORD]: recorded });
	return {
		root,
		commit,
		record,
		recorded,
		release: () => commit({ [VERSION]: version("2.000", "abc") }),
	};
}

/** Whether the record names the host inputs of the tree it is judged against. */
function stands(root: string): boolean {
	using tree = recordTree(root, [RECORD]);
	const { host_inputs } = JSON.parse(
		readFileSync(join(tree.root, RECORD), "utf8"),
	);
	return host_inputs.sha256 === hostInputs(tree.root).sha256;
}

describe("before the version is public", () => {
	test("a record stands in the tree it was made from, and in no other", () => {
		const c = candidate();
		expect(stands(c.root)).toBe(true);
		c.commit({ [APP]: "app 2\n" });
		expect(stands(c.root)).toBe(false);
	});
});

describe("the release itself", () => {
	test("a record of another tree than the released one falls, before and after the commit", () => {
		const c = candidate();
		c.commit({ [APP]: "app 2\n" });
		writeFileSync(join(c.root, VERSION), version("2.000", "abc"));
		expect(stands(c.root)).toBe(false);
		c.release();
		expect(() => stands(c.root)).toThrow("other host inputs");
		c.commit({ [VERSION]: version("2.001") });
		expect(() => stands(c.root)).toThrow("other host inputs");
	});

	test("a version file that lost its checksum releases nothing", () => {
		const c = candidate();
		c.commit({ [APP]: "app 2\n" });
		c.commit({ [VERSION]: JSON.stringify({ version: "2.000" }) });
		expect(stands(c.root)).toBe(false);
	});

	test("a version that never became public leaves the record to this tree", () => {
		const c = candidate();
		c.commit({ [VERSION]: version("2.001") });
		expect(stands(c.root)).toBe(false);
	});
});

describe("after the release", () => {
	test("a record still stands after an app fix and a version bump", () => {
		const c = candidate();
		c.release();
		expect(stands(c.root)).toBe(true);
		c.commit({ [APP]: "app 2\n" });
		expect(stands(c.root)).toBe(true);
		c.commit({ [VERSION]: version("2.001") });
		expect(stands(c.root)).toBe(true);
	});

	test("a changed record falls, committed or not", () => {
		const c = candidate();
		c.release();
		c.commit({ [APP]: "app 2\n" });
		const other = c.record({ host_inputs: { files: 1, sha256: "sha256:0" } });
		writeFileSync(join(c.root, RECORD), other);
		expect(() => stands(c.root)).toThrow("other host inputs");
		c.commit({ [RECORD]: other });
		expect(() => stands(c.root)).toThrow("other host inputs");
	});

	test("a record that takes the inputs of the later app falls, because its commit had others", () => {
		const c = candidate();
		c.release();
		c.commit({ [APP]: "app 2\n" });
		c.commit({ [RECORD]: c.record() });
		expect(() => stands(c.root)).toThrow("other host inputs");
	});

	test("a record of a commit that the repository lacks falls", () => {
		const c = candidate();
		c.release();
		c.commit({ [RECORD]: c.record({ commit: "0".repeat(40) }) });
		expect(() => stands(c.root)).toThrow("0000000");
	});

	test("the records of the next candidate must be of this tree again", () => {
		const c = candidate();
		c.release();
		const next = c.commit({ [APP]: "app 2\n", [VERSION]: version("2.001") });
		c.commit({ [RECORD]: c.record({ commit: next }) });
		expect(stands(c.root)).toBe(true);
		c.commit({ [APP]: "app 3\n" });
		expect(stands(c.root)).toBe(false);
	});
});

describe("the sources that a guest record names", () => {
	/** The app's file as the judge of a record reads it: at the record's commit, or in this tree. */
	const source = (root: string): string | undefined => {
		const at = recordCommit(root, [ROWS]);
		return at ? fileAt(root, at, APP) : readFileSync(join(root, APP), "utf8");
	};

	test("are those of this tree until the version is public", () => {
		const c = candidate();
		c.commit({ [ROWS]: "{}" });
		c.commit({ [APP]: "app 2\n" });
		expect(source(c.root)).toBe("app 2\n");
	});

	test("stay those of the record's commit after the release, byte for byte", () => {
		const c = candidate();
		c.commit({ [ROWS]: "{}" });
		c.release();
		c.commit({ [APP]: "app 2\n" });
		expect(source(c.root)).toBe("app 1\n");
	});

	test("are those of the commit that changed the record last", () => {
		const c = candidate();
		c.commit({ [ROWS]: "{}" });
		c.release();
		c.commit({ [APP]: "app 2\n", [ROWS]: '{"again":1}' });
		c.commit({ [APP]: "app 3\n" });
		expect(source(c.root)).toBe("app 2\n");
	});

	test("name no file that is newer than the record", () => {
		const c = candidate();
		const at = c.commit({ [ROWS]: "{}" });
		c.commit({ "yen-app/New.swift": "new\n" });
		expect(fileAt(c.root, at, "yen-app/New.swift")).toBeUndefined();
		expect(fileAt(c.root, at, APP)).toBe("app 1\n");
	});

	test("are those of this tree while there is no record", () => {
		const c = candidate();
		c.release();
		expect(recordCommit(c.root, [ROWS])).toBeUndefined();
	});
});
