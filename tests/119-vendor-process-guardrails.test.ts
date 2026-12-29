// What stops a vendor update, an audit and the record of a release run. Each
// case runs the script in a throwaway folder with a stand-in for the network.
// The release runs this file by its path (scripts/03-verify-components.sh).

import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { makeAuditRoot } from "./fixtures/audit-root";

// Each case starts many shells; a loaded Mac needs more than 5 seconds.
setDefaultTimeout(120_000);

const repoRoot = join(import.meta.dir, "..");
const SKILL = ".agents/skills/update-yen";
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

let scratch = "";
beforeAll(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "yen-vendor-guard-")));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
/** A new folder that the end of this file removes. */
const folder = () => mkdtempSync(join(scratch, "case-"));

/** Runs a shell body with the repository in `$REPO` and more arguments after it. */
function bash(
	body: string,
	args: string[] = [],
	env: Record<string, string> = {},
	cwd = scratch,
) {
	const r = spawnSync("/bin/bash", ["-c", body, "test", ...args], {
		cwd,
		encoding: "utf8",
		env: { ...process.env, REPO: repoRoot, ...env },
	});
	return { out: `${r.stdout}${r.stderr}`, status: r.status };
}
function stub(path: string, body: string) {
	writeFileSync(path, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

/** Copies what the vendor scripts read beside themselves: the baselines and the audit. */
function copyBaselines(root: string) {
	mkdirSync(join(root, "_docs"));
	mkdirSync(join(root, "yen-terminal"));
	cpSync(
		join(repoRoot, "_docs/04-security.md"),
		join(root, "_docs/04-security.md"),
	);
	for (const name of readdirSync(join(repoRoot, "yen-terminal")))
		if (name.endsWith("-baseline"))
			cpSync(
				join(repoRoot, "yen-terminal", name),
				join(root, "yen-terminal", name),
			);
}

describe("the Xcode that builds a release", () => {
	const select = (version: string, folderName: string, allow = "") => {
		const bin = folder();
		stub(join(bin, "xcodebuild"), 'printf "$XCODE_VERSION"');
		return bash(
			'source "$REPO/scripts/lib/xcode-policy.sh"; validate_selected_xcode_release_policy',
			[],
			{
				DEVELOPER_DIR: `/Applications/${folderName}/Contents/Developer`,
				PATH: `${bin}:${process.env.PATH}`,
				XCODE_VERSION: version,
				YEN_ALLOW_PRERELEASE_XCODE: allow,
			},
		);
	};
	const RELEASE = "Xcode 27.0\\nBuild version 27A266a\\n";

	test("is a release", () => {
		for (const name of ["Xcode.app", "Xcode-27.0.0.app", "Xcode_27.0.app"]) {
			const r = select(RELEASE, name);
			expect(r.out, name).toContain("Stable Xcode selected");
			expect(r.status, name).toBe(0);
		}
	});

	test("is a beta only when the operator says so", () => {
		// The version line of a beta can lack the word: then its name is the sign.
		for (const [name, version] of [
			["Xcode-beta.app", RELEASE],
			["Xcode_27_beta_3.app", RELEASE],
			["Xcode-27.0.0-Beta.3.app", RELEASE],
			["Xcode-27.0.0-Release.Candidate.app", RELEASE],
			["Xcode-27.0-RC.app", RELEASE],
			["Xcode.app", "Xcode 27.0 beta\\nBuild version 27A5194q\\n"],
		] as const) {
			const refused = select(version, name);
			expect(refused.out, name).toContain("Refusing pre-release Xcode");
			expect(refused.status, name).not.toBe(0);
			const allowed = select(version, name, "1");
			expect(allowed.out, name).toContain(
				"Pre-release Xcode explicitly allowed",
			);
			expect(allowed.status, name).toBe(0);
		}
	});
});

describe("an update of the engine", () => {
	const OLD = "1".repeat(40);
	const NEW = "2".repeat(40);
	let root = "";
	beforeAll(() => {
		root = folder();
		cpSync(join(repoRoot, "scripts"), join(root, "scripts"), {
			recursive: true,
		});
		for (const path of ["bin", "tmp"]) mkdirSync(join(root, path));
		copyBaselines(root);
		writeFileSync(
			join(root, "yen-terminal/.ghostty-baseline"),
			[
				`upstream_commit=${OLD}`,
				"upstream_repo=ghostty-org/ghostty",
				"upstream_version=main",
				"last_sync=2026-12-01",
				`source_archive_sha256=${"a".repeat(64)}`,
				"provenance_verification=github-verified-commit",
				"",
			].join("\n"),
		);
		stub(
			join(root, "bin/curl"),
			`case "$*" in
*/compare/*) cat "$ANSWERS/compare"; printf '\\n200' ;;
*/commits?sha=main*) cat "$ANSWERS/commits" ;;
*/contents/build.zig.zon?ref=${NEW}) cat "$ANSWERS/pin" ;;
*) exit 22 ;;
esac`,
		);
		stub(join(root, "bin/zig"), "echo 0.17.0");
		stub(join(root, "scripts/10-update-ghostty.sh"), 'echo "UPDATED to $1"');
	});

	const commit = (sha: string, verified = true) => ({
		sha,
		commit: { verification: { verified } },
	});
	const GOOD = {
		commits: JSON.stringify([commit("3".repeat(40), false), commit(NEW)]),
		// The answer holds each patch, more than one argument of a command may.
		compare: JSON.stringify({
			commits: [{ sha: NEW }],
			files: [{ patch: "x".repeat(2 * 1024 * 1024) }],
			total_commits: 1,
		}),
		pin: '.minimum_zig_version = "0.17.0",\n',
	};
	const audit = read("_docs/04-security.md");
	function update(
		change: Partial<Record<keyof typeof GOOD, string | null>> = {},
		env: Record<string, string> = {},
		rolledBack = "",
	) {
		const answers = folder();
		for (const [name, text] of Object.entries({ ...GOOD, ...change }))
			if (text !== null) writeFileSync(join(answers, name), text);
		writeFileSync(
			join(root, "_docs/04-security.md"),
			audit.replace(/^\| Rollback commit .*\n.*\n/m, `$&${rolledBack}`),
		);
		return bash('"$1/scripts/14-vendor.sh" ghostty', [root], {
			ANSWERS: answers,
			PATH: `${join(root, "bin")}:${process.env.PATH}`,
			TMPDIR: answers,
			YEN_GITHUB_API_CACHE_TTL_SECONDS: "0",
			...env,
		});
	}

	test("takes the newest signed commit, whose compiler is this one", () => {
		const r = update();
		expect(r.out).toContain(`UPDATED to ${NEW}\n`);
		expect(r.status).toBe(0);
	});

	test.each([
		[
			"it needs another compiler",
			{ pin: '.minimum_zig_version = "0.18.0",\n' },
			"local zig is 0.17.0, but Ghostty requires exactly 0.18.0",
		],
		[
			"its compiler cannot be read",
			{ pin: null },
			"Cannot read the incoming Ghostty toolchain pin",
		],
		[
			"it names no compiler",
			{ pin: "" },
			"Incoming Ghostty toolchain pin is missing",
		],
		[
			"no new commit is signed",
			{ commits: JSON.stringify([commit(NEW, false)]) },
			"No signed Ghostty commit",
		],
		[
			"the number of new commits is unknown",
			{ compare: '{"total_commits": null}' },
			"had UNKNOWN upstream status",
		],
	])("downloads nothing when %s", (_, change, reason) => {
		const r = update(change);
		expect(r.out).toContain(reason);
		expect(r.out).not.toContain("UPDATED");
		expect(r.status).toBe(1);
	});

	test("names a range that was rolled back once, and stops when told to", () => {
		const range = `| \`abc1234\` | 2026-01-01 | Ghostty | \`${NEW.slice(0, 8)}..cafef00d\` | broke splits |\n`;
		const warned = update({}, {}, range);
		expect(warned.out).toContain("previously-reverted Ghostty range");
		expect(warned.out).toContain("UPDATED");
		const stopped = update({}, { YEN_VENDOR_BLOCK_ON_ROLLBACK: "1" }, range);
		expect(stopped.out).not.toContain("UPDATED");
		expect(stopped.status).toBe(1);
	});
});

describe("a bundled tool", () => {
	const vendor = read("scripts/14-vendor.sh");
	const start = vendor.indexOf("process_binary_vendor() {");
	const body = vendor.slice(start, vendor.indexOf("\n}\n", start) + 3);

	// The baseline pins v2. The digests of an installed v1 cannot match it.
	test.each([
		["v1", false, "DOWNLOAD v2\n", "errors=0 updates=1"],
		["v1", true, "download required", "errors=1 updates=0"],
		["v2", false, "PIN_REJECTED\n", "errors=1 updates=0"],
	])(
		"installed as %s (check only: %s): %s",
		(version, checkOnly, said, counts) => {
			const root = folder();
			writeFileSync(join(root, "baseline"), "upstream_version=v2\n");
			writeFileSync(join(root, "binary"), "old bytes");
			writeFileSync(join(root, "version"), `${version}\n`);
			const { out } = bash(
				`source "$REPO/scripts/lib/vendor-manifest.sh"
${body}
TARGET=""; VENDOR_COUNT=0; ERROR_COUNT=0; UPDATE_COUNT=0; FORCE=true; CHECK_ONLY="$2"
print_vendor_header() { :; }
validate_binary_vendor_provenance_metadata() { echo PIN_REJECTED; return 1; }
run_vendor_script() { echo "DOWNLOAD $2"; }
process_binary_vendor 1 test Test fixture owner/repo "$1/baseline" "$1/version" "$1/binary" updater
echo "errors=$ERROR_COUNT updates=$UPDATE_COUNT"`,
				[root, String(checkOnly)],
			);
			expect(out).toContain(said);
			expect(out).toContain(counts);
			if (checkOnly) expect(out).not.toContain("DOWNLOAD");
		},
	);
});

describe("a vendored program and its recorded digests", () => {
	const sha = (bytes: string | Buffer) =>
		createHash("sha256").update(bytes).digest("hex");
	/** Runs one vendor function on version v1 with a stand-in for GitHub. */
	const vendor = (pins: string, call: string) => {
		const root = folder();
		const dir = join(root, "yen-terminal/customizations/vendor/demo");
		mkdirSync(dir, { recursive: true });
		mkdirSync(join(root, "scripts"));
		mkdirSync(join(root, "demo-1"));
		const archive = join(root, "archive");
		spawnSync("tar", ["-czf", archive, "-C", root, "demo-1"]);
		writeFileSync(join(dir, ".version"), "v1\n");
		stub(join(dir, "demo"), "echo installed");
		const baseline = `architecture=arm64\n${pins.replace("ARCHIVE", sha(readFileSync(archive)))}`;
		writeFileSync(join(root, "yen-terminal/.demo-baseline"), baseline);
		const r = spawnSync(
			"/bin/bash",
			[
				"-c",
				`source "$REPO/scripts/lib/vendor-binary.sh"
assert_arm64_only_binary() { :; }
vendor_install_arm64() { cp "$1" "$2"; }
vendor_resolve_tag_commit() { printf '%040d' 1; }
vendor_release_published_date() { echo 2026-01-01; }
vendor_release_asset_sha256() { echo "\${API_SHA:-}"; }
curl() {
  while [ $# -gt 0 ]; do
    [ "$1" != -o ] || { cp "$ROOT/archive" "$2"; return; }
    shift
  done
  return 22
}
build_demo() { printf '#!/bin/bash\\necho rebuilt\\n' > "$2/built"; chmod +x "$2/built"; echo "$2/built"; }
${call}`,
				join(root, "scripts/vendor.sh"),
			],
			{
				encoding: "utf8",
				env: {
					...process.env,
					REPO: repoRoot,
					ROOT: root,
					VENDOR_LATEST_TAG: "v1",
				},
			},
		);
		return {
			kept:
				readFileSync(join(dir, "demo"), "utf8") === INSTALLED &&
				readFileSync(join(root, "yen-terminal/.demo-baseline"), "utf8") ===
					baseline,
			out: `${r.stdout}${r.stderr}`,
			status: r.status,
		};
	};
	const INSTALLED = "#!/bin/bash\necho installed\n";
	const V1 = "upstream_version=v1\n";
	const OTHER = sha("another file");
	// The shell options are those of the vendor scripts of zmx and Yazi.
	const source = (force: boolean) =>
		`set -euo pipefail; vendor_source_build demo owner/demo demo .demo-baseline demo build_demo ${force} ""`;
	const asset =
		'set -e; vendor_binary demo owner/demo demo demo .demo-baseline "demo-{VNUM}.tar.gz" true';

	test("a program with the recorded digest is current", () => {
		const r = vendor(`${V1}output_sha256=${sha(INSTALLED)}\n`, source(false));
		expect(r.out).toContain("Already current (v1)");
		expect(r).toMatchObject({ kept: true, status: 0 });
	});

	test.each([
		[
			"current output digest mismatch",
			`${V1}output_sha256=${OTHER}\n`,
			source(false),
		],
		["missing baseline output_sha256 for current", V1, source(false)],
		["no pinned output digest", "upstream_version=v0\n", source(false)],
		[
			"source tarball digest mismatch",
			`${V1}source_tarball_sha256=${OTHER}\n`,
			source(true),
		],
		["missing baseline source_tarball_sha256", V1, source(true)],
		[
			"missing baseline output_sha256 before",
			`${V1}source_tarball_sha256=ARCHIVE\n`,
			source(true),
		],
		[
			"output digest mismatch",
			`${V1}source_tarball_sha256=ARCHIVE\noutput_sha256=${sha(INSTALLED)}\n`,
			source(true),
		],
		[
			"GitHub release-asset digest mismatch",
			"upstream_version=v0\n",
			`API_SHA=${OTHER}; ${asset}`,
		],
		["no published checksums", "upstream_version=v0\n", asset],
	])("stops the run and keeps the installed one: %s", (reason, pins, call) => {
		const r = vendor(pins, call);
		expect(r.out).toContain(`Integrity verification failed: ${reason}`);
		expect(r).toMatchObject({ kept: true, status: 1 });
	});
});

describe("a download that nothing verified", () => {
	const bypass = (log: string, allow = "1") => {
		const dir = folder();
		writeFileSync(join(dir, "file"), "");
		const r = bash(
			'source "$REPO/scripts/lib/vendor-binary.sh"; vendor_fail_or_bypass_integrity "$PWD" context detail',
			[],
			{
				YEN_VENDOR_ALLOW_UNVERIFIED_DOWNLOADS: allow,
				YEN_VENDOR_INTEGRITY_AUDIT_LOG: log.replace("DIR", dir),
				YEN_VENDOR_INTEGRITY_BYPASS_REASON: "a test",
			},
			dir,
		);
		return { ...r, dir };
	};

	test("is refused, and is accepted only with a record of it", () => {
		expect(bypass("DIR/audit.log", "0")).toMatchObject({
			out: expect.stringContaining("Integrity verification failed: detail"),
			status: 1,
		});
		const accepted = bypass("DIR/audit.log");
		expect(accepted.status, accepted.out).toBe(0);
		expect(readFileSync(join(accepted.dir, "audit.log"), "utf8")).toContain(
			"a test",
		);
	});

	test.each([
		["a folder that is a file", "DIR/file/audit.log", ""],
		["a relative path", "a/b/audit.log", "must be absolute: a/b/audit.log"],
		// A caller that captures the output of the check gives such a path.
		["two lines", "  WARNING\nDIR/a/audit.log", "empty or multi-line"],
	])("is refused when its record would go to %s", (_, log, reason) => {
		const r = bypass(log);
		expect(r.out).toContain("Refusing unaudited integrity-gate bypass");
		expect(r.out).toContain(reason);
		expect(r.status).toBe(1);
		expect(readdirSync(r.dir)).toEqual(["file"]);
	});
});

describe("the list of vendors", () => {
	const keys = (command: string) =>
		bash(`source "$REPO/scripts/lib/vendor-manifest.sh"; ${command}`)
			.out.trim()
			.split("\n")
			.sort();

	test("names each baseline, and nothing else", () => {
		const baselines = readdirSync(join(repoRoot, "yen-terminal"))
			.map((name) => /^\.([a-z0-9-]+)-baseline$/.exec(name)?.[1] ?? "")
			.filter(Boolean);
		expect(baselines).toContain("ghostty");
		expect(keys("vendor_manifest_keys")).toEqual(baselines.sort());
	});

	test("is what each vendor script reads", () => {
		const root = folder();
		cpSync(join(repoRoot, "scripts"), join(root, "scripts"), {
			recursive: true,
		});
		mkdirSync(join(root, "tmp"));
		copyBaselines(root);
		const list = join(root, "scripts/lib/vendor-manifest.sh");
		writeFileSync(
			list,
			readFileSync(list, "utf8").replace(
				"YEN_VENDOR_MANIFEST=(\n",
				'$&    "added|binary|Added|A tool|o/r|added|50-added.sh"\n',
			),
		);
		for (const script of [
			"scripts/14-vendor.sh --check added",
			"scripts/11-sync-vendor-audit.sh",
			"scripts/12-verify-vendor-audit.sh",
		]) {
			const r = bash(`"$1"/${script}`, [root], { TMPDIR: join(root, "tmp") });
			expect(r.out, script).toMatch(/\.added-baseline|Added — A tool/);
			expect(r.status, script).toBe(1);
		}
	});

	test("gives the audit the way that each one is made", () => {
		for (const key of keys("vendor_manifest_keys")) {
			const [type] = keys(`vendor_manifest_field ${key} type`);
			const r = bash(`"$REPO/${SKILL}/scripts/verify-audit-layers.sh" ${key}`);
			expect(r.out, key).toContain(`Vendor type: ${type}\n`);
		}
	});

	test("a tool that is built from the engine was built from this engine", () => {
		// The tag of zmx stays current while a new engine makes the bundled binary
		// stale, so its baseline also names its inputs.
		const built = keys("vendor_manifest_keys").filter((key) =>
			/^build_input_id=/m.test(read(`yen-terminal/.${key}-baseline`)),
		);
		expect(built).toEqual(["zmx"]);
		if (
			!requireGeneratedPath(
				join(repoRoot, "yen-terminal/ghostty/src/config/Config.zig"),
				"the zmx build-input check",
				"run scripts/10-update-ghostty.sh",
			)
		)
			return;
		const now = bash(
			'source "$REPO/scripts/lib/vendor-manifest.sh"; "$(vendor_script_path "$REPO" zmx)" --print-input-id',
		);
		expect(now.status, now.out).toBe(0);
		expect(read("yen-terminal/.zmx-baseline")).toContain(
			`\nbuild_input_id=${now.out.trim()}\n`,
		);
	});
});

describe("the audit of a vendor update", () => {
	const root = makeAuditRoot(repoRoot, { binaryVendors: ["yazi"] });
	afterAll(() => rmSync(root.root, { recursive: true, force: true }));
	const range = `from=${root.tracked12} to=${root.pin12}`;
	const HOST = [
		`RAN|upstream-inherited-bump|${range} changed=1 renamed=0 removed=0 added=1 disposed=2 findings=0`,
		`RAN|upstream-surface-bump|${range} added=1 removed=0 changed=0 disposed=1 findings=0`,
	];
	/** The log of an audit that found something in each of these layers. */
	const layers = (numbers: number[], fourth = "") =>
		numbers
			.map(
				(n) =>
					`LAYER ${n}: ${(n === 4 && fourth) || `recorded finding for layer ${n}`}`,
			)
			.join("\n");
	const audit = (vendor: string, log?: string) => {
		const path = join(folder(), "audit.log");
		if (log !== undefined) writeFileSync(path, log);
		return bash('"$@"', [
			"/bin/bash",
			root.script,
			vendor,
			...(log === undefined ? [] : [path]),
		]);
	};
	const receipt = (text: string) =>
		[layers([1, 2, 3, 4, 5, 6], `reviewed; ${text}`), ...HOST].join("\n");

	test("passes with a finding for each layer and an answer for each addition", () => {
		const r = audit(
			"ghostty",
			receipt(
				"baseline: added=3 inherited=1 adopted=0 pending=0 opted-out=1 not-applicable=1 asked=2 vt=1.0.2",
			),
		);
		expect(r.out).toContain(
			"baseline receipt: 3 additions, 3 dispositions, 2 put to the operator, libghostty-vt 1.0.2 reviewed",
		);
		expect(r.status).toBe(0);
		// A bundled tool adds no feature, so its audit needs no answer.
		const tool = audit("yazi", layers([3, 4, 5, 6]));
		expect(tool.out).not.toContain("baseline receipt");
		expect(tool.status).toBe(0);
	});

	describe("of the terminal library", () => {
		const RUNS = [
			`RAN|vt-additions|from=${root.vtSince} to=${root.vt} added=2 removed=0 changed=1 disposed=2 findings=0`,
			`VT ${root.vt} strict passed 700 tests, isolated control verified`,
			`VT ${root.vt} tsan passed 700 tests, isolated control verified`,
			`RAN|vt-proof|version=${root.vt} tests=700 replay=${"a".repeat(64)} pair=${"b".repeat(64)}`,
		];
		const log = (runs: string[], counts = "added=2 inherited=1") =>
			[
				layers(
					[3, 4, 5, 6],
					`reviewed; baseline: ${counts} adopted=1 pending=0 opted-out=0 not-applicable=0 asked=0`,
				),
				...runs,
			].join("\n");

		test("passes with its additions answered and both pane runs", () => {
			const r = audit("vt", log(RUNS));
			expect(r.out).toContain(
				`vt-additions receipt: 2 changes disposed, ${root.vtSince}..${root.vt}`,
			);
			expect(r.status, r.out).toBe(0);
		});

		test.each([
			["the additions", 0, "no RAN|vt-additions| receipt"],
			["the strict run", 1, "no strict pane run"],
			["the sanitizer run", 2, "no tsan pane run"],
			["the matching replay and pane proof", 3, "vt-proof"],
		])("fails without %s", (_, missing, reason) => {
			const r = audit("vt", log(RUNS.filter((_line, n) => n !== missing)));
			expect(r.out).toContain(reason);
			expect(r.status).toBe(1);
		});

		test("fails with the runs of the release before it", () => {
			const old = RUNS.map((line) =>
				line
					.replace(`to=${root.vt}`, "to=1.0.9")
					.replace("VT 1.1.0", "VT 1.0.9"),
			);
			const r = audit("vt", log(old));
			expect(r.out).toContain("3 issue(s) found");
			expect(r.status).toBe(1);
		});

		test.each([1, 3])(
			"rejects a balanced Layer 4 count of %i when the signed sources have two additions",
			(n) => {
				const r = audit("vt", log(RUNS, `added=${n} inherited=${n - 1}`));
				expect(r.status).toBe(1);
				expect(r.out).toContain("addition counts differ");
			},
		);
		test("rejects a changed total that disagrees with the current signed source", () => {
			expect(
				audit("vt", log(RUNS.map((x) => x.replace("changed=1", "changed=0"))))
					.status,
			).toBe(1);
		});
		test("rejects a duplicated machine receipt", () => {
			expect(audit("vt", log([...RUNS, RUNS[0] as string])).status).toBe(1);
		});
		test.each(["replay=", "pair=", "tests=700"])(
			"rejects stale evidence for %s",
			(key) => {
				expect(
					audit("vt", log(RUNS.map((x) => x.replace(key, `${key}1`)))).status,
				).toBe(1);
			},
		);
		test("rejects repeated or incomplete counts", () => {
			for (const replacement of [
				"added=2 added=2",
				"added=2x",
				"added=2 removed=1",
				"added=2 changed=4",
			]) {
				expect(
					audit("vt", log(RUNS.map((x) => x.replace("added=2", replacement))))
						.status,
				).toBe(1);
			}
		});
		test("rejects unequal pane tests", () => {
			expect(
				audit(
					"vt",
					log(RUNS.map((x) => x.replace("tsan passed 700", "tsan passed 701"))),
				).status,
			).toBe(1);
		});
		test("fails when an addition has no disposition in the finding", () => {
			const r = audit("vt", log(RUNS, "added=3 inherited=1"));
			expect(r.out).toContain("3 upstream additions but 2 dispositions");
			expect(r.status).toBe(1);
		});
	});

	test.each([
		["no log", undefined, "log"],
		["an empty log", "", "log"],
		["2 of its layers", layers([1, 3]), "Layer 2"],
	])("fails with %s", (_, log, reason) => {
		const r = audit("ghostty", log);
		expect(r.out).toContain(reason);
		expect(r.status).not.toBe(0);
	});

	test.each([
		["recorded finding", "no 'baseline:' receipt"],
		[
			"baseline: added=4 inherited=2 adopted=0 pending=0 opted-out=0 not-applicable=1 asked=0 vt=1.0.2",
			"4 upstream additions but 3 dispositions",
		],
		[
			"baseline: added=3 inherited=2 adopted=1 pending=0 not-applicable=0 asked=0 vt=1.0.2",
			"baseline receipt is missing: opted-out",
		],
		[
			"baseline: added=1 inherited=1 adopted=0 pending=0 opted-out=0 not-applicable=0 asked=0",
			"baseline receipt is missing vt=",
		],
		// The run asks the operator about each feature that it leaves out.
		[
			"baseline: added=1 inherited=1 adopted=0 pending=0 opted-out=0 not-applicable=0 vt=1.0.2",
			"baseline receipt is missing: asked",
		],
		[
			"baseline: added=3 inherited=1 adopted=0 pending=0 opted-out=2 not-applicable=0 asked=1 vt=1.0.2",
			"2 opted out but only 1 put to the operator",
		],
	])("fails with the receipt '%s'", (text, reason) => {
		const r = audit("ghostty", receipt(text));
		expect(r.out).toContain(reason);
		expect(r.out).toContain("Audit layer verification: 1 issue(s) found");
		expect(r.status).not.toBe(0);
	});
});

describe("the steps that /update-yen follows", () => {
	const row = (page: string, step: string) =>
		read(`${SKILL}/references/${page}.md`)
			.split("\n")
			.find((line) => line.startsWith(`| ${step} |`)) ?? "";

	test("a check of a saved file refuses the file of an earlier run", () => {
		for (const [page, step] of [
			["vendor-check", "VC-01"],
			["vendor-update", "VU-01"],
			["zip-build", "BD-03"],
		] as const)
			expect(row(page, step), `${page} ${step}`).toMatch(
				/-nt .*-eval-run\.id|-nt "\$RUN"/,
			);
	});

	test("RL-04 runs all gates as one check, so that a pass cannot hide a failure", () => {
		for (const part of [
			"set -o pipefail;",
			"bun run check:full &&",
			"react-doctor@latest . --verbose --scope changed --base main",
		])
			expect(row("zip-release", "RL-04")).toContain(part);
	});
});

describe("the record of a release run", () => {
	/** A repository of its own, so that no case writes to the record of a real run. */
	function sandbox() {
		const root = folder();
		cpSync(join(repoRoot, SKILL, "scripts"), join(root, SKILL, "scripts"), {
			recursive: true,
		});
		const telemetry = join(root, "tmp/skill-telemetry");
		const day = (daysAgo: number) =>
			bash('date "$1" +%Y%m%d', [`-v-${daysAgo}d`]).out.trim();
		const file = (skill: string, daysAgo = 0) =>
			join(telemetry, `${skill}-eval-${day(daysAgo)}.jsonl`);
		return {
			file,
			root,
			telemetry,
			record(
				skill: string,
				daysAgo: number,
				results: Record<string, boolean>,
				run_id?: string,
			) {
				mkdirSync(telemetry, { recursive: true });
				writeFileSync(
					file(skill, daysAgo),
					Object.entries(results)
						.map(([id, pass]) =>
							JSON.stringify({ run_id, check_id: id, desc: "a check", pass }),
						)
						.join("\n"),
				);
			},
			run: (args: string[], heartbeat = "0") =>
				bash('"$@"', [
					"/usr/bin/env",
					`YEN_SKILL_EVAL_HEARTBEAT_SECONDS=${heartbeat}`,
					"/bin/bash",
					join(root, SKILL, "scripts/eval-phase.sh"),
					...args,
				]),
		};
	}
	const FAIL = { out: expect.stringContaining("Result: FAIL"), status: 1 };
	const PASS = { out: expect.stringContaining("Result: PASS"), status: 0 };

	test("fails when it holds no check", () => {
		const s = sandbox();
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(FAIL);
		s.record("yen-vendor", 0, { VC1: true, VG1: true });
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(FAIL);
	});

	test("the vendor summary requires status and theme review even when all vendors are current", () => {
		for (const [first, second] of [
			["VC-01", "VC-02"],
			["VC-02", "VC-01"],
		] as const) {
			const s = sandbox();
			expect(
				s.run(["check", "yen-vendor", first, "first", "true"]).status,
			).toBe(0);
			const incomplete = s.run(["summary", "yen-vendor"]);
			expect(incomplete).toMatchObject(FAIL);
			expect(incomplete.out).toContain(second);
			expect(
				s.run(["check", "yen-vendor", second, "second", "true"]).status,
			).toBe(0);
			expect(s.run(["summary", "yen-vendor"])).toMatchObject(PASS);
			expect(
				s.run(["check", "yen-vendor", "VC-02", "recheck", "false"]).status,
			).toBe(1);
			expect(s.run(["summary", "yen-vendor"])).toMatchObject(FAIL);
		}
	});

	test("takes the checks of each phase, in lines that a reader can parse", () => {
		const s = sandbox();
		const desc = 'regex \\. and \\[deploy\\] with a "quote"';
		for (const [skill, id] of [
			["yen-vendor", "VC-01"],
			["update-yen", "PF-01"],
			["yen-deps", "DP-01"],
		] as const) {
			expect(s.run(["check", skill, id, desc, "true"]).status, skill).toBe(0);
			expect(
				JSON.parse(readFileSync(s.file(skill), "utf8").trim()),
			).toMatchObject({ check_id: id, desc, pass: true });
			if (skill === "yen-vendor")
				expect(s.run(["check", skill, "VC-02", "themes", "true"]).status).toBe(
					0,
				);
			expect(s.run(["summary", skill])).toMatchObject(PASS);
		}
	});

	test("refuses a check that its summary would not count, and one that runs nothing", () => {
		const s = sandbox();
		for (const [skill, id, command] of [
			["yen-vendor", "VG1", "true"],
			["yen-vendor", "VB-01", "true"],
			["update-yen", "SMOKE-01", "true"],
			["yen-deps", "VC-01", "true"],
			["yen-deps", "DP1", "true"],
			["yen-vendor", "VC-01", ""],
			["yen-vendor", "VC-02", "   "],
			["yen-vendor", "VC-02\nVA-01", "true"],
		] as const) {
			const r = s.run(["check", skill, id, "a check", command]);
			expect(r.out).toContain(`'${id}'`);
			expect(r.status, `${skill} ${id}`).toBe(2);
		}
		expect(readdirSync(s.telemetry)).toEqual([]);
	});

	test("counts the checks of this run alone", () => {
		const s = sandbox();
		s.run(["begin", "yen-vendor"]);
		s.run(["check", "yen-vendor", "VA-02", "an earlier run", "true"]);
		s.run(["begin", "yen-vendor"]);
		s.run(["check", "yen-vendor", "VC-01", "this run", "true"]);
		s.run(["check", "yen-vendor", "VC-02", "theme review", "true"]);
		const r = s.run(["summary", "yen-vendor"]);
		expect(r).toMatchObject(PASS);
		expect(r.out).toContain("Total checks (latest result per check ID): 2\n");
		expect(r.out).toContain("(1 check(s) from earlier runs today excluded)");
		s.run(["check", "yen-vendor", "VU-01", "a failure", "false"]);
		const failed = s.run(["summary", "yen-vendor"]);
		expect(failed).toMatchObject(FAIL);
		expect(failed.out).toContain("[FAIL] VU-01: a failure");
	});

	test("a lost vendor run ID cannot combine two runs", () => {
		const s = sandbox();
		const path = join(s.telemetry, "yen-vendor-eval-run.id");
		s.run(["check", "yen-vendor", "VC-01", "status", "true"]);
		s.run(["begin", "yen-vendor"]);
		s.run(["check", "yen-vendor", "VC-02", "themes", "true"]);
		rmSync(path);
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(FAIL);
	});
	test("a vendor update requires a second check of the resulting inventory", () => {
		const s = sandbox();
		for (const id of ["VC-01", "VC-02", "VU-01"])
			s.run(["check", "yen-vendor", id, "passing", "true"]);
		const before = s.run(["summary", "yen-vendor"]);
		expect(before).toMatchObject(FAIL);
		expect(before.out).toContain("VK-04");
		s.run(["check", "yen-vendor", "VK-04", "final theme check", "true"]);
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(PASS);
	});
	test("an update after the inventory check needs another inventory check", () => {
		const s = sandbox();
		const check = (id: string) =>
			s.run(["check", "yen-vendor", id, "passing", "true"]);
		for (const id of ["VC-01", "VC-02", "VU-01", "VK-04"]) check(id);
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(PASS);
		check("VU-01");
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(FAIL);
		check("VK-04");
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(PASS);
	});
	test("yesterday's vendor update still needs today's inventory check", () => {
		const s = sandbox();
		s.run(["begin", "yen-vendor"]);
		const id = readFileSync(
			join(s.telemetry, "yen-vendor-eval-run.id"),
			"utf8",
		);
		s.record("yen-vendor", 1, { "VU-01": true, "VK-04": true }, id);
		for (const check of ["VC-01", "VC-02"])
			expect(
				s.run(["check", "yen-vendor", check, "current", "true"]).status,
			).toBe(0);
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(FAIL);
		s.run(["check", "yen-vendor", "VK-04", "inventory", "true"]);
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(PASS);
	});
	test("a check cannot move to a vendor run that began while it was running", () => {
		const s = sandbox();
		s.run(["begin", "yen-vendor"]);
		const start = `bash "${join(s.root, SKILL, "scripts/eval-phase.sh")}" begin yen-vendor`;
		const interrupted = s.run([
			"check",
			"yen-vendor",
			"VC-01",
			"status",
			start,
		]);
		s.run(["check", "yen-vendor", "VC-02", "themes", "true"]);
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(FAIL);
		expect(interrupted.status).not.toBe(0);
	});
	test("keeps a failure from before midnight until its check passes, and no pass", () => {
		const s = sandbox();
		s.run(["begin", "yen-vendor"]);
		const id = readFileSync(
			join(s.telemetry, "yen-vendor-eval-run.id"),
			"utf8",
		);
		s.record("yen-vendor", 1, { "VA-04": false, "VC-01": true }, id);
		s.record("yen-vendor", 0, { "VA-01": true }, id);
		const open = s.run(["summary", "yen-vendor"]);
		expect(open).toMatchObject(FAIL);
		expect(open.out).toContain("[FAIL] VA-04");
		expect(open.out).toContain("Passed (latest): 1\n");
		s.record(
			"yen-vendor",
			0,
			{ "VA-01": true, "VA-04": true, "VC-02": true, "VK-04": true },
			id,
		);
		expect(s.run(["summary", "yen-vendor"]).out).toContain("VC-01");
		s.record(
			"yen-vendor",
			0,
			{
				"VA-01": true,
				"VA-04": true,
				"VC-01": true,
				"VC-02": true,
				"VK-04": true,
			},
			id,
		);
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(PASS);
	});

	test("leaves out a failure from before midnight of another run than this one", () => {
		const s = sandbox();
		s.record("yen-vendor", 1, { "VA-04": false });
		s.run(["begin", "yen-vendor"]);
		s.run(["check", "yen-vendor", "VC-01", "this run", "true"]);
		s.run(["check", "yen-vendor", "VC-02", "theme review", "true"]);
		expect(s.run(["summary", "yen-vendor"])).toMatchObject(PASS);
	});

	test("counts a file as newer than the run that began just before it", () => {
		// The shell of macOS compares whole seconds.
		const s = sandbox();
		s.run(["begin", "yen-deps"]);
		const output = join(s.telemetry, "yen-deps-ncu.out");
		writeFileSync(output, "fresh\n");
		expect(
			bash('test "$1" -nt "$2"', [
				output,
				join(s.telemetry, "yen-deps-eval-run.id"),
			]).status,
		).toBe(0);
	});

	test("takes the result of the last step, also after a step that ran as `command`", () => {
		const s = sandbox();
		const r = s.run(
			["check", "yen-vendor", "VA-02", "steps", "command env true; exit 7"],
			"20",
		);
		expect(r.out).toContain("[FAIL] VA-02");
		expect(r.status).toBe(7);
	});

	test("says that a long check still runs, and does not wait after a short one", () => {
		const s = sandbox();
		const long = s.run(
			["check", "yen-vendor", "VC-01", "slow", "sleep 2.5"],
			"1",
		);
		expect(long.out).toContain("[RUNNING] VC-01: slow");
		expect(long.out).toContain("[PASS] VC-01");
		// Well above the time of a check on a loaded Mac, and below the interval.
		const started = performance.now();
		s.run(["check", "yen-vendor", "VC-01", "instant", "true"], "50");
		expect(performance.now() - started).toBeLessThan(40_000);
	});

	test("lies in the repository when the skill is reached through a link", () => {
		// The skill folders of the agents are links into the repository.
		const s = sandbox();
		const home = folder();
		mkdirSync(join(home, "codex/skills"), { recursive: true });
		symlinkSync(join(s.root, SKILL), join(home, "codex/skills/update-yen"));
		const script = (name: string, ...args: string[]) =>
			bash('"$@"', [
				"/bin/bash",
				join(home, "codex/skills/update-yen/scripts", name),
				...args,
			]);
		expect(script("eval-phase.sh", "begin", "probe").status).toBe(0);
		expect(readdirSync(s.telemetry)).toContain("probe-eval-run.id");
		expect(readdirSync(home)).toEqual(["codex"]);

		writeFileSync(join(s.root, "package.json"), "{}\n");
		bash("git init -q . && git add package.json", [], {}, s.root);
		expect(script("verify-agent-work.sh", "verify").out).toContain(
			"[PASS] in the release commit: package.json",
		);
		mkdirSync(join(s.root, "yen-terminal"));
		writeFileSync(
			join(s.root, "yen-terminal/.yazi-baseline"),
			"version=stand-in\n",
		);
		expect(script("verify-audit-layers.sh", "yazi").out).toContain(
			"[PASS] yen-terminal/.yazi-baseline",
		);
	});
});
