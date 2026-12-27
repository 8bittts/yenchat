// The checks that a release passes on its way out must be able to refuse. Each
// one runs here against a copy, a throwaway repository or a stand-in tool. The
// release runs this file by its path (scripts/03-verify-components.sh).

import {
	afterEach,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Each case starts many shells; a loaded Mac needs more than 5 seconds.
setDefaultTimeout(120_000);

const repoRoot = join(import.meta.dir, "..");
const SKILL = ".agents/skills/update-yen";
const AGENT_CHECK = `${SKILL}/scripts/verify-agent-work.sh`;
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

let dir = "";
const at = (path: string) => join(dir, path);
beforeEach(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-release-guard-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function put(path: string, text: string) {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text, { mode: 0o755 });
}
function copy(path: string) {
	mkdirSync(dirname(at(path)), { recursive: true });
	cpSync(join(repoRoot, path), at(path), { recursive: true });
}
function run(
	command: string[],
	options: { cwd?: string; env?: Record<string, string> } = {},
) {
	const [name = "", ...args] = command;
	// A YEN pane exports names that the release refuses (require_full_gates).
	const inherited = { ...process.env };
	for (const key of Object.keys(inherited))
		if (/^_?YEN_/.test(key)) delete inherited[key];
	const r = spawnSync(name, args, {
		cwd: options.cwd ?? dir,
		encoding: "utf8",
		env: {
			...inherited,
			PATH: `${at("bin")}:${process.env.PATH}`,
			...options.env,
		},
	});
	return { out: `${r.stdout}${r.stderr}`, status: r.status };
}
function git(...args: string[]) {
	const r = run(["git", ...args]);
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.out}`);
}
/** A repository in the case folder. */
function repository() {
	git("init", "-q", "-b", "main", ".");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
}
/** Commits everything and publishes it to a remote of its own. */
function publish(subject: string) {
	git("init", "-q", "--bare", at("remote.git"));
	git("remote", "add", "origin", at("remote.git"));
	put(".git/info/exclude", "/remote.git/\n/bin/\n/scripts/\n/tmp/\n");
	git("add", "-A");
	git("commit", "-qm", subject);
	git("push", "-q", "origin", "HEAD:main");
}

describe("the steps that /update-yen follows", () => {
	test("each test that they name exists", () => {
		const files = readdirSync(join(repoRoot, "tests"));
		for (const page of ["SKILL.md", "references/zip-build.md"]) {
			const named = (
				read(`${SKILL}/${page}`).match(/(?<![\w/-])tests\/[\w.-]+/g) ?? []
			).map((path) => path.slice("tests/".length).replace(/[.-]+$/, ""));
			expect(named.length, page).toBeGreaterThan(0);
			const missing = named.filter(
				(name) => !files.some((f) => f === name || f.startsWith(`${name}-`)),
			);
			expect(missing, page).toEqual([]);
		}
	});

	// Each of these rows is the command that the release runs. Without its option
	// the command still passes, and proves less.
	test.each([
		["zip-preflight", "PF-04", "/scripts/14-vendor.sh --check --release`"],
		// The default mode can skip the native slice.
		["zip-build", "BD-02", "YEN_COMPONENT_XCODE_REGRESSION_MODE=always bash "],
		// A launch of the signed app itself can put an attribute on it that the
		// release refuses, and shares the settings of the operator's own YEN.
		["zip-verify", "VF-01", "/scripts/manual/18-make-verify-copy.sh && "],
		["zip-verify", "VF-01", '-if-needed.sh --app "$V/YENVerify.app" 2>&1'],
	])("%s %s keeps %s", (page, step, part) => {
		const row = read(`${SKILL}/references/${page}.md`)
			.split("\n")
			.find((line) => line.startsWith(`| ${step} |`));
		expect(row).toContain(part);
	});
});

describe("the first phase of a release build", () => {
	const TOOLS = {
		// The script pipes a program to it; without a reader that write can fail.
		clang: "cat > /dev/null",
		codesign: "exit 0",
		xcrun: "echo history",
	};
	const STEPS = {
		"customizations/validate-environment.sh": "exit 0",
		"scripts/01-verify-release-target.sh": "exit 0",
		"scripts/03-verify-components.sh": "exit 0",
		"scripts/12-verify-vendor-audit.sh": "exit 0",
		"scripts/14-vendor.sh": '[ "$*" = --check ]',
		"scripts/lib/signing-constants.sh": "",
		"scripts/lib/sparkle-tools.sh": "require_pinned_sparkle_tools() { :; }",
		"tools/sparkle/bin/generate_keys": '[ "$*" = -p ]',
	};
	const preflight = (broken: Record<string, string> = {}, env = {}) => {
		for (const name of ["constants", "files"])
			put(
				`scripts/lib/release-${name}.sh`,
				readFileSync(join(repoRoot, `scripts/lib/release-${name}.sh`), "utf8"),
			);
		put(
			"scripts/lib/version-utils.sh",
			readFileSync(join(repoRoot, "scripts/lib/version-utils.sh"), "utf8"),
		);
		for (const [name, body] of Object.entries(TOOLS))
			put(`bin/${name}`, `#!/bin/bash\n${broken[name] ?? body}\n`);
		for (const [path, body] of Object.entries(STEPS))
			put(path, `#!/bin/bash\n${broken[path] ?? body}\n`);
		return run(
			[
				"/bin/bash",
				"-c",
				'set -euo pipefail; REPO_ROOT="$PWD" BUILD_ONLY=false SKIP_VENDOR=false PREBUILD_COMPONENT_GATE_MODE=enforce NOTARIZATION_PROFILE=p NOTARIZATION_KEYCHAIN=k SIGNING_IDENTITY=i; source "$1"; echo PASSED',
				"_",
				join(repoRoot, "scripts/lib/build-release-phases/01-preflight.sh"),
			],
			{ env },
		);
	};

	test("stops before the build on a variable that the finalizer refuses", () => {
		const { out, status } = preflight({}, { YEN_VERBOSE_OVERLAYS: "1" });
		expect(out).toContain("YEN_VERBOSE_OVERLAYS=1 can weaken a gate");
		expect(out).not.toContain("PASSED");
		expect(status).toBe(1);
		expect(preflight({}, { YEN_ZIP_NOTIFY: "0" }).status).toBe(0);
	});

	test("passes when each check passes", () => {
		expect(preflight()).toMatchObject({
			out: expect.stringContaining("PASSED"),
			status: 0,
		});
	});

	test("does not judge a variable of the terminal that runs the tests", () => {
		process.env.YEN_TEST_INHERITED = "1";
		try {
			expect(preflight()).toMatchObject({
				out: expect.stringContaining("PASSED"),
				status: 0,
			});
		} finally {
			delete process.env.YEN_TEST_INHERITED;
		}
	});

	test.each([
		["customizations/validate-environment.sh", "exit 3", "Environment"],
		["codesign", "exit 1", "signing certificate unavailable"],
		["xcrun", "exit 1", "Notarization profile 'p' is unavailable"],
		["xcrun", "exit 0", "returned no positive receipt"],
		["scripts/01-verify-release-target.sh", "exit 1", "release credentials"],
		["tools/sparkle/bin/generate_keys", "exit 1", "EdDSA private key"],
		["scripts/14-vendor.sh", "exit 1", "Vendor hard gate failed"],
		["scripts/12-verify-vendor-audit.sh", "exit 1", "audit doc check failed"],
		["scripts/03-verify-components.sh", "exit 1", "component gate failed"],
	])("stops when %s ends with %s", (name, body, reason) => {
		const { out, status } = preflight({ [name]: body });
		expect(out).toContain(reason);
		expect(out).not.toContain("PASSED");
		expect(status).toBe(1);
	});
});

test("a build that is not for release checks its signature and does not sign again", () => {
	// Xcode signs the app with the entitlements of the configuration; a new ad
	// hoc signature carries none.
	put("bin/codesign", '#!/bin/bash\necho "$1" >> calls\nexit "$SIGNATURE"\n');
	const build = (SIGNATURE: string) =>
		run(
			[
				"/bin/bash",
				"-c",
				'set -e; BUILD_ONLY=true; LOCAL_BUILD=false; BUILT_APP=YEN.app; source "$1"',
				"_",
				join(repoRoot, "scripts/lib/build-release-phases/06-package.sh"),
			],
			{ env: { SIGNATURE } },
		);
	expect(build("0").out).toContain("BUILD COMPLETE (build-only)");
	const broken = build("1");
	expect(broken.out).not.toContain("BUILD COMPLETE");
	expect(broken.status).toBe(1);
	expect(readFileSync(at("calls"), "utf8")).toBe("--verify\n--verify\n");
});

test.each([
	["the repository cannot be reached", "", 1, "not reachable"],
	["the answer is empty", "", 0, "not public"],
	["the repository is private", "private\\ttrue\\n", 0, "not public"],
	["the session cannot push", "public\\tfalse\\n", 0, "cannot push"],
	["", "public\\ttrue\\n", 0, "visibility=public push=verified"],
])("the release target is refused when %s", (fault, answer, exit, message) => {
	copy("scripts/01-verify-release-target.sh");
	put("scripts/lib/release-constants.sh", 'GITHUB_RELEASES_REPO="o/r"\n');
	put("bin/gh", `#!/bin/bash\nprintf '%b' '${answer}'\nexit ${exit}\n`);
	const r = run(["/bin/bash", "scripts/01-verify-release-target.sh"]);
	expect(r.out).toContain(message);
	expect(r.status).toBe(fault ? 1 : 0);
});

describe("05-detect-failures.sh", () => {
	const gate = (env: Record<string, string>, ...args: string[]) =>
		run(["/bin/bash", "scripts/05-detect-failures.sh", ...args], {
			cwd: repoRoot,
			env: { YEN_ALLOW_GATE_DOWNGRADE: "", ...env },
		});

	test("does not run with a security gate downgraded", () => {
		const modes = [
			"YEN_ARTIFACT_URL_SCAN_GATE_MODE",
			"YEN_FINGERPRINT_GATE_MODE",
			"YEN_DMG_LAYOUT_GATE_MODE",
		];
		const { out, status } = gate(
			Object.fromEntries(modes.map((mode) => [mode, "report"])),
		);
		for (const mode of modes)
			expect(out).toContain(
				`Security gate ${mode}=report is not 'enforce'. Refusing to run downgraded.`,
			);
		expect(status).not.toBe(0);
	});

	test("refuses an app with an Intel part or for an older macOS", () => {
		put("YEN.app/Contents/Info.plist", '<plist version="1.0"><dict/></plist>');
		put("YEN.app/Contents/MacOS/yen", "");
		// The gate must still report when the program gives no version.
		put("yen.c", "int main(void) { return 1; }\n");
		const targets = ["arm64", "x86_64"].flatMap((arch) => ["-arch", arch]);
		const built = run([
			"clang",
			...targets,
			"-mmacosx-version-min=26.0",
			"-o",
			"YEN.app/Contents/MacOS/yen",
			"yen.c",
		]);
		expect(built).toEqual({ out: "", status: 0 });
		const { out, status } = gate(
			{},
			"--app",
			at("YEN.app"),
			"--commit",
			"HEAD",
		);
		expect(out).not.toContain("Refusing to run downgraded");
		expect(out).toContain(
			"Bundle architecture: Mach-O file is not arm64-only: Contents/MacOS/yen",
		);
		expect(out).toContain(
			"Packaged executable architecture, platform, or macOS deployment target is invalid",
		);
		expect(out).toContain("Could not parse main binary version");
		expect(out).toContain("RECEIPT gate=05-detect-failures");
		expect(status).not.toBe(0);
	});
});

test("the check of the staged release names each file that is missing", () => {
	const RELEASE = [
		"public/stable/version.json",
		"public/stable/version.sig",
		"public/stable/appcast.xml",
		"public/stable/YEN-1.160.dmg.sha256",
		"package.json",
		"rebuild/tracked/project-model.json",
		"yen-app/YEN.xcodeproj/project.pbxproj",
	];
	repository();
	copy(AGENT_CHECK);
	for (const path of RELEASE) put(path, "new\n");
	const check = () => run(["/bin/bash", AGENT_CHECK, "verify"]);
	const none = check();
	expect(none.out).toContain("[FAIL] nothing is staged");
	expect(none.status).toBe(1);

	git("add", "--", ...RELEASE);
	expect(check()).toMatchObject({
		out: expect.stringContaining("all checks passed"),
		status: 0,
	});
	for (const path of RELEASE) {
		git("rm", "-q", "--cached", "--", path);
		const { out, status } = check();
		const name = path.replace("YEN-1.160", "<release>");
		expect(out.match(/\[FAIL\] not staged: \S+/g), path).toEqual([
			`[FAIL] not staged: ${name}`,
		]);
		expect(status, path).toBe(1);
		git("add", "--", path);
	}
});

/** The check after the release is pushed, with one change to a good release. */
function published(change?: () => void) {
	repository();
	copy(AGENT_CHECK);
	put("public/stable/version.json", '{\n  "version": "1.201"\n}\n');
	publish("v1.201: Release [deploy]");
	// A release runs from a worktree with a branch of its own.
	git("branch", "-M", "release-worktree");
	change?.();
	return run(["/bin/bash", AGENT_CHECK, "release"]);
}

test("a published release passes", () => {
	expect(published()).toMatchObject({
		out: expect.stringContaining("all checks passed"),
		status: 0,
	});
});

test.each([
	[
		"HEAD is not on the remote main",
		() => git("commit", "-q", "--allow-empty", "-m", "docs: later"),
		"Remote main does not match HEAD",
	],
	[
		"Vercel would not build its commit",
		() => {
			git("commit", "-q", "--amend", "-m", "v1.201: Release");
			git("push", "-q", "origin", "+HEAD:main");
		},
		"No release commit matches",
	],
	[
		// Any repository that shipped once holds some release commit.
		"the newest release commit is of an earlier version",
		() => {
			put("public/stable/version.json", '{\n  "version": "1.202"\n}\n');
			git("commit", "-qam", "chore: next version");
			git("push", "-q", "origin", "HEAD:main");
		},
		"Newest release commit is v1.201 but version.json says 1.202",
	],
	[
		"a tracked file has an edit",
		() => put("public/stable/version.json", '{ "version": "1.201" }\n'),
		"Working tree dirty after commit",
	],
])("a published release is refused when %s", (_, change, message) => {
	const { out, status } = published(change);
	expect(out).toContain(message);
	expect(status).toBe(1);
});

describe("a release while Ghostty has newer commits", () => {
	const BASELINE = "yen-terminal/.ghostty-baseline";
	const PROJECT = "yen-app/YEN.xcodeproj/project.pbxproj";
	const project = (version: string, name = "YEN") =>
		put(PROJECT, `MARKETING_VERSION = ${version};\nPRODUCT_NAME = ${name};\n`);
	const commit = (subject: string, hoursAgo = 0) => {
		const date = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
		appendFileSync(at(BASELINE), "\n");
		const r = run(["git", "commit", "-qam", subject], {
			env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
		});
		if (r.status !== 0) throw new Error(r.out);
	};
	beforeEach(() => {
		repository();
		put(
			BASELINE,
			[
				`upstream_commit=${"1".repeat(40)}`,
				"upstream_version=main",
				"last_sync=2026-12-01",
				`source_archive_sha256=${"a".repeat(64)}`,
				"provenance_verification=github-verified-commit",
				"",
			].join("\n"),
		);
		project("1.999");
		publish("vendor: update ghostty");
	});
	const accepts = () =>
		run([
			"/bin/bash",
			"-c",
			'source "$1"; if release_vendor_window_accepts_ghostty "$PWD"; then echo "ACCEPT $RELEASE_VENDOR_WINDOW_EVIDENCE"; else echo "REFUSE $RELEASE_VENDOR_WINDOW_REASON"; fi',
			"_",
			join(repoRoot, "scripts/lib/release-vendor-window.sh"),
		]).out;

	test("ships a baseline that was audited and published today", () => {
		expect(accepts()).toMatch(
			/^ACCEPT baseline_commit=[0-9a-f]{12} age_hours=0 window_hours=24$/m,
		);
		// The release writes its version into the project before this check.
		project("2.000");
		expect(accepts()).toStartWith("ACCEPT ");
	});

	test.each([
		[
			"the baseline has an edit",
			() => appendFileSync(at(BASELINE), "edited\n"),
			"vendor files are modified in the working tree",
		],
		[
			"the project has an edit beside its version",
			() => project("2.000", "Other"),
			"vendor files are modified in the working tree",
		],
		[
			"no vendor run committed the baseline",
			() => {
				commit("wip: baseline by hand");
				git("push", "-q", "origin", "HEAD:main");
			},
			"is not a vendor: commit (wip: baseline by hand)",
		],
		[
			"the baseline is older than a day",
			() => {
				commit("vendor: update ghostty", 30);
				git("push", "-q", "origin", "HEAD:main");
			},
			"is 30h old, outside the 24h release window",
		],
		[
			"the baseline was never pushed",
			() => commit("vendor: update ghostty"),
			"is not on origin/main; push the vendor run first",
		],
	])("is refused when %s", (_, change, reason) => {
		change();
		expect(accepts()).toStartWith("REFUSE ");
		expect(accepts()).toContain(reason);
	});

	test("needs the option --release, which only reads", () => {
		cpSync(join(repoRoot, "scripts"), at("scripts"), { recursive: true });
		put(
			"bin/curl",
			`#!/bin/bash\nprintf '%s\\n200' '{"total_commits": 3, "commits": []}'\n`,
		);
		mkdirSync(at("tmp"));
		const vendor = (...options: string[]) =>
			run(["/bin/bash", "scripts/14-vendor.sh", ...options, "ghostty"], {
				env: { TMPDIR: at("tmp"), YEN_GITHUB_API_CACHE_TTL_SECONDS: "0" },
			});
		expect(vendor("--check").status).toBe(1);
		const release = vendor("--check", "--release");
		expect(release.out).toContain(
			"RAN|release-window|accepted_behind_commits=3 ",
		);
		expect(release.status).toBe(0);
		const update = vendor("--release");
		expect(update.out).toContain("--release requires --check");
		expect(update.status).toBe(1);
	});
});

test("the native slice alone cannot pass when it is switched off", () => {
	const gate = "scripts/03-verify-components.sh";
	const { out, status } = run(["/bin/bash", gate, "--native-slice-only"], {
		cwd: repoRoot,
		env: { YEN_COMPONENT_XCODE_REGRESSION_MODE: "off" },
	});
	expect(status).not.toBe(0);
	// One unit of the whole gate is declared, and no other runs.
	expect(out.match(/^(RAN|SKIP)\|[^|]+/gm)).toEqual(["SKIP|xcode-regression"]);
	expect(out).toContain(
		"RECEIPT gate=03-verify-components-native-slice ran=0 skipped=1 declared=1 result=FAIL",
	);
	expect(run(["/bin/bash", gate, "--bogus"], { cwd: repoRoot }).status).toBe(2);
});

test("release files may name the release notes host, and no other host of the site", () => {
	const allowed = read("scripts/lib/artifact-url-domain-allowlist.txt")
		.split("\n")
		.filter((line) => line && !line.startsWith("#"))
		.join("\n");
	const passes = (host: string) =>
		spawnSync("grep", ["-Eq", allowed], { input: host }).status === 0;
	expect(
		[
			"yen.chat",
			"blog.yen.chat",
			"unlisted.yen.chat",
			"blog.yen.chat.example.org",
		].filter(passes),
	).toEqual(["yen.chat", "blog.yen.chat"]);
});
