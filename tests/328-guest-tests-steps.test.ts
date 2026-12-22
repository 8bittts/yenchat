import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import { expectOf } from "../scripts/rebuild/119-guest-tests";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import {
	CONTROL_FAILS,
	CONTROL_FILE,
	GT_FILES,
	GT_RUNS,
	GT_SUPPORT,
	type GtWhere,
	gtFacts,
	gtFindings,
	gtSteps,
	manifestText,
	productFiles,
	productMapText,
	recordFrom,
	treePathOf,
} from "../scripts/rebuild/lib/guest-tests";

// The guest steps of the reference-test run (`_docs/16-rebuild.md` →
// Reference tests in the guest). The steps run here in a scratch folder on
// the checkout's product files placed at their bundle paths, under a folder
// name that is not a bundle, so nothing registers an app; the stage step,
// which reads a real bundle, runs only in the guest.

const ROOT = join(import.meta.dir, "..");
const ZERO = {
	tools_sha256: "0".repeat(64),
	manifest_sha256: "0".repeat(64),
	app_sha256: "0".repeat(64),
};
const STEPS = {
	"gt-candidate": [
		"gt-tools",
		"gt-devtools",
		"gt-stage",
		"gt-tree",
		"gt-tests",
		"gt-collect",
		"gt-after",
	],
	"gt-control": [
		"gt-tools",
		"gt-devtools",
		"gt-stage",
		"gt-control-copy",
		"gt-tree",
		"gt-tests",
		"gt-collect",
		"gt-after",
	],
};

const where = (base: string, over: Partial<GtWhere> = {}): GtWhere => ({
	runDir: base,
	dir: join(base, "gt"),
	developerPaths: [join(base, "no-developer-dir")],
	limit: 240,
	app: "app-files",
	...over,
});

function sh(script: string): {
	status: number | null;
	kv: Map<string, string>;
	out: string;
} {
	const r = spawnSync("/bin/sh", ["-s"], {
		input: script,
		encoding: "utf8",
		maxBuffer: 1 << 28,
		timeout: 600_000,
	});
	return { status: r.status, kv: keyValues(r.stdout), out: r.stdout };
}

const scratch = () => mkdtempSync(join(tmpdir(), "gt-steps-"));

describe("the guest steps of both runs", () => {
	test("are the planned steps, in order", () => {
		for (const [run, names] of Object.entries(STEPS))
			expect(gtSteps(run, ZERO).map((s) => s.name)).toEqual(names);
		expect(Object.keys(GT_RUNS).sort()).toEqual(Object.keys(STEPS).sort());
	});

	test("are valid sh, print their own marker, and stop only with a reason", () => {
		for (const run of Object.keys(STEPS))
			for (const s of gtSteps(run, ZERO)) {
				const r = spawnSync("/bin/sh", ["-n"], {
					input: s.script,
					encoding: "utf8",
				});
				expect({ run, step: s.name, status: r.status, err: r.stderr }).toEqual({
					run,
					step: s.name,
					status: 0,
					err: "",
				});
				expect(s.script.trimEnd().split("\n").at(-1)).toBe(
					`echo "marker=${s.name}"`,
				);
				// The one `exit 1` is the stop function's, after its reason.
				expect(s.script.match(/\bexit [0-9]+/g)).toEqual(["exit 1"]);
				expect(s.script).toContain(
					'stop() { STOPPED=1; echo "stopped=$1"; exit 1; }',
				);
				expect(s.script).toContain('echo "stopped=unexpected-exit-$rc"');
				expect(s.seconds).toBeGreaterThan(s.expected);
			}
	});

	test("run each test file under a limit with a JUnit report, and sample the process table", () => {
		const tests =
			gtSteps("gt-candidate", ZERO).find((s) => s.name === "gt-tests")
				?.script ?? "";
		expect(tests).toContain("/usr/bin/perl -e 'alarm shift; exec @ARGV' 300");
		expect(tests).toContain("--reporter=junit");
		expect(tests).toContain(
			"ps -A -o comm= | grep -c 'Install Command Line Developer Tools'",
		);
		for (const f of Object.keys(GT_FILES)) expect(tests).toContain(`'${f}':`);
		for (const name of ["gt-devtools", "gt-after"])
			expect(
				gtSteps("gt-candidate", ZERO).find((s) => s.name === name)?.script,
			).toContain("installer_count");
	});

	test("never relax a guard the guest rules forbid", () => {
		for (const run of Object.keys(STEPS))
			for (const s of gtSteps(run, ZERO))
				for (const bad of [
					/\bsudo\b/,
					/tccutil/,
					/TCC\.db/,
					/\bpkill\b/,
					/\bkillall\b/,
					/pgrep -f/,
					/StrictHostKeyChecking/,
					/\bssh\b/,
					/\bopen -/,
					/osascript/,
					/python3/,
					/\bgit\b/,
					/xcrun|xcodebuild|xcode-select/,
				])
					expect({
						step: s.name,
						bad: String(bad),
						hit: bad.test(s.script),
					}).toEqual({ step: s.name, bad: String(bad), hit: false });
	});
});

describe("the developer-tools step", () => {
	test("stops with its reason when a developer folder exists, and passes when none does", () => {
		const base = scratch();
		try {
			const present = join(base, "Developer");
			mkdirSync(present);
			const stopped = sh(
				gtSteps(
					"gt-candidate",
					ZERO,
					where(base, { developerPaths: [present] }),
				)[1]?.script ?? "",
			);
			expect(stopped.status).toBe(1);
			expect(stopped.kv.get("stopped")).toBe("developer-path-present");
			const link = join(base, "dangling");
			symlinkSync(join(base, "nowhere"), link);
			expect(
				sh(
					gtSteps(
						"gt-candidate",
						ZERO,
						where(base, { developerPaths: [link] }),
					)[1]?.script ?? "",
				).kv.get("stopped"),
			).toBe("developer-path-present");
			const clean = sh(
				gtSteps("gt-candidate", ZERO, where(base))[1]?.script ?? "",
			);
			expect(clean.status).toBe(0);
			expect(clean.kv.get("developer_dir")).toBe("absent");
			expect(clean.kv.get("marker")).toBe("gt-devtools");
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("an unplanned failure still prints a stop reason", () => {
		const base = scratch();
		try {
			const r = sh(
				gtSteps("gt-candidate", ZERO, where(base)).find(
					(s) => s.name === "gt-after",
				)?.script ?? "",
			);
			// The after step's `cd` into a tree that was never built fails under `set -e`.
			expect(r.status).not.toBe(0);
			expect(r.kv.get("stopped")).toMatch(/^unexpected-exit-\d+$/);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});

describe("the manifest check in the guest", () => {
	function tools(
		base: string,
		tamper?: (dir: string) => void,
	): { tools: string; manifest: string } {
		const dir = join(base, "tools-src");
		mkdirSync(join(dir, "bin"), { recursive: true });
		mkdirSync(join(dir, "repo/tests"), { recursive: true });
		writeFileSync(join(dir, "bin/bun"), "#!/bin/sh\necho 9.8.7\n");
		chmodSync(join(dir, "bin/bun"), 0o755);
		writeFileSync(join(dir, "repo/tests/a.test.ts"), "test file\n");
		writeFileSync(
			join(dir, "product.map"),
			"yen-cli/bin/yen Contents/Resources/bin/yen\n",
		);
		const manifest = manifestText({
			"bin/bun": sha256(readFileSync(join(dir, "bin/bun"))),
			"product.map": sha256(readFileSync(join(dir, "product.map"))),
			"repo/tests/a.test.ts": sha256(
				readFileSync(join(dir, "repo/tests/a.test.ts")),
			),
		});
		writeFileSync(join(dir, "manifest.sha"), manifest);
		tamper?.(dir);
		const r = spawnSync("/usr/bin/tar", [
			"-czf",
			join(base, "tools.tgz"),
			"-C",
			dir,
			".",
		]);
		expect(r.status).toBe(0);
		return {
			tools: sha256(readFileSync(join(base, "tools.tgz"))),
			manifest: sha256(manifest),
		};
	}
	const run = (base: string, t: { tools: string; manifest: string }) =>
		sh(
			gtSteps(
				"gt-candidate",
				{ ...ZERO, tools_sha256: t.tools, manifest_sha256: t.manifest },
				where(base),
			)[0]?.script ?? "",
		);

	test("verifies every pushed file by its digest and reports the bun", () => {
		const base = scratch();
		try {
			const r = run(base, tools(base));
			expect(r.status).toBe(0);
			expect(r.kv.get("manifest")).toBe("verified");
			expect(r.kv.get("manifest_files")).toBe("3");
			expect(r.kv.get("bun_version")).toBe("9.8.7");
			expect(r.kv.get("bun_sha256")).toBe(sha256("#!/bin/sh\necho 9.8.7\n"));
			expect(r.kv.get("marker")).toBe("gt-tools");
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("stops on a changed file, an unlisted file, another manifest or another archive", () => {
		const cases: [string, (dir: string) => void, string][] = [
			[
				"changed",
				(d) => writeFileSync(join(d, "repo/tests/a.test.ts"), "changed\n"),
				"manifest-check",
			],
			[
				"unlisted",
				(d) => writeFileSync(join(d, "repo/tests/b.test.ts"), "extra\n"),
				"manifest-files",
			],
		];
		for (const [name, tamper, reason] of cases) {
			const base = scratch();
			try {
				const r = run(base, tools(base, tamper));
				expect({
					name,
					status: r.status,
					stopped: r.kv.get("stopped"),
				}).toEqual({ name, status: 1, stopped: reason });
			} finally {
				rmSync(base, { recursive: true, force: true });
			}
		}
		const base = scratch();
		try {
			const t = tools(base);
			expect(
				run(base, { ...t, manifest: "1".repeat(64) }).kv.get("stopped"),
			).toBe("manifest-digest");
			rmSync(join(base, "gt"), { recursive: true, force: true });
			expect(run(base, { ...t, tools: "1".repeat(64) }).kv.get("stopped")).toBe(
				"tools-digest",
			);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});

describe("a run of the tree, tests and after steps on the checkout's product files", () => {
	// The bundle paths of the checkout's files, so no candidate record is read.
	const tracked = spawnSync("git", ["ls-files", "-z"], {
		cwd: ROOT,
		encoding: "utf8",
	}).stdout.split("\0");
	const bundled = (tree: string) =>
		[
			`Contents/Resources/${tree.replace(/^yen-cli\//, "")}`,
			`Contents/Resources/Notices/${basename(tree)}`,
			"Contents/Resources/YENMenuMark.svg",
			"Contents/Resources/yen/version.json",
		].find((bundle) => treePathOf(bundle) === tree);
	const expected = {
		...expectOf(ROOT),
		product: productFiles(
			tracked.flatMap((tree) => {
				const path = bundled(tree);
				return path
					? [
							{
								path,
								type: "file",
								sha256: sha256(readFileSync(join(ROOT, tree))),
							},
						]
					: [];
			}),
		),
	};

	// The staged folder holds the checkout's product files at their bundle paths.
	function stage(base: string, files: string[]): GtWhere {
		const w = where(base);
		const { product } = expected;
		const G = w.dir;
		mkdirSync(join(G, "tools/bin"), { recursive: true });
		symlinkSync(process.execPath, join(G, "tools/bin/bun"));
		for (const p of [...files, ...GT_SUPPORT]) {
			mkdirSync(dirname(join(G, "tools/repo", p)), { recursive: true });
			copyFileSync(join(ROOT, p), join(G, "tools/repo", p));
		}
		writeFileSync(join(G, "tools/product.map"), productMapText(product));
		for (const f of product) {
			const to = join(G, "stage", w.app, f.bundle);
			mkdirSync(dirname(to), { recursive: true });
			cpSync(join(ROOT, f.tree), to);
			chmodSync(to, statSync(join(ROOT, f.tree)).mode & 0o777);
		}
		return w;
	}

	function runSteps(run: string, files: string[]) {
		const base = scratch();
		try {
			const w = stage(base, files);
			const seen: Record<string, Record<string, string>> = {};
			for (const s of gtSteps(run, ZERO, w, files)) {
				if (s.name === "gt-tools" || s.name === "gt-stage") continue;
				const r = sh(s.script);
				expect({
					step: s.name,
					status: r.status,
					marker: r.kv.get("marker"),
					stopped: r.kv.get("stopped"),
				}).toEqual({
					step: s.name,
					status: 0,
					marker: s.name,
					stopped: undefined,
				});
				seen[s.name] = Object.fromEntries(r.kv);
			}
			return recordFrom(
				run,
				seen,
				{
					candidate: {
						commit: "",
						manifest_sha256: "",
						tar_sha256: "",
						archive_sha256: "",
						executable_sha256: "",
					},
					tools: { sha256: "", manifest_sha256: "", files: 0, bun_sha256: "" },
				},
				[],
			);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	}

	test("the control fails exactly the two named tests of tests/176", () => {
		const file = "tests/176-cli-sessions-remote-contract.test.ts";
		const r = runSteps("gt-control", [file]);
		const failed = r.files
			.flatMap((f) => f.tests)
			.filter((t) => t.result !== "passed")
			.map((t) => t.name)
			.sort();
		expect(failed).toEqual([...CONTROL_FAILS].sort());
		expect(r.files[0]?.tests.length).toBeGreaterThan(20);
		expect(r.files[0]?.exit).toBe(1);
		const findings = gtFindings(r, expected);
		// The product differs in the one control file only, so no product finding names another file.
		expect(
			findings.filter(
				(f) => f.includes("product") || f.includes("control changes"),
			),
		).toEqual([]);
		expect(findings.some((f) => f.includes("control proves nothing"))).toBe(
			false,
		);
		expect(r.product[CONTROL_FILE]).not.toBe(
			expected.product.find((p) => p.tree === CONTROL_FILE)?.sha256,
		);
	}, 300_000);

	test("the contract passes every test of tests/180 and keeps the product unchanged", () => {
		const file = "tests/180-cli-sessions-subshell-exits.test.ts";
		const r = runSteps("gt-candidate", [file]);
		expect(r.files.map((f) => [f.file, f.exit])).toEqual([[file, 0]]);
		expect(r.files[0]?.tests.length).toBeGreaterThan(5);
		expect(r.files[0]?.tests.every((t) => t.result === "passed")).toBe(true);
		expect(gtFacts(r).find((f) => f.fact === file)?.holds).toBe(true);
		const findings = gtFindings(r, expected);
		expect(findings.filter((f) => f.includes("product"))).toEqual([]);
	}, 300_000);
});
