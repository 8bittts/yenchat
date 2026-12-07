import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type BaseReader,
	canonicalJson,
	canonicalJsonl,
	type Finding,
	gitBaseReader,
	type PrivacyContext,
	privacyContextFrom,
	type Row,
	sha256,
	validateRebuildData,
} from "../scripts/lib/rebuild-data";
import {
	parseBaselineText,
	referenceDriftFindings,
	upstreamCoverageFindings,
} from "../scripts/lib/rebuild-reference";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";

// The rebuild plan (_docs/todos.md, "Build YEN directly on libghostty") only
// tests what has a matrix row, so a row set that silently goes empty, an id
// that repeats, an unknown label or a leaked machine path must fail here.
// _docs/16-rebuild.md owns the schema these expectations come from.

const repoRoot = process.cwd();
const NO_NAMES: PrivacyContext = { userNames: [], hostNames: [] };
const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function readJson(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(repoRoot, path), "utf8")) as Record<
		string,
		unknown
	>;
}

function git(args: string[]): { status: number | null; stdout: string } {
	const result = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
	return { status: result.status, stdout: result.stdout ?? "" };
}

function show(commit: string, path: string): string {
	const result = git(["show", `${commit}:${path}`]);
	if (result.status !== 0) throw new Error(`git show ${commit}:${path} failed`);
	return result.stdout;
}

const SPEC = {
	name: "sample",
	file: "rows/sample.jsonl",
	kind: "acceptance",
	id_prefix: "SMP",
	fields: ["topic"],
	enums: { topic: ["alpha", "beta"] },
};

function validRow(id: string): Row {
	return {
		id,
		owner: "_docs/16-rebuild.md",
		evidence: "executed",
		disposition: "keep",
		topic: "alpha",
		fixture: "Synthetic byte stream",
		expected: "The screen matches the reference",
		reference_evidence: "rebuild/captures/example.json",
		candidate_evidence: null,
		status: "pending",
		check: "automated",
	};
}

/** A throwaway repository root holding one row set and the owner doc it cites. */
function fixtureRepo(
	rows: Row[] | null,
	extra?: (root: string) => void,
): string {
	const root = mkdtempSync(join(tmpdir(), "yen-rebuild-data-"));
	temps.push(root);
	mkdirSync(join(root, "_docs"), { recursive: true });
	writeFileSync(join(root, "_docs/16-rebuild.md"), "# Rebuild\n");
	mkdirSync(join(root, "rebuild/rows"), { recursive: true });
	writeFileSync(
		join(root, "rebuild/sets.json"),
		canonicalJson({ sets: [SPEC] }),
	);
	if (rows)
		writeFileSync(
			join(root, "rebuild/rows/sample.jsonl"),
			canonicalJsonl(rows),
		);
	extra?.(root);
	return root;
}

function problems(findings: Finding[]): string {
	return findings.map((f) => f.problem).join(" | ");
}

describe("rebuild data validator", () => {
	test("a well-formed row set passes with zero findings", () => {
		const root = fixtureRepo([validRow("SMP-0001"), validRow("SMP-0002")]);
		const { sets, findings } = validateRebuildData(root, NO_NAMES);
		expect(findings).toEqual([]);
		expect(sets.get("sample")?.length).toBe(2);
	});

	test("a missing row set fails", () => {
		const { findings } = validateRebuildData(fixtureRepo(null), NO_NAMES);
		expect(problems(findings)).toContain("missing row set");
	});

	test("an empty row set fails", () => {
		const root = fixtureRepo(null, (dir) =>
			writeFileSync(join(dir, "rebuild/rows/sample.jsonl"), ""),
		);
		expect(problems(validateRebuildData(root, NO_NAMES).findings)).toContain(
			"empty row set",
		);
	});

	test("a missing registry fails", () => {
		const root = fixtureRepo([validRow("SMP-0001")], (dir) =>
			rmSync(join(dir, "rebuild/sets.json")),
		);
		expect(problems(validateRebuildData(root, NO_NAMES).findings)).toContain(
			"missing registry",
		);
	});

	test("a duplicate id fails", () => {
		const root = fixtureRepo(null, (dir) => {
			const line = JSON.stringify(
				Object.fromEntries(Object.entries(validRow("SMP-0001")).sort()),
			);
			writeFileSync(
				join(dir, "rebuild/rows/sample.jsonl"),
				`${line}\n${line}\n`,
			);
		});
		expect(problems(validateRebuildData(root, NO_NAMES).findings)).toContain(
			"duplicate id SMP-0001",
		);
	});

	test("an unknown disposition fails", () => {
		const row = { ...validRow("SMP-0001"), disposition: "maybe" };
		expect(
			problems(validateRebuildData(fixtureRepo([row]), NO_NAMES).findings),
		).toContain('unknown disposition "maybe"');
	});

	test("an unknown evidence label fails", () => {
		const row = { ...validRow("SMP-0001"), evidence: "assumed" };
		expect(
			problems(validateRebuildData(fixtureRepo([row]), NO_NAMES).findings),
		).toContain('unknown evidence "assumed"');
	});

	test("an unknown check kind and status fail", () => {
		const row = { ...validRow("SMP-0001"), check: "eyeball", status: "done" };
		const text = problems(
			validateRebuildData(fixtureRepo([row]), NO_NAMES).findings,
		);
		expect(text).toContain('unknown check "eyeball"');
		expect(text).toContain('unknown status "done"');
	});

	test("each missing required field fails", () => {
		for (const field of [
			"owner",
			"evidence",
			"fixture",
			"expected",
			"reference_evidence",
			"candidate_evidence",
			"status",
			"check",
			"topic",
		]) {
			const row: Row = validRow("SMP-0001");
			delete row[field];
			const text = problems(
				validateRebuildData(fixtureRepo([row]), NO_NAMES).findings,
			);
			expect(text).toContain(`missing field ${field}`);
		}
	});

	test("a not-applicable row needs a reason and no case", () => {
		const row = { ...validRow("SMP-0001"), status: "not-applicable" };
		const text = problems(
			validateRebuildData(fixtureRepo([row]), NO_NAMES).findings,
		);
		expect(text).toContain("not-applicable without a reason");
		expect(text).toContain("not-applicable with a fixture");
	});

	test("an owner that is not an existing owner doc fails", () => {
		const row = { ...validRow("SMP-0001"), owner: "_docs/99-nowhere.md" };
		expect(
			problems(validateRebuildData(fixtureRepo([row]), NO_NAMES).findings),
		).toContain("bad owner");
	});

	test("a committed home path fails", () => {
		const row = {
			...validRow("SMP-0001"),
			expected: "Reads /Users/someone/.zshrc",
		};
		expect(
			problems(validateRebuildData(fixtureRepo([row]), NO_NAMES).findings),
		).toContain("home path");
	});

	test("a committed email address fails, and a locale or image scale file name does not", () => {
		const mail = {
			...validRow("SMP-0001"),
			expected: "Mails someone@example.com",
		};
		expect(
			problems(validateRebuildData(fixtureRepo([mail]), NO_NAMES).findings),
		).toContain("email address");
		const locale = {
			...validRow("SMP-0001"),
			expected: "Reads po/sr@latin.po and icon_16@2x.png",
		};
		expect(
			validateRebuildData(fixtureRepo([locale]), NO_NAMES).findings,
		).toEqual([]);
		// A mailbox at a domain that looks like an image scale is still a mailbox.
		for (const address of ["someone@2x.com", "someone@10x.dev"]) {
			const scale = { ...validRow("SMP-0001"), expected: `Mails ${address}` };
			expect(
				problems(validateRebuildData(fixtureRepo([scale]), NO_NAMES).findings),
			).toContain("email address");
		}
	});

	test("the machine names come from the login, the login variables and the home folder", () => {
		const facts = {
			username: "fixtureuser",
			home: "/Users/fixtureuser",
			host: "fixturehost.local",
		};
		expect(privacyContextFrom(facts)).toEqual({
			userNames: ["fixtureuser"],
			hostNames: ["fixturehost.local", "fixturehost"],
		});
		// Started from an empty environment, the runtime reports a placeholder
		// login. It names no one, and the home folder still gives the real name.
		expect(
			privacyContextFrom({ ...facts, username: "unknown" }).userNames,
		).toEqual(["fixtureuser"]);
		expect(
			privacyContextFrom({
				username: "unknown",
				envLogname: "otheruser",
				home: "/Users/Shared",
				host: "",
			}),
		).toEqual({ userNames: ["otheruser"], hostNames: [] });
	});

	test("a committed user name or host name fails", () => {
		const ctx: PrivacyContext = {
			userNames: ["fixtureuser"],
			hostNames: ["fixture-mac"],
		};
		const root = fixtureRepo([validRow("SMP-0001")], (dir) => {
			writeFileSync(
				join(dir, "rebuild/note.json"),
				'{"by":"fixtureuser","on":"Fixture-Mac.local"}\n',
			);
		});
		const text = problems(validateRebuildData(root, ctx).findings);
		expect(text).toContain("user name");
		expect(text).toContain("host name");
	});

	// The machine's names are checked only in lines a checkout adds to the
	// default branch. Checking every line made the suite fail on a clean
	// checkout for any login name the public data already holds as a word.
	test("a machine name the default branch already holds is not a finding, and one a checkout adds is", () => {
		const ctx: PrivacyContext = { userNames: ["fixtureuser"], hostNames: [] };
		const note = '{\n\t"version": "1.4.1-fixtureuser"\n}\n';
		const root = fixtureRepo([validRow("SMP-0001")], (dir) => {
			writeFileSync(join(dir, "rebuild/note.json"), note);
		});
		const onMain: BaseReader = (path) =>
			path === "rebuild/note.json" ? note : null;
		expect(
			problems(validateRebuildData(root, ctx, onMain).findings),
		).not.toContain("user name");

		writeFileSync(
			join(root, "rebuild/note.json"),
			`${note}{"by":"fixtureuser"}\n`,
		);
		expect(problems(validateRebuildData(root, ctx, onMain).findings)).toContain(
			"user name",
		);
	});

	test("the default-branch reader exempts only what origin/main holds", () => {
		const ctx: PrivacyContext = { userNames: ["fixtureuser"], hostNames: [] };
		const root = fixtureRepo([validRow("SMP-0001")], (dir) => {
			writeFileSync(join(dir, "rebuild/note.json"), '{"by":"fixtureuser"}\n');
		});
		const names = () => problems(validateRebuildData(root, ctx).findings);
		const fixtureGit = (args: string[]) => {
			const result = spawnSync("git", args, {
				cwd: root,
				encoding: "utf8",
				env: {
					NODE_ENV: "test" as const,
					PATH: process.env.PATH ?? "",
					HOME: root,
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_CONFIG_GLOBAL: "/dev/null",
					GIT_AUTHOR_NAME: "YEN Test",
					GIT_AUTHOR_EMAIL: "test@example.invalid",
					GIT_COMMITTER_NAME: "YEN Test",
					GIT_COMMITTER_EMAIL: "test@example.invalid",
				},
			});
			if (result.status !== 0) throw new Error(result.stderr);
		};

		// Not a git checkout: nothing is known to be public, so every line counts.
		expect(names()).toContain("user name");

		fixtureGit(["init", "-q"]);
		fixtureGit(["add", "-A"]);
		fixtureGit(["commit", "-q", "-m", "fixture"]);
		// No origin/main yet: still nothing known to be public.
		expect(names()).toContain("user name");

		fixtureGit(["update-ref", "refs/remotes/origin/main", "HEAD"]);
		// A clean checkout of the default branch passes for any login name.
		expect(names()).not.toContain("user name");

		// A file the checkout adds after that point is checked in full.
		writeFileSync(join(root, "rebuild/added.json"), '{"by":"fixtureuser"}\n');
		expect(names()).toContain("user name");
	});

	test("a row set file the registry does not list fails", () => {
		const root = fixtureRepo([validRow("SMP-0001")], (dir) => {
			writeFileSync(
				join(dir, "rebuild/rows/stray.jsonl"),
				canonicalJsonl([validRow("SMP-0009")]),
			);
		});
		expect(problems(validateRebuildData(root, NO_NAMES).findings)).toContain(
			"unregistered row set",
		);
	});

	test("the committed rebuild data passes", () => {
		const { sets, findings } = validateRebuildData(repoRoot);
		expect(findings).toEqual([]);
		expect(sets.size).toBeGreaterThan(0);
		for (const rows of sets.values()) expect(rows.length).toBeGreaterThan(0);
	});
});

describe("the base reader of the privacy check", () => {
	/** A checkout whose `origin/main` holds `files`, with one commit on top. */
	function checkout(files: Record<string, string>): string {
		const root = mkdtempSync(join(tmpdir(), "yen-190-base-"));
		temps.push(root);
		const run = (args: string[]) => {
			const who = { NAME: "Test", EMAIL: "test@example.invalid" };
			const result = spawnSync("git", args, {
				cwd: root,
				encoding: "utf8",
				env: {
					...process.env,
					GIT_AUTHOR_NAME: who.NAME,
					GIT_AUTHOR_EMAIL: who.EMAIL,
					GIT_COMMITTER_NAME: who.NAME,
					GIT_COMMITTER_EMAIL: who.EMAIL,
				},
			});
			if (result.status !== 0) throw new Error(result.stderr);
		};
		run(["init", "-q"]);
		mkdirSync(join(root, "rebuild", "sub"), { recursive: true });
		for (const [path, text] of Object.entries(files))
			writeFileSync(join(root, path), text);
		run(["add", "-A"]);
		run(["commit", "-q", "--no-verify", "-m", "base"]);
		run(["update-ref", "refs/remotes/origin/main", "HEAD"]);
		writeFileSync(join(root, "rebuild/a.json"), "changed\n");
		writeFileSync(join(root, "rebuild/new.json"), "new\n");
		run(["add", "-A"]);
		run(["commit", "-q", "--no-verify", "-m", "work"]);
		return root;
	}
	const FILES = {
		"rebuild/a.json": "one\ntwo\n",
		"rebuild/empty.json": "",
		"rebuild/sub/é name.txt": "naïve …\nno newline at the end",
		"rebuild/z.json": "last\n",
	};

	test("gives each file as it was where the checkout left origin/main", () => {
		const read = gitBaseReader(checkout(FILES));
		for (const [path, text] of Object.entries(FILES))
			expect(read(path)).toBe(text);
		expect(read("rebuild/new.json")).toBeNull();
	});

	test("reads every file as absent with no origin/main and below the top of a checkout", () => {
		const root = checkout(FILES);
		expect(gitBaseReader(join(root, "rebuild"))("a.json")).toBeNull();
		spawnSync("git", ["update-ref", "-d", "refs/remotes/origin/main"], {
			cwd: root,
		});
		expect(gitBaseReader(root)("rebuild/a.json")).toBeNull();
	});

	test("starts no git process per file", () => {
		const calls = (count: number) => {
			const files = Object.fromEntries(
				Array.from({ length: count }, (_, i) => [
					`rebuild/f${i}.json`,
					`${i}\n`,
				]),
			);
			const root = checkout(files);
			const bin = mkdtempSync(join(tmpdir(), "yen-190-bin-"));
			temps.push(bin);
			const log = join(bin, "log");
			writeFileSync(log, "");
			writeFileSync(
				join(bin, "git"),
				`#!/bin/sh\necho call >> "${log}"\nexec /usr/bin/git "$@"\n`,
			);
			chmodSync(join(bin, "git"), 0o755);
			const path = process.env.PATH;
			process.env.PATH = `${bin}:${path}`;
			try {
				const read = gitBaseReader(root);
				for (const [name, text] of Object.entries(files))
					expect(read(name)).toBe(text);
			} finally {
				process.env.PATH = path;
			}
			return readFileSync(log, "utf8").split("\n").length - 1;
		};
		const few = calls(2);
		expect(few).toBeGreaterThan(0);
		expect(calls(12)).toBe(few);
	});
});

describe("rebuild reference record", () => {
	const record = readJson("rebuild/reference.json");
	const app = record.app as { commit: string; tag: string };
	const baselinePaths = git([
		"ls-tree",
		"--name-only",
		app.commit,
		"yen-terminal/",
	])
		.stdout.split("\n")
		.filter((path) => /\/\.[a-z0-9]+-baseline$/.test(path));

	test("it matches the release record and baselines at its own commits", () => {
		expect(baselinePaths.length).toBeGreaterThan(0);
		expect(referenceDriftFindings(record, show, baselinePaths)).toEqual([]);
	});

	test("a drifted digest is reported", () => {
		const drifted = structuredClone(record);
		(drifted.release as Record<string, unknown>).sha256 = "0".repeat(64);
		(drifted.vendors as Record<string, Record<string, string>>).zmx = {};
		const text = problems(referenceDriftFindings(drifted, show, baselinePaths));
		expect(text).toContain("drift");
		expect(
			referenceDriftFindings(drifted, show, baselinePaths).map((f) => f.where),
		).toEqual(
			expect.arrayContaining(["release.sha256", "vendors.zmx", "zmx.baseline"]),
		);
	});

	test("the app commit is the commit the released app reports", () => {
		const artifact = readJson("rebuild/captures/reference-artifact.json");
		const plist =
			(artifact.app as Record<string, Record<string, string>>).info_plist ?? {};
		expect(String(plist.YENCommit).length).toBeGreaterThanOrEqual(7);
		expect(app.commit.startsWith(String(plist.YENCommit))).toBe(true);
		const tag = git([
			"rev-parse",
			"--verify",
			"--quiet",
			`${app.tag}^{commit}`,
		]);
		if (tag.status === 0) expect(tag.stdout.trim()).toBe(app.commit);
	});

	test("the release toolchain keys are the ones the released app reports", () => {
		const artifact = readJson("rebuild/captures/reference-artifact.json");
		const plist =
			(artifact.app as Record<string, Record<string, string>>).info_plist ?? {};
		const toolchain = record.toolchain as {
			release_info_plist: Record<string, string>;
			xcode: { build: string; matches_release: boolean };
			sdk: { build: string; matches_release: boolean };
		};
		const recorded = Object.entries(toolchain.release_info_plist);
		expect(recorded.length).toBeGreaterThan(0);
		for (const [key, value] of recorded) {
			expect(`${key} ${plist[key]}`).toBe(`${key} ${value}`);
		}
		expect(toolchain.xcode.matches_release).toBe(
			toolchain.xcode.build === plist.DTXcodeBuild,
		);
		expect(toolchain.sdk.matches_release).toBe(
			toolchain.sdk.build === plist.DTSDKBuild,
		);
	});

	test("the engine manifests match the mirror while it is at the pinned commit", () => {
		const engine = record.engine as {
			commit: string;
			manifests: { path: string; sha256: string }[];
		};
		expect(engine.manifests.length).toBeGreaterThan(0);
		const current = parseBaselineText(
			readFileSync(join(repoRoot, "yen-terminal/.ghostty-baseline"), "utf8"),
		);
		if (current.upstream_commit !== engine.commit) return;
		const mirror = join(repoRoot, "yen-terminal/ghostty");
		if (
			!requireGeneratedPath(
				join(mirror, "build.zig.zon"),
				"the engine manifest check",
				"run scripts/10-update-ghostty.sh",
			)
		)
			return;
		for (const manifest of engine.manifests) {
			expect(
				`${manifest.path} ${sha256(readFileSync(join(mirror, manifest.path)))}`,
			).toBe(`${manifest.path} ${manifest.sha256}`);
		}
	});

	test("the libghostty-vt release is recorded with digests and an honest signature status", () => {
		const vt = record.libghostty_vt as Record<string, unknown>;
		const artifacts = vt.artifacts as { name: string; sha256: string }[];
		expect(artifacts.length).toBeGreaterThan(0);
		for (const artifact of artifacts)
			expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(artifacts.map((a) => a.name)).toContain(
			`ghostty-vt-${vt.version}.xcframework.zip`,
		);
		expect(["verified", "unverified"]).toContain(
			String((vt.signature as Record<string, unknown>).status),
		);
		expect(vt.tag).toBe(`vt-${vt.version}`);
	});
});

describe("upstream VT commit rows", () => {
	const list = readJson("rebuild/upstream-vt-commits.json");
	const rows = readFileSync(
		join(repoRoot, "rebuild/rows/upstream-vt.jsonl"),
		"utf8",
	)
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);

	test("the list's endpoints are the reference's pins", () => {
		const record = readJson("rebuild/reference.json");
		const endpoints = list.endpoints as Record<string, string>;
		expect(endpoints.pin).toBe(
			(record.engine as Record<string, string>).commit,
		);
		expect(endpoints.release_commit).toBe(
			(record.libghostty_vt as Record<string, string>).commit,
		);
		expect(endpoints.release_tag).toBe(
			(record.libghostty_vt as Record<string, string>).tag,
		);
	});

	test("every listed commit has exactly one row", () => {
		expect(rows.length).toBeGreaterThan(0);
		expect(upstreamCoverageFindings(list, rows)).toEqual([]);
	});

	test("a listed commit without a row is reported", () => {
		const missing = rows.slice(1);
		const findings = upstreamCoverageFindings(list, missing);
		expect(findings.map((f) => f.where)).toContain(String(rows[0]?.commit));
	});
});

describe("reference captures", () => {
	test("the artifact file manifest matches its recorded digest and count", () => {
		const artifact = readJson("rebuild/captures/reference-artifact.json");
		const files = artifact.files as {
			manifest: string;
			manifest_sha256: string;
			count: number;
		};
		const text = readFileSync(join(repoRoot, files.manifest), "utf8");
		expect(files.count).toBeGreaterThan(0);
		expect(text.split("\n").filter(Boolean).length).toBe(files.count);
		expect(sha256(text)).toBe(files.manifest_sha256);
	});

	test("every capture taken before the Phase 2 isolation proof is provisional", () => {
		for (const path of [
			"rebuild/captures/reference-artifact.json",
			"rebuild/captures/reference-runtime.json",
		]) {
			expect(
				(readJson(path).capture as Record<string, unknown>).provisional,
			).toBe(true);
		}
	});

	test("the runtime capture left the operator state unchanged and nothing running", () => {
		const runtime = readJson("rebuild/captures/reference-runtime.json");
		const operator = runtime.operator_state as Record<string, unknown>;
		const cleanup = runtime.cleanup as Record<string, unknown>;
		expect(operator.unchanged).toBe(true);
		expect(operator.digest_after).toBe(operator.digest_before);
		expect(cleanup.descendants_left).toBe(0);
		expect(cleanup.yenverify_left).toBe(0);
		const raw = runtime.raw_manifest as { sha256: string }[];
		expect(raw.length).toBeGreaterThan(0);
		for (const entry of raw) expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
	});
});
