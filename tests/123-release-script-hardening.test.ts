// What the build and release scripts refuse. Each case runs the script, or the
// library that it sources, on a small fixture. The release runs this file by
// its path (scripts/03-verify-components.sh).

import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import {
	copyFileSync,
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
import { brandingTree, runBranding } from "./fixtures/branding-tree";

// Compilers and many shells: a loaded Mac needs more than 5 seconds.
setDefaultTimeout(120_000);

const repoRoot = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

/** Runs a shell body with the repository in `$REPO` and more arguments after it. */
function bash(
	body: string,
	args: string[] = [],
	env: Record<string, string> = {},
) {
	const r = spawnSync("/bin/bash", ["-c", body, "test", ...args], {
		encoding: "utf8",
		env: { ...process.env, REPO: repoRoot, ...env },
	});
	return { out: `${r.stdout}${r.stderr}`, status: r.status };
}

let scratch = "";
beforeAll(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "yen-hardening-")));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
/** A new folder that the end of this file removes. */
const folder = () => mkdtempSync(join(scratch, "case-"));

/** Compiles a program that does nothing for one target. */
function compile(path: string, target: string) {
	const r = spawnSync(
		"xcrun",
		["clang", "-target", target, "-x", "c", "-", "-o", path],
		{ encoding: "utf8", input: "int main(void) { return 0; }" },
	);
	if (r.status !== 0) throw new Error(r.stderr);
	return path;
}
function tool(name: string, ...args: string[]) {
	const r = spawnSync(name, args, { encoding: "utf8" });
	if (r.status !== 0) throw new Error(`${name}: ${r.stderr}`);
}

describe("the workflow locks", () => {
	/** Run `body` with the lock library loaded and an empty folder in `$1`. */
	function withLock(body: string) {
		const dir = folder();
		const r = spawnSync(
			"/bin/bash",
			[
				"-c",
				`source "$2"
LOCK="$1/x.lock"; HELD=false
take() { acquire_yen_process_lock "$LOCK" HELD "$MARKER" "busy (pid {pid})" "no pid file" "failed"; }
${body}`,
				"lock",
				dir,
				join(repoRoot, "scripts/lib/workflow-lock.sh"),
			],
			{
				encoding: "utf8",
				env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", TMPDIR: dir },
			},
		);
		return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
	}

	test("a script's lock refuses a live run, and takes over from a dead one", () => {
		const live = withLock(
			'sleep 30 & P=$!; mkdir "$LOCK"; echo $P > "$LOCK/pid"; MARKER=sleep; take; rc=$?; kill $P; echo "want=$P held=$HELD"; exit $rc',
		);
		expect(live.status).toBe(1);
		const pid = /want=(\d+)/.exec(live.out)?.[1];
		expect(live.out).toContain(`busy (pid ${pid})`);
		expect(live.out).toContain("held=false");

		const dead = withLock(
			'true & P=$!; wait $P; mkdir "$LOCK"; echo $P > "$LOCK/pid"; MARKER=bash; take && echo "held=$HELD mine=$([ "$(cat "$LOCK/pid")" = $$ ] && echo yes)"',
		);
		expect(dead).toEqual({ status: 0, out: "held=true mine=yes" });

		const unknown = withLock('mkdir "$LOCK"; MARKER=bash; take');
		expect(unknown).toEqual({ status: 1, out: "no pid file" });
	});

	test("the shared lock refuses a second workflow, and a nested one joins it", () => {
		const r = withLock(
			`init_shared_workflow_lock /repo
acquire_shared_workflow_lock build || exit 9
( unset YEN_SHARED_WORKFLOW_LOCK_TOKEN; acquire_shared_workflow_lock vendor ) && exit 8
( acquire_shared_workflow_lock finalize && echo "joined=$YEN_SHARED_WORKFLOW_LOCK_ATTACHED" ) || exit 7
release_shared_workflow_lock
[ -d "$YEN_SHARED_WORKFLOW_LOCK_DIR" ] || echo released`,
		);
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("ERROR: Another workflow is running (build, pid ");
		expect(r.out).toContain("joined=true");
		expect(r.out).toContain("released");
	});

	test.each([
		[
			"a script's",
			'LOCK="$1/x.lock"; take_it() { acquire_yen_process_lock "$LOCK" HELD other busy "no pid" "not acquired"; }',
		],
		[
			"the shared",
			'init_shared_workflow_lock /repo; LOCK="$YEN_SHARED_WORKFLOW_LOCK_DIR"; take_it() { acquire_shared_workflow_lock build; }',
		],
	])(
		"%s lock left by a dead run goes to one of two runs that both saw it",
		(_, lock) => {
			// The other run takes the lock between this run's look at the dead
			// process and its takeover.
			const r = withLock(
				`${lock}
true & DEAD=$!; wait $DEAD
mkdir "$LOCK"; echo $DEAD > "$LOCK/pid"
DIR="$1"; LIB="$2"
kill() {
 [ "$2" = "$DEAD" ] || { builtin kill "$@"; return; }
 /bin/bash -c '. "$2"; ${lock.replaceAll("'", "'\\''")}; take_it; echo $? > "$1/other"; exec sleep 30' other "$DIR" "$LIB" & OTHER=$!
 until [ -s "$DIR/other" ]; do sleep 0.1; done
 return 1
}
take_it > /dev/null; rc=$?
echo "this=$rc other=$(cat "$DIR/other") holder=$([ "$(cat "$LOCK/pid")" = $OTHER ] && echo other || echo this) left=$(ls "$DIR" | grep -c stale)"
builtin kill $OTHER`,
			);
			expect(r.out).toBe("this=1 other=0 holder=other left=0");
		},
	);

	test("each build, signing and vendor script stops at its own lock and at the shared one", () => {
		// A copy, so that a script without its lock changes nothing here.
		const root = folder();
		for (const path of [
			"package.json",
			"scripts",
			"yen-cli/lib",
			"yen-terminal/customizations",
		])
			cpSync(join(repoRoot, path), join(root, path), { recursive: true });
		const bin = join(root, "bin");
		mkdirSync(bin);
		for (const name of ["curl", "gh", "zig"])
			writeFileSync(join(bin, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		const lockOf = (name: string, path: string) => {
			const { out } = bash('printf "%s\\n" "$1" | cksum | cut -d" " -f1', [
				path,
			]);
			return `yen-${name}-${out.trim()}.lock`;
		};
		for (const [script, name, path] of [
			["yen-terminal/customizations/build-release.sh", "build-release", root],
			["yen-terminal/customizations/finalize-build.sh", "finalize-build", root],
			["scripts/14-vendor.sh", "vendor", root],
			[
				"scripts/10-update-ghostty.sh",
				"ghostty-vendor",
				join(root, "yen-terminal"),
			],
		] as const)
			for (const lock of [lockOf(name, path), lockOf("workflow", root)]) {
				const locks = folder();
				mkdirSync(join(locks, lock));
				const r = bash('exec /bin/bash "$1"', [join(root, script)], {
					PATH: `${bin}:${process.env.PATH}`,
					TMPDIR: locks,
				});
				expect(r.out, `${script}: ${lock}`).toContain(
					`lock exists without a PID file: ${join(locks, lock)}`,
				);
				expect(r.status, `${script}: ${lock}`).toBe(1);
			}
	});
});

describe("the signature of version.json", () => {
	const pair = generateKeyPairSync("ed25519");
	const publicKey = pair.publicKey
		.export({ type: "spki", format: "der" })
		.subarray(-32)
		.toString("base64");
	const signature = sign(
		null,
		Buffer.from("signed\n"),
		pair.privateKey,
	).toString("base64");

	function check(text: string, body: string, env = {}) {
		const dir = folder();
		writeFileSync(join(dir, "file"), text);
		writeFileSync(join(dir, "file.sig"), body);
		return bash(
			'"$REPO/scripts/lib/verify-signed-file.sh" "$1/file" "$1/file.sig" "$2"',
			[dir, publicKey],
			env,
		);
	}

	test("passes for the signed file alone, and a refusal states its reason", () => {
		expect(check("signed\n", `${signature}\n`).status).toBe(0);
		for (const [text, body, reason] of [
			["changed\n", signature, "Verification Failure"],
			["signed\n", "QUJD", "wrong length"],
			["signed\n", "", "no base64 text"],
		] as const) {
			const r = check(text, body);
			expect(r.out).toContain(reason);
			expect(r.status, reason).not.toBe(0);
		}
	});

	test("is not checked by a tool that cannot check it", () => {
		for (const name of [
			"YEN_SIGNATURE_OPENSSL_BIN",
			"SIGNATURE_OPENSSL_BIN_CACHE",
		])
			expect(
				check("changed\n", signature, { [name]: "/usr/bin/true" }).status,
				name,
			).not.toBe(0);
	});
});

test("the documentation in the app does not name the engine, and public text may", () => {
	const root = brandingTree(repoRoot);
	try {
		mkdirSync(join(root, "public"));
		writeFileSync(join(root, "public/llms.txt"), "YEN is built on Ghostty\n");
		writeFileSync(
			join(root, "app/docs/docs-client.tsx"),
			"Built using libghostty\n",
		);
		expect(runBranding(root).out).toContain(
			"In-app docs contain Ghostty lineage tokens (1 matches; first: app/docs/docs-client.tsx:1:",
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a build stops when the engine preparation does not say that it ended", () => {
	const prepare = (said: string) => {
		const root = folder();
		writeFileSync(join(root, "prepare-engine.sh"), `printf '${said}'\n`);
		return bash(
			'set -eo pipefail; cd "$1"; REPO_ROOT="$1"; YEN_HOST_INFO_PLIST=absent; source "$REPO/scripts/lib/build-release-phases/03-overlays.sh"; echo NEXT_PHASE',
			[root],
		);
	};
	const count = "  Engine patches: 2 applied, 0 already in place\\n";
	const end = "  Engine prepared\\n";
	expect(prepare(count + end).out).toContain("NEXT_PHASE");
	for (const said of ["", count, end]) {
		const r = prepare(said);
		expect(r.out, said).toContain("printed no patch tally");
		expect(r.out, said).not.toContain("NEXT_PHASE");
		expect(r.status, said).toBe(1);
	}
});

test("a change to the engine preparation runs the native tests", () => {
	const paths = [
		"yen-terminal/prepare-engine.sh",
		"scripts/lib/engine-prep/patch-plan.json",
		"scripts/lib/engine-prep/patches/default-keybinds.new",
		"_docs/todos.md",
	];
	const { out } = bash(
		'source "$REPO/scripts/lib/native-component-paths.sh"; for p; do ! is_component_xcode_relevant_path "$p" || echo "$p"; done',
		paths,
	);
	expect(out.trim().split("\n")).toEqual(paths.slice(0, 3));
});

describe("macOS 27", () => {
	test("is the oldest version that the build scripts accept", () => {
		const bin = folder();
		writeFileSync(
			join(bin, "sw_vers"),
			'#!/bin/sh\nprintf "%s\\n" "$YEN_TEST_OS"\n',
			{ mode: 0o755 },
		);
		const check = (version: string) =>
			bash(
				'source "$REPO/yen-cli/lib/macos-version.sh" && require_yen_macos',
				[],
				{ PATH: `${bin}:${process.env.PATH}`, YEN_TEST_OS: version },
			);
		for (const version of ["13.6.9", "26.9.9", "", "unknown"]) {
			const r = check(version);
			expect(r.out).toContain("YEN requires macOS 27.0 or later");
			expect(r.status, version).toBe(1);
		}
		for (const version of ["27.0", "27.2.1", "28.0"])
			expect(check(version), version).toEqual({ out: "", status: 0 });
	});

	test("an app for a newer macOS than this one says so and stops", () => {
		const probe = join(folder(), "probe");
		const next = Number.parseInt(bash("sw_vers -productVersion").out, 10) + 1;
		const build = spawnSync(
			"xcrun",
			[
				"clang",
				"-target",
				`arm64-apple-macos${next}.0`,
				"-framework",
				"Foundation",
				join(
					repoRoot,
					"yen-terminal/overlays/macos/Sources/App/YENMinimumSystemVersion.m",
				),
				"-x",
				"c",
				"-",
				"-o",
				probe,
			],
			{ encoding: "utf8", input: "int main(void) { return 42; }" },
		);
		expect(build.status, build.stderr).toBe(0);
		const launch = spawnSync(probe, { encoding: "utf8" });
		expect(launch.stderr).toContain(`YEN requires macOS ${next}.0 or later`);
		expect(launch.status).toBe(1);
	});

	test("is the floor of each program that YEN builds into the app", () => {
		const root = folder();
		const app = join(root, "Contents/MacOS/yen");
		const bin = join(root, "Contents/Resources/bin");
		const pdf = join(bin, "yen-pdfthumb");
		mkdirSync(dirname(app), { recursive: true });
		mkdirSync(bin, { recursive: true });
		const plist = (floor: string) =>
			writeFileSync(
				join(root, "Contents/Info.plist"),
				`<plist version="1.0"><dict><key>LSMinimumSystemVersion</key><string>${floor}</string></dict></plist>`,
			);
		plist("27.0");
		compile(app, "arm64-apple-macos27.0");
		for (const name of ["pdf", "svg", "vid"])
			copyFileSync(app, join(bin, `yen-${name}thumb`));
		copyFileSync(app, join(bin, "yen-zstd"));
		const verify = () =>
			bash('/bin/bash "$REPO/scripts/lib/verify-macos-floor.sh" "$1"', [root]);
		const refused = (reason: string) => {
			const r = verify();
			expect(r.out).toContain(reason);
			expect(r.status).not.toBe(0);
		};
		expect(verify().status).toBe(0);

		plist("26.0");
		refused("requires 26.0, expected 27.0");
		plist("27.0");
		tool(
			"xcrun",
			"vtool",
			..."-set-build-version ios 27.0 27.0 -replace -output".split(" "),
			pdf,
			app,
		);
		refused("yen-pdfthumb (arm64) targets 'IOS");
		const old = compile(join(root, "old"), "x86_64-apple-macos26.0");
		tool("lipo", "-create", app, old, "-output", pdf);
		refused("yen-pdfthumb (x86_64) targets 'MACOS 26.0'");
		copyFileSync(app, pdf);
		expect(verify().status).toBe(0);
		rmSync(app);
		refused("Contents/MacOS/yen");
	});
});

test("a release takes from the generated feed only the patches of its own build", () => {
	const dir = folder();
	const dest = join(dir, "staged");
	mkdirSync(dest);
	const item = (build: string) =>
		`<item><sparkle:version>${build}</sparkle:version><sparkle:deltas><enclosure url="https://example.com/YEN${build}-1280.delta" sparkle:deltaFrom="1280" length="1" sparkle:edSignature="signature-${build}" /></sparkle:deltas></item>`;
	writeFileSync(
		join(dir, "feed.xml"),
		`<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel>${item("1283")}${item("1284")}</channel></rss>`,
	);
	for (const build of ["1283", "1284"])
		writeFileSync(join(dir, `YEN${build}-1280.delta`), "x");
	const r = bash(
		'python3 "$REPO/scripts/lib/select-release-deltas.py" "$1/feed.xml" 1284 "$1" "$1/staged"',
		[dir],
	);
	expect(r.status, r.out).toBe(0);
	expect(r.out).toContain('sparkle:edSignature="signature-1284"');
	expect(r.out).not.toContain("1283");
	expect(readdirSync(dest)).toEqual(["YEN1284-1280.delta"]);
});

describe("the paths that the branding gate needs", () => {
	/** A path the gate may guard on, relative to `yen-terminal/`. */
	const ROOTS = String.raw`(?:ghostty|\.\./yen-app|overlays/macos|customizations/icons)/`;

	test("an empty list fails", () => {
		const r = bash(
			'source "$REPO/scripts/lib/ghostty-paths.sh"; GHOSTTY_REQUIRED_PATHS=(); ghostty_paths_verify "$REPO/yen-terminal"',
		);
		expect(r.out).toContain("refusing to report success");
		expect(r.status).toBe(1);
	});

	// The gate runs most checks only when their file exists, so a file that
	// moved would switch its check off without a word.
	test("hold each path that a check looks for first", () => {
		const code = read("scripts/04-verify-branding.sh").replace(
			/^\s*#.*$/gm,
			"",
		);
		// Each guard form, literal and through a VAR="path" assignment. A form
		// this extractor does not know lets its files escape the list.
		const assigned = new Map(
			[...code.matchAll(new RegExp(`^([A-Z_]+)="(${ROOTS}[^"]+)"$`, "gm"))].map(
				(m) => [m[1], m[2] ?? ""],
			),
		);
		const guarded = new Set(
			[...code.matchAll(/(?:\[ -|subject_present )[fd] "([^"]+)"/g)]
				.map((m) => assigned.get(m[1]?.slice(1) ?? "") ?? m[1] ?? "")
				.filter((path) => new RegExp(`^${ROOTS}[^$]+$`).test(path)),
		);
		expect(guarded.size).toBeGreaterThan(30);
		for (const root of ["ghostty/", "../yen-app/", "overlays/macos/"])
			expect(
				[...guarded].filter((p) => p.startsWith(root)).length,
				root,
			).toBeGreaterThan(10);
		const { out } = bash(
			`source "$REPO/scripts/lib/ghostty-paths.sh"; printf '%s\\n' "\${GHOSTTY_REQUIRED_PATHS[@]#[fd]|}"`,
		);
		const required = new Set(out.trim().split("\n"));
		expect([...guarded].filter((path) => !required.has(path))).toEqual([]);
	});
});

describe("the tests that a release runs before its build", () => {
	const gate = read("scripts/03-verify-components.sh");
	const block = gate.slice(
		gate.indexOf("# Check 10:"),
		gate.indexOf("# Check 11:"),
	);
	/** Runs that check on a checkout with these tests and a stand-in for Bun. */
	function check(tests: string[], answer: string) {
		const root = folder();
		mkdirSync(join(root, "tests"));
		mkdirSync(join(root, "bin"));
		for (const name of tests) writeFileSync(join(root, "tests", name), "");
		writeFileSync(
			join(root, "bin/bun"),
			`#!/bin/bash\nprintf '%s\\n' "$@" > "${root}/asked"\n${answer}\n`,
			{ mode: 0o755 },
		);
		const { out } = bash(
			`set -euo pipefail; REPO_ROOT="$1"; DETAILS=""; PATH="$1/bin:$PATH"
fail() { echo "ISSUE: $1"; }; gate_unit_ran() { echo "RAN|$1|$2"; }
gate_unit_skipped() { echo "SKIP|$1|$2"; }; run_component_xcode_regression() { :; }
${block}`,
			[root],
		);
		const asked = readdirSync(root).includes("asked")
			? [
					...readFileSync(join(root, "asked"), "utf8").matchAll(
						/\/tests\/(.+)/g,
					),
				]
			: [];
		return { asked: asked.map((m) => m[1] ?? ""), out };
	}
	const all = readdirSync(join(repoRoot, "tests"));

	test("are those of the vendored engine, the gates and the bundled tools", () => {
		const { asked, out } = check(all, 'echo " 7 pass"');
		expect(out).toBe(`RAN|regression-tests|suites=${asked.length} pass=7\n`);
		expect(asked.map((name) => Number.parseInt(name, 10)).sort()).toEqual(
			[35, 45, 46, 119, 120, 123, 124, 127, 145, 169, 171, 259].sort(),
		);
	});

	test("stop the build when one fails, when none runs and when a file is gone", () => {
		expect(check(all, "exit 1").out).toContain(
			"ISSUE: Regression tests failed",
		);
		expect(check(all, 'echo " 0 pass"').out).toContain(
			"ISSUE: bun test reported zero passing assertions",
		);
		const gone = check(
			all.filter((name) => !name.startsWith("46-")),
			'echo " 7 pass"',
		);
		expect(gone.out).toContain(
			"ISSUE: Missing regression test: tests/46-artifact-fingerprint-gate.test.ts",
		);
		expect(gone.asked).toEqual([]);
	});
});

test("a vendor snapshot is only taken from a whole vendor run", () => {
	const root = folder();
	cpSync(join(repoRoot, "scripts"), join(root, "scripts"), { recursive: true });
	const vendors = bash(
		'source "$REPO/scripts/lib/vendor-manifest.sh"; vendor_manifest_keys',
	)
		.out.trim()
		.split("\n");
	const whole = [
		...vendors.map((name, n) => `  [${n + 1}] ${name}\n  Current (v1)`),
		"  Summary",
	];
	const snapshot = (mode: string, lines: string[], status = 1) => {
		writeFileSync(join(root, "answer"), `${lines.join("\n")}\n`);
		writeFileSync(
			join(root, "scripts/14-vendor.sh"),
			`#!/bin/bash\ncat "${root}/answer"\nexit ${status}\n`,
			{ mode: 0o755 },
		);
		return bash('"$1/scripts/40-vendor-parity-snapshot.sh" "$2" "$1/kept"', [
			root,
			mode,
		]);
	};
	expect(vendors.length).toBeGreaterThan(1);
	for (const [lines, status, reason] of [
		[whole, 3, "exited 3"],
		[["ERROR: Another workflow is running"], 1, "no Summary section"],
		[whole.slice(1), 1, `covered ${vendors.length - 1} of ${vendors.length}`],
	] as const) {
		const r = snapshot("--baseline", [...lines], status);
		expect(r.out).toContain(reason);
		expect(r.status, reason).toBe(1);
		expect(readdirSync(root)).not.toContain("kept");
	}
	expect(snapshot("--baseline", whole).status).toBe(0);
	expect(snapshot("--verify", whole).status).toBe(0);
	const drift = snapshot("--verify", [
		(whole[0] ?? "").replace("Current (v1)", "Current (v2)"),
		...whole.slice(1),
	]);
	expect(drift.out).toContain("[DRIFT]");
	expect(drift.status).toBe(1);
});

describe("each program in the app is for arm64 alone", () => {
	const SPARKLE = "Contents/Frameworks/Sparkle.framework/Versions/B";
	const EXEMPT = [
		`${SPARKLE}/Autoupdate`,
		`${SPARKLE}/Sparkle`,
		`${SPARKLE}/Updater.app/Contents/MacOS/Updater`,
		`${SPARKLE}/XPCServices/Downloader.xpc/Contents/MacOS/Downloader`,
		`${SPARKLE}/XPCServices/Installer.xpc/Contents/MacOS/Installer`,
	];
	const YEN = "Contents/MacOS/yen";
	let thin = "";
	let intel = "";
	let fat = "";
	let script = "";
	beforeAll(() => {
		const dir = folder();
		thin = compile(join(dir, "thin"), "arm64-apple-macos27.0");
		intel = compile(join(dir, "intel"), "x86_64-apple-macos26.0");
		fat = join(dir, "fat");
		tool("lipo", "-create", thin, intel, "-output", fat);
		script = join(dir, "script");
		writeFileSync(script, "#!/bin/sh\nexec true\n");
	});

	test("a program with another part, or without that part, is refused", () => {
		// /bin/ls holds x86_64 and arm64e, and no plain arm64.
		const others = [fat, intel, "/bin/ls", script, `${thin}-absent`];
		const { out } = bash(
			'source "$REPO/scripts/lib/signature-utils.sh"; for p; do ! assert_arm64_only_binary "$p" || echo "$p"; done',
			[thin, ...others],
		);
		expect(out).toBe(`${thin}\n`);
	});

	/** The check of a whole app after one edit. */
	function verify(edit?: (put: (path: string, from: string) => void) => void) {
		const app = join(folder(), "YEN.app");
		const put = (path: string, from: string) => {
			rmSync(join(app, path), { force: true });
			if (!from) return;
			mkdirSync(dirname(join(app, path)), { recursive: true });
			copyFileSync(from, join(app, path));
		};
		put(YEN, thin);
		put("Contents/Resources/bin/rg", thin);
		put("Contents/Resources/yen/notes.txt", script);
		for (const path of EXEMPT) put(path, fat);
		edit?.(put);
		return bash(
			'source "$REPO/scripts/lib/bundle-arch-policy.sh"; verify_bundle_arm64_only "$1"',
			[app],
		);
	}

	test("an app passes with the universal files of Sparkle alone", () => {
		expect(verify()).toEqual({
			out: "Verified arm64-only: 2 Mach-O files; 5 universal Sparkle files exempt.\n",
			status: 0,
		});
	});

	test.each([
		["no app executable", YEN, () => "", "app executable missing"],
		[
			"a script as its executable",
			YEN,
			() => script,
			"app executable is not a Mach-O file",
		],
		["a universal executable", YEN, () => fat, "not arm64-only"],
		["an Intel executable", YEN, () => intel, "not arm64-only"],
		[
			"another universal file",
			"Contents/Frameworks/libextra.dylib",
			() => fat,
			"not arm64-only",
		],
		[
			"an exemption without its file",
			EXEMPT[0] as string,
			() => "",
			"exemption names a file the bundle does not have",
		],
		[
			"a Sparkle file without arm64",
			EXEMPT[1] as string,
			() => intel,
			"exempt file has no arm64 slice",
		],
	])("an app is refused with %s", (_, path, from, reason) => {
		const r = verify((put) => put(path, from()));
		expect(r.out).toContain(`${reason}: ${path}`);
		expect(r.status).toBe(1);
	});
});

describe("the version of Sparkle that the app links", () => {
	const LIBRARY = 'source "$REPO/scripts/lib/sparkle-runtime-floor.sh"';
	const project = read("yen-app/YEN.xcodeproj/project.pbxproj");
	const PIN = "kind = exactVersion;";
	const check = (text: string) => {
		const path = join(folder(), "project.pbxproj");
		writeFileSync(path, text);
		return bash(`${LIBRARY}; assert_sparkle_runtime_floor "$1"`, [path]);
	};

	test("is at least the audited one", () => {
		const r = check(project);
		expect(r.out).toContain("exactVersion 2.9.6 >= 2.9.6");
		expect(r.status).toBe(0);
		// Xcode writes a name beside each identifier when it saves the project.
		const named = project.replace(
			/^(\s*[0-9A-F]+)( = [{]\s*isa = XCRemoteSwiftPackageReference;)/m,
			'$1 /* XCRemoteSwiftPackageReference "Sparkle" */$2',
		);
		expect(named).not.toBe(project);
		expect(check(named).status).toBe(0);
	});

	test.each([
		[
			"an older version",
			"version = 2.9.6;",
			"version = 2.9.5;",
			"exactVersion 2.9.5, below the audited floor 2.9.6",
		],
		[
			"a range from an older version",
			/kind = exactVersion;(\s*)version = 2\.9\.6;/,
			"kind = upToNextMajorVersion;$1minimumVersion = 2.5.1;",
			"upToNextMajorVersion 2.5.1, below the audited floor 2.9.6",
		],
		[
			"a branch",
			PIN,
			"kind = branch;",
			"requirement kind 'branch' has no comparable version",
		],
		["no version", "version = 2.9.6;", "", "no version in the Sparkle"],
		[
			"another package",
			"sparkle-project/Sparkle",
			"other/Sparkle",
			'no XCRemoteSwiftPackageReference "Sparkle" block',
		],
	])("is refused for %s", (_, from, to, reason) => {
		const r = check(project.replace(from, to));
		expect(r.out).toContain(reason);
		expect(r.status).toBe(1);
	});

	test("is refused without a project", () => {
		const r = bash(`${LIBRARY}; assert_sparkle_runtime_floor "$1"`, [
			join(scratch, "absent"),
		]);
		expect(r.out).toContain("project file missing");
		expect(r.status).toBe(1);
	});

	test("is compared number by number", () => {
		const { out } = bash(
			`${LIBRARY}; for v; do ! version_ge "$v" 2.9.6 || echo "$v"; done`,
			["2.9.6", "2.10.0", "3", "2.9.6.0", "2.9.6.1", "2.9", "2.9.5"],
		);
		expect(out.trim().split("\n")).toEqual([
			"2.9.6",
			"2.10.0",
			"3",
			"2.9.6.0",
			"2.9.6.1",
		]);
	});
});
