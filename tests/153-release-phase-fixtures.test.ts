import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const repoRoot = process.cwd();
test("theme branding gate checks the phase and rejects wrong or missing destinations", () => {
	fixture((root) => {
		const path = "scripts/lib/bundle-resource-phases/01-themes.sh";
		copy(root, path);
		const source = readFileSync(
			join(repoRoot, "scripts/04-verify-branding.sh"),
			"utf8",
		);
		const guard = source.slice(
			source.indexOf("# Check 18:"),
			source.indexOf("# Check 19:"),
		);
		const script = `REPO_ROOT="$PWD"
ISSUES=0
subject_present() { test -f "$2"; }
add_issue() { printf '%s\\n' "$*"; ISSUES=$((ISSUES + 1)); }
${guard}
exit "$ISSUES"`;
		expect(shell(root, script).status).toBe(0);
		write(join(root, path), 'mkdir -p "$APP_PATH/Contents/Resources/themes"\n');
		const wrong = shell(root, script);
		expect(wrong.status).toBe(1);
		expect(wrong.stdout).toContain("not targeting Resources/yen/themes/");
		rmSync(join(root, path));
		const missing = shell(root, script);
		expect(missing.status).toBe(1);
		expect(missing.stdout).toContain("Theme bundle phase missing");
	});
});
const phases = [
	"01-preflight.sh",
	"02-prepare.sh",
	"03-overlays.sh",
	"04-build.sh",
	"05-verify.sh",
	"06-package.sh",
];
const phaseRoot = join(repoRoot, "scripts/lib/build-release-phases");

function fixture(run: (root: string) => void) {
	const root = mkdtempSync(join(tmpdir(), "yen-release-phases-"));
	try {
		run(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
function write(path: string, content: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}
function copy(root: string, path: string) {
	write(join(root, path), readFileSync(join(repoRoot, path), "utf8"));
}
function shell(root: string, script: string, args: string[] = []) {
	return spawnSync("bash", ["-c", script, "fixture", ...args], {
		cwd: root,
		encoding: "utf8",
		env: {
			...process.env,
			TMPDIR: `${root}/`,
			ZIG_GLOBAL_CACHE_DIR: join(root, "zig-cache"),
		},
	});
}
/** The phases that the one timing line of a run names. */
function timedPhases(stdout: string, workflow: string) {
	const lines = stdout
		.split("\n")
		.filter((line) => line.startsWith(`TIMING|${workflow}|`));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toMatch(/ total=\d+s$/);
	return [...(lines[0] ?? "").matchAll(/(\d\d-[a-z]+)=\d+s/g)].map(
		(match) => `${match[1]}.sh`,
	);
}
function installOrchestrator(root: string, local = true) {
	copy(root, "yen-terminal/customizations/build-release.sh");
	copy(root, "scripts/lib/phase-timing.sh");
	copy(root, "scripts/lib/zig-sdk-workaround.sh");
	for (const name of ["version-utils", "upstream", "zip-notify"])
		write(join(root, `scripts/lib/${name}.sh`), "# fixture dependency\n");
	write(
		join(root, "scripts/lib/workflow-lock.sh"),
		`
init_shared_workflow_lock() { :; }
acquire_shared_workflow_lock() { echo shared-acquired; }
release_shared_workflow_lock() { echo shared-released; }
acquire_yen_process_lock() { mkdir -p "$1"; printf -v "$2" true; echo process-acquired; }
`,
	);
	for (const [index, name] of phases.entries()) {
		write(
			join(root, "scripts/lib/build-release-phases", name),
			`
test "$BUILD_ONLY" = true
test "$LOCAL_BUILD" = ${local}
test "$(pwd)" = "$REPO_ROOT/yen-terminal"
test "\u0024{sequence:-0}" = ${index}
sequence=${index + 1}
echo "phase=${name}"
`,
		);
	}
}

// The release sources its phases, so a syntax error in one shows only when the
// release comes to it.
test("every tracked shell script parses with the system's bash", () => {
	const files = spawnSync("git", ["ls-files", "*.sh"], { encoding: "utf8" })
		.stdout.trim()
		.split("\n");
	expect(files.length).toBeGreaterThan(100);
	const script = 'for file; do /bin/bash -n "$file" || echo "BAD $file"; done';
	const result = spawnSync("/bin/bash", ["-c", script, "parse", ...files], {
		encoding: "utf8",
	});
	expect(result.stdout + result.stderr).toBe("");
});

test("every phase file is one that its release script runs", () => {
	for (const [folder, declared] of [
		["build-release-phases", phases],
		// --publish runs 01-publish.sh in place of the phases that make the files.
		["finalize-build-phases", ["01-publish.sh", ...finalizePhases]],
		["bundle-resource-phases", bundlePhases],
	] as const)
		expect(readdirSync(join(repoRoot, "scripts/lib", folder)).sort()).toEqual(
			[...declared].sort(),
		);
});

describe("release build phases", () => {
	test("missing cleanup helper fails before preparation", () =>
		fixture((root) => {
			const result = shell(root, 'REPO_ROOT="$1"; source "$2"', [
				root,
				join(phaseRoot, "02-prepare.sh"),
			]);
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain("Build cleanup helper missing");
		}));

	test("orchestrator runs the phases in order in one shell, times each, and then releases the lock", () =>
		fixture((root) => {
			installOrchestrator(root);
			const result = shell(
				root,
				"bash yen-terminal/customizations/build-release.sh --local",
			);
			expect(result.status, result.stderr).toBe(0);
			expect(
				result.stdout.split("\n").filter((line) => line.startsWith("phase=")),
			).toEqual(phases.map((name) => `phase=${name}`));
			expect(result.stdout).toContain("shared-acquired");
			expect(result.stdout).toContain("process-acquired");
			expect(result.stdout.trim().endsWith("shared-released")).toBe(true);
			expect(timedPhases(result.stdout, "build-release")).toEqual(phases);
		}));
	test("a phase that does not parse fails the build", () =>
		fixture((root) => {
			installOrchestrator(root);
			write(
				join(root, "scripts/lib/build-release-phases/05-verify.sh"),
				"if [\n",
			);
			const result = shell(
				root,
				"bash yen-terminal/customizations/build-release.sh --local",
			);
			expect(result.status, result.stdout).not.toBe(0);
			expect(result.stdout).not.toContain("phase=06-package.sh");
		}));
	test("the build progress loop ends when the compiler ends", () => {
		// The loop slept 30 s between looks at the compiler, so a build that
		// ended one second after a look was reported 29 s later. Ten clean
		// builds in a row all read exactly "3m 00s" or "3m 30s".
		const result = spawnSync(
			"bash",
			[
				"-c",
				'eval "$(sed -n \'/^show_progress() {/,/^}/p\' "$1")"; sleep 1 & show_progress $!',
				"fixture",
				join(phaseRoot, "04-build.sh"),
			],
			{ encoding: "utf8" },
		);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toMatch(/Building\.\.\. 0m \d\ds/);
		// Far below 30 s, and far above what a loaded Mac adds to 1 s.
		expect(result.stdout).toMatch(/Build complete \(0m [01]\ds\)/);
	}, 45_000);
	// The build phase of a run whose lock refuses the second one.
	test.each([
		["-u YEN_SHARED_WORKFLOW_LOCK_TOKEN", "Another workflow is running"],
		["", "Another build-release.sh process is running"],
	])(
		"a build that a lock refuses leaves the running build its SDK folder (env %s)",
		(env, refusal) =>
			fixture((root) => {
				installOrchestrator(root);
				copy(root, "scripts/lib/workflow-lock.sh");
				const phase = join(
					root,
					"scripts/lib/build-release-phases/04-build.sh",
				);
				write(
					phase,
					`${readFileSync(phase, "utf8")}
ZIG_SDK_WORKAROUND_ORIG_PATH="$PATH"
ZIG_SDK_WORKAROUND_DIR="$TMPDIR/yen-zig-sdk-1"
mkdir "$ZIG_SDK_WORKAROUND_DIR"
env ${env} bash customizations/build-release.sh --local && exit 9
echo "left=$(ls -d "$TMPDIR"/yen-zig-* | wc -l | tr -d ' ')"
`,
				);
				const result = shell(
					root,
					"bash yen-terminal/customizations/build-release.sh --local",
				);
				expect(result.stdout).toContain(refusal);
				expect(result.stdout).toContain("left=1\n");
				expect(result.status, result.stderr).toBe(0);
				expect(
					readdirSync(root).filter((name) => name.startsWith("yen-")),
				).toEqual(["yen-terminal"]);
			}),
	);
	test("missing phase fails and still releases the workflow lock", () =>
		fixture((root) => {
			installOrchestrator(root);
			rmSync(join(root, "scripts/lib/build-release-phases/03-overlays.sh"));
			const result = shell(
				root,
				"bash yen-terminal/customizations/build-release.sh --local",
			);
			expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
			expect(result.stderr).toContain("03-overlays.sh");
			expect(result.stdout).toContain("shared-released");
			expect(result.stdout).not.toContain("phase=04-build.sh");
		}));
	test.each([
		["exit 7", 7],
		["kill -TERM $$", 143],
	] as const)(
		"a phase that ends early keeps its status, its time and the lock release: %s",
		(command, status) =>
			fixture((root) => {
				installOrchestrator(root);
				write(
					join(root, "scripts/lib/build-release-phases/02-prepare.sh"),
					`${command}\n`,
				);
				const result = shell(
					root,
					"bash yen-terminal/customizations/build-release.sh --local",
				);
				expect(result.status, result.stderr).toBe(status);
				expect(result.stdout).toContain("shared-released");
				expect(result.stdout).not.toContain("phase=03-overlays.sh");
				expect(timedPhases(result.stdout, "build-release")).toEqual(
					phases.slice(0, 2),
				);
			}),
	);

	test("a clean build and a build retry keep the caller's own Zig cache", () =>
		fixture((root) => {
			for (const name of ["build-cleanup.sh", "host-app.sh"])
				copy(root, `scripts/lib/${name}`);
			const own = "yen-terminal/ghostty/.yen-zig-global-cache/h/entry";
			for (const step of [
				`cd yen-terminal; LOCAL_BUILD=false; source "$1/02-prepare.sh"`,
				`eval "$(sed -n '/^clear_zig_build_caches() {/,/^}/p' "$1/04-build.sh")"; cd yen-terminal/ghostty; clear_zig_build_caches`,
			]) {
				write(join(root, own), "own");
				write(join(root, "zig-cache/h/entry"), "the caller's");
				const result = shell(root, `REPO_ROOT="$PWD"; ${step}`, [phaseRoot]);
				expect(existsSync(join(root, own)), result.stderr).toBe(false);
				expect(existsSync(join(root, "zig-cache/h/entry"))).toBe(true);
			}
		}));

	test("only --without-engine acknowledges an absent engine tree to the gates, and puts no Zig cache in it", () =>
		fixture((root) => {
			installOrchestrator(root);
			const phase = join(
				root,
				"scripts/lib/build-release-phases/01-preflight.sh",
			);
			write(
				phase,
				`${readFileSync(phase, "utf8")}
echo "without=$WITHOUT_ENGINE known=$(/usr/bin/printenv YEN_ALLOW_MISSING_VENDOR_TREE)"
echo "cache=$(/usr/bin/printenv ZIG_GLOBAL_CACHE_DIR | sed "s|$PWD/||")"
`,
			);
			// The Zig cache of an engine build lies in the engine tree.
			for (const [option, line] of [
				["", "without=false known=\ncache=ghostty/.yen-zig-global-cache\n"],
				["--without-engine", "without=true known=1\ncache=\n"],
			]) {
				const r = shell(
					root,
					`unset YEN_ALLOW_MISSING_VENDOR_TREE ZIG_GLOBAL_CACHE_DIR; bash yen-terminal/customizations/build-release.sh --local ${option}`,
				);
				expect(r.status, r.stderr).toBe(0);
				expect(r.stdout).toContain(line as string);
			}
		}));

	test("only a build without the engine goes on when the mirror is absent, and it prepares none", () =>
		fixture((root) => {
			for (const name of [
				"build-cleanup.sh",
				"host-app.sh",
				"version-utils.sh",
			])
				copy(root, `scripts/lib/${name}`);
			for (const rel of [
				"yen-app/YEN.xcodeproj/project.pbxproj",
				"yen-app/engine.json",
				"yen-app/share.json",
			])
				write(join(root, rel), "x\n");
			write(
				join(root, "public/stable/version.json"),
				'{ "version": "2.000" }\n',
			);
			write(join(root, "scripts/02-sync-versions.sh"), ":\n");
			write(join(root, "yen-terminal/prepare-engine.sh"), "echo PREPARED\n");
			const run = (without: boolean) =>
				shell(
					root,
					`set -eo pipefail; REPO_ROOT="$PWD"; YEN_HOST_WORK="$PWD/work"; LOCAL_BUILD=false; WITHOUT_ENGINE=${without}
upstream_tarball_url() { :; }; source scripts/lib/version-utils.sh; cd yen-terminal
source "$1/02-prepare.sh"; source "$1/03-overlays.sh"; echo NEXT_PHASE`,
					[phaseRoot],
				);
			const refused = run(false);
			expect(refused.stdout).toContain("ERROR: ghostty/ directory not found");
			expect(refused.status).toBe(1);
			const built = run(true);
			expect(built.status, built.stderr).toBe(0);
			expect(built.stdout).toContain("NEXT_PHASE");
			expect(built.stdout).not.toContain("PREPARED");
			expect(existsSync(join(root, "yen-terminal/ghostty"))).toBe(false);

			// An engine that stands beside it stays as its own build left it.
			const library = join(
				root,
				"yen-terminal/ghostty/macos/YENKit.xcframework/library.a",
			);
			write(library, "engine");
			expect(run(true).status).toBe(0);
			expect(existsSync(library)).toBe(true);
		}));

	/** Run the build phase of a real build-release.sh whose host build exits with this status. */
	function buildWithHost(
		root: string,
		mode: "--build-only" | "--local",
		hostStatus: number,
	) {
		installOrchestrator(root, mode === "--local");
		const phase = (name: string) =>
			join(root, "scripts/lib/build-release-phases", name);
		write(
			phase("03-overlays.sh"),
			`${readFileSync(phase("03-overlays.sh"), "utf8")}
VERSION=2.000 VERSION_SEMVER=2.0.0
source "${join(repoRoot, "scripts/lib/host-app.sh")}"
YEN_HOST_WORK="$REPO_ROOT/work"
zip_notify() { :; }
setup_zig_sdk_workaround() { :; }
teardown_zig_sdk_workaround() { :; }
yen_build_engine() { :; }
yen_build_host() { shift; echo "host build: $*"; return ${hostStatus}; }
`,
		);
		write(
			phase("04-build.sh"),
			`${readFileSync(join(phaseRoot, "04-build.sh"), "utf8")}\nsequence=4\n`,
		);
		const intents = "macos/Sources/Features/App Intents";
		mkdirSync(join(root, "yen-terminal/ghostty"), { recursive: true });
		for (const name of ["KeybindIntent", "GetTerminalDetailsIntent"])
			write(
				join(root, `yen-terminal/overlays/${intents}/${name}.swift`),
				readFileSync(
					join(repoRoot, `yen-terminal/overlays/${intents}/${name}.swift`),
					"utf8",
				),
			);
		return shell(
			root,
			`bash yen-terminal/customizations/build-release.sh ${mode}`,
		);
	}
	test.each([
		["--build-only", "--clean"],
		["--local", "--incremental"],
	] as const)(
		"%s builds the host with %s, and stops when that build fails",
		(mode, option) =>
			fixture((root) => {
				const built = buildWithHost(root, mode, 0);
				expect(built.stdout).toContain(`host build: ${option}\n`);
				expect(built.stdout).toContain("phase=06-package.sh");
				expect(built.status, built.stderr).toBe(0);
				const failed = buildWithHost(root, mode, 1);
				expect(failed.stdout).not.toContain("phase=05-verify.sh");
				expect(failed.status).toBe(1);
			}),
	);

	test("a Mac without the signing key builds, and says that the key was not compared", () =>
		fixture((root) => {
			write(
				join(root, "prepare-engine.sh"),
				"echo '  Engine patches: 0 applied, 1 already in place'; echo '  Engine prepared'\n",
			);
			const keyTool = join(root, "tools/sparkle/bin/generate_keys");
			write(
				join(root, "Info.plist"),
				'<plist version="1.0"><dict><key>SUPublicEDKey</key><string>key=</string></dict></plist>',
			);
			const build = (answer: string) => {
				write(keyTool, `#!/bin/bash\n${answer}\n`);
				chmodSync(keyTool, 0o755);
				return shell(
					root,
					'set -eo pipefail; REPO_ROOT="$PWD"; YEN_HOST_INFO_PLIST=Info.plist; source "$1"; echo NEXT_PHASE',
					[join(phaseRoot, "03-overlays.sh")],
				);
			};
			const without = build(
				"echo 'ERROR! No existing signing key found!' >&2; exit 1",
			);
			expect(without.stdout).toContain("SUPublicEDKey not compared");
			expect(without.stdout).toContain("NEXT_PHASE");
			expect(without.status).toBe(0);

			const same = build("echo key=");
			expect(same.stdout).toContain("SUPublicEDKey pre-build check passed");
			expect(same.status).toBe(0);
			const other = build("echo other=");
			expect(other.stdout).toContain("SUPublicEDKey mismatch");
			expect(other.status).toBe(1);
			rmSync(join(root, "Info.plist"));
			const gone = build("echo key=");
			expect(gone.stdout).toContain("SUPublicEDKey mismatch");
			expect(gone.status).toBe(1);
		}));

	test("the verify phase refuses a built app that trusts another key, or that has no plist", () =>
		fixture((root) => {
			for (const script of [
				"lib/verify-macos-floor",
				"12-verify-vendor-audit",
				"04-verify-branding",
			])
				write(join(root, `scripts/${script}.sh`), ":\n");
			const verify = (expected: string) =>
				shell(
					root,
					`set -eo pipefail; REPO_ROOT="$PWD"; YEN_HOST_APP=YEN.app; EXPECTED_SUPUBLIC_EDKEY=${expected}
yen_app_commit_matches() { :; }; git() { :; }; zip_notify() { :; }
eval "$(sed -n '/^assert_su_public_ed_key() {/,/^}/p' "$1/03-overlays.sh")"
source "$1/05-verify.sh"; echo NEXT_PHASE`,
					[phaseRoot],
				);
			write(
				join(root, "YEN.app/Contents/Info.plist"),
				'<plist version="1.0"><dict><key>SUPublicEDKey</key><string>key=</string></dict></plist>',
			);
			expect(verify("key=").stdout).toContain("NEXT_PHASE");
			expect(verify("other=").stdout).not.toContain("NEXT_PHASE");
			rmSync(join(root, "YEN.app/Contents/Info.plist"));
			const gone = verify("key=");
			expect(gone.stdout).toContain("SUPublicEDKey mismatch in built app");
			expect(gone.status).toBe(1);
		}));

	test.each(["true", "false"])(
		"build-only mode never finalizes (local=%s)",
		(local) =>
			fixture((root) => {
				const fakeBin = join(root, "bin");
				write(join(fakeBin, "codesign"), '#!/bin/bash\nprintf "SIGNED\\n"\n');
				chmodSync(join(fakeBin, "codesign"), 0o755);
				write(
					join(root, "customizations/finalize-build.sh"),
					"echo UNEXPECTED_FINALIZE; exit 9\n",
				);
				const result = shell(
					root,
					'PATH="$1:$PATH"; BUILD_ONLY=true; LOCAL_BUILD="$2"; BUILT_APP=fixture.app; source "$3"',
					[fakeBin, local, join(phaseRoot, "06-package.sh")],
				);
				expect(result.status, result.stderr).toBe(0);
				expect(result.stdout).toContain("BUILD COMPLETE");
				expect(result.stdout).not.toContain("UNEXPECTED_FINALIZE");
			}),
	);
	test("shipping mode propagates finalizer failure", () =>
		fixture((root) => {
			write(
				join(root, "customizations/finalize-build.sh"),
				"echo FINALIZER_RAN; exit 9\n",
			);
			const result = shell(
				root,
				'zip_notify() { echo "NOTICE:$1"; }; BUILD_ONLY=false; VERSION=1.260; source "$1"',
				[join(phaseRoot, "06-package.sh")],
			);
			expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
			expect(result.stdout).toContain("FINALIZER_RAN");
			expect(result.stdout).toContain("NOTICE:Release FAILED");
		}));
});

const finalizePhases = [
	"01-preflight.sh",
	"02-services.sh",
	"03-sign.sh",
	"04-dmg.sh",
	"05-metadata.sh",
	"06-appcast.sh",
	"07-upload.sh",
];
const finalizeRoot = join(repoRoot, "scripts/lib/finalize-build-phases");

function installFinalizer(root: string) {
	copy(root, "yen-terminal/customizations/finalize-build.sh");
	copy(root, "yen-terminal/customizations/generate-appcast.sh");
	copy(root, "scripts/lib/finalize-cleanup.sh");
	copy(root, "scripts/lib/phase-timing.sh");
	copy(root, "scripts/lib/release-files.sh");
	copy(root, "scripts/lib/release-constants.sh");
	copy(root, "scripts/lib/version-utils.sh");
	write(
		join(root, "scripts/release/check-feed.ts"),
		'console.log("RAN|release-feed|build=1260 files=1");\n',
	);
	write(join(root, "package.json"), "{}\n");
	// The pack record names a commit of another version, so this release is an
	// ordinary one.
	write(join(root, "public/stable/version.json"), '{ "version": "1.259" }\n');
	const git = (...args: string[]) => {
		const r = spawnSync("git", args, {
			cwd: root,
			encoding: "utf8",
			env: {
				...process.env,
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_AUTHOR_NAME: "dev",
				GIT_AUTHOR_EMAIL: "dev@example.com",
				GIT_COMMITTER_NAME: "dev",
				GIT_COMMITTER_EMAIL: "dev@example.com",
			},
		});
		expect(r.status, r.stderr).toBe(0);
		return r.stdout.trim();
	};
	git("init", "-q");
	git("add", "public/stable/version.json");
	git("commit", "-qm", "fixture");
	write(
		join(root, "rebuild/build/candidate/pack.json"),
		`{ "commit": "${git("rev-parse", "HEAD")}" }\n`,
	);
	write(
		join(root, "scripts/lib/zip-notify.sh"),
		'zip_notify() { echo "NOTICE:$1"; }\n',
	);
	write(
		join(root, "scripts/lib/workflow-lock.sh"),
		`
init_shared_workflow_lock() { :; }
acquire_shared_workflow_lock() { echo shared-acquired; }
release_shared_workflow_lock() { echo shared-released; }
acquire_yen_process_lock() { mkdir -p "$1"; printf -v "$2" true; echo process-acquired; }
`,
	);
	for (const [index, name] of finalizePhases.entries()) {
		write(
			join(root, "scripts/lib/finalize-build-phases", name),
			`
test "\u0024{sequence:-0}" = ${index}
sequence=${index + 1}
echo "phase=${name}"
VERSION=1.260
DMG_FILENAME=fixture.dmg
RELEASE_DIR="$REPO_ROOT/scripts"; STABLE_DIR="$RELEASE_DIR"
DMG_PATH="$REPO_ROOT/release.dmg"
printf fixture > "$DMG_PATH"
`,
		);
	}
	const dmgPhase = join(root, "scripts/lib/finalize-build-phases/04-dmg.sh");
	write(
		dmgPhase,
		readFileSync(dmgPhase, "utf8") +
			`
STAGING_DIR="$REPO_ROOT/staging"
DMG_TEMP="$REPO_ROOT/dmg/temp.dmg"
mkdir -p "$STAGING_DIR" "$(dirname "$DMG_TEMP")"
printf temporary > "$DMG_TEMP"
source "$REPO_ROOT/scripts/lib/finalize-cleanup.sh"
`,
	);
}

describe("release finalization phases", () => {
	test("orchestrator shares state and chains staging cleanup with lock release", () =>
		fixture((root) => {
			installFinalizer(root);
			const result = shell(
				root,
				"bash yen-terminal/customizations/finalize-build.sh",
			);
			expect(result.status, result.stderr).toBe(0);
			expect(
				result.stdout.split("\n").filter((line) => line.startsWith("phase=")),
			).toEqual(finalizePhases.map((name) => `phase=${name}`));
			expect(result.stdout).toContain("Release packaged: v1.260");
			expect(result.stdout.match(/shared-released/g)?.length).toBe(1);
			// The timing line is printed before the lock goes: the cleanup helper
			// replaces the EXIT trap part of the way through.
			expect(timedPhases(result.stdout, "finalize-build")).toEqual(
				finalizePhases,
			);
			expect(result.stdout.indexOf("TIMING|finalize-build|")).toBeLessThan(
				result.stdout.indexOf("shared-released"),
			);
			expect(existsSync(join(root, "staging"))).toBe(false);
			expect(existsSync(join(root, "dmg"))).toBe(false);
			expect(existsSync(join(root, "release.dmg"))).toBe(true);
		}));
	test.each(["03-sign.sh", "05-metadata.sh"])(
		"missing phase fails before or after staging: %s",
		(phase) =>
			fixture((root) => {
				installFinalizer(root);
				rmSync(join(root, "scripts/lib/finalize-build-phases", phase));
				const result = shell(
					root,
					"bash yen-terminal/customizations/finalize-build.sh",
				);
				expect(result.status, result.stdout).not.toBe(0);
				expect(result.stderr).toContain(
					"Finalize source missing or unreadable:",
				);
				expect(result.stderr).toContain(phase);
				expect(result.stdout.match(/shared-released/g)?.length).toBe(1);
				expect(existsSync(join(root, "staging"))).toBe(false);
				expect(existsSync(join(root, "dmg"))).toBe(false);
			}),
	);
	test.each([
		["exit 7", 7],
		["kill -TERM $$", 143],
	] as const)(
		"staging cleanup preserves failure status: %s",
		(command, status) =>
			fixture((root) => {
				installFinalizer(root);
				write(
					join(root, "scripts/lib/finalize-build-phases/05-metadata.sh"),
					`${command}\n`,
				);
				const result = shell(
					root,
					"bash yen-terminal/customizations/finalize-build.sh",
				);
				expect(result.status, result.stderr).toBe(status);
				expect(result.stdout.match(/shared-released/g)?.length).toBe(1);
				expect(existsSync(join(root, "staging"))).toBe(false);
				expect(existsSync(join(root, "dmg"))).toBe(false);
				expect(result.stdout).not.toContain("phase=06-appcast.sh");
			}),
	);
	test("an interrupted image layout leaves no image mounted", () =>
		fixture((root) => {
			const volume = join(root, "volume/YEN");
			mkdirSync(volume, { recursive: true });
			write(join(root, "app/YEN.app/Contents/Info.plist"), "app");
			copy(root, "scripts/lib/finalize-cleanup.sh");
			const phase = readFileSync(join(finalizeRoot, "04-dmg.sh"), "utf8");
			expect(phase).toContain("(/Volumes/'");
			write(
				join(root, "04-dmg.sh"),
				phase.replace("(/Volumes/'", `(${root}/volume/'`),
			);
			const run = (layout: string) => {
				write(join(root, "calls"), "");
				return shell(
					root,
					`
set -eo pipefail
REPO_ROOT="$PWD"; SCRIPT_DIR="$PWD"; RELEASE_DIR="$PWD"; BUILD_PATH=app/YEN.app; VERSION=1.260; VERSION_FILENAME=1260
source "$1/version-utils.sh"
require_finalize_source() { :; }
release_finalize_lock() { echo LOCK_RELEASED; }
finalize_exit_code() { return "$1"; }
detach_stale_yen_mounts() { :; }
hdiutil() {
 echo "$*" >> "$REPO_ROOT/calls"
 [ "$1" != attach ] || printf '/dev/disk9s1\\tApple_HFS\\t%s\\n' "$REPO_ROOT/volume/YEN"
}
open() { :; }; sleep() { :; }; SetFile() { :; }
osascript() { [ "$#" -eq 0 ] || { echo YEN; return 0; }; ${layout}; }
trap 'exit 143' TERM
source ./04-dmg.sh
`,
					[join(repoRoot, "scripts/lib")],
				);
			};
			const detaches = () =>
				readFileSync(join(root, "calls"), "utf8")
					.split("\n")
					.filter((line) => line.startsWith("detach "));
			const interrupted = run("kill -TERM $$");
			expect(interrupted.status, interrupted.stderr).toBe(143);
			expect(detaches()).toEqual([`detach ${volume} -force`]);
			expect(interrupted.stdout).toContain("LOCK_RELEASED");

			// Another image can be at this path after the detach, so it runs once.
			const finished = run("return 0");
			expect(finished.stdout).toContain("LOCK_RELEASED");
			expect(detaches()).toEqual([`detach ${volume} -force`]);
		}));
	test("signing retries timestamp failures and retains pressure state", () =>
		fixture((root) => {
			write(join(root, "calls"), "0");
			const result = shell(
				root,
				`
source "$1"
CALLS="$2/calls"
codesign() {
 count=$(cat "$CALLS"); count=$((count+1)); printf '%s' "$count" > "$CALLS"
 if [ "$count" = 1 ]; then echo 'timestamp unavailable' >&2; return 1; fi
 return 0
}
# Replace real waiting with a fixture-only trace.
sleep() { printf '%s\\n' "$1" >> "$CALLS.sleep"; }
sign_with_retry fixture.app
echo "PRESSURE=$SIGN_TIMESTAMP_PRESSURE_SEEN"
`,
				[join(finalizeRoot, "02-services.sh"), root],
			);
			expect(result.status, result.stderr).toBe(0);
			expect(readFileSync(join(root, "calls"), "utf8")).toBe("2");
			expect(readFileSync(join(root, "calls.sleep"), "utf8")).toBe("10\n1\n");
			expect(result.stdout).toContain("PRESSURE=1");
		}));
	test("signing fails immediately for non-timestamp errors", () =>
		fixture((root) => {
			const result = shell(
				root,
				`
source "$1"
codesign() { echo 'certificate missing' >&2; return 1; }
sleep() { echo UNEXPECTED_RETRY; }
sign_with_retry fixture.app
`,
				[join(finalizeRoot, "02-services.sh")],
			);
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain("certificate missing");
			expect(result.stdout).not.toContain("UNEXPECTED_RETRY");
		}));
	// tests/552 runs both functions against a release that exists.
	const upload = (gh: string, file: string) =>
		`
source "$2"
source "$1"
CALLS="$PWD/calls"; RELEASE_DIR=files; EXPECTED_COMMIT=built
JUDGED_FILES=$(release_file_digests files)
gh() {
 case "$1 $2" in
  "release view") echo 'release not found' >&2; return 1 ;;
  "release upload") ${gh} ;;
 esac
}
sleep() { :; }
upload_github_release_asset_retry "delta (fixture)" files/${file} v1.000 && echo UPLOADED
`;
	const libraries = [
		join(finalizeRoot, "02-services.sh"),
		join(repoRoot, "scripts/lib/release-files.sh"),
	];
	const SUBMISSION = "2efe2717-52ef-43a5-96dc-0797e4ca1041";
	const notarize = (
		root: string,
		submit: { status: number; output: string },
		log: { status: number; output: string },
	) => {
		const source = readFileSync(join(finalizeRoot, "04-dmg.sh"), "utf8");
		const start = source.indexOf("NOTARIZE_STARTED=");
		const end = source.indexOf("# Staple ticket to DMG");
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		write(join(root, "submit.out"), submit.output);
		write(join(root, "log.out"), log.output);
		write(join(root, "calls"), "");
		const result = shell(
			root,
			`
set -euo pipefail
ROOT="$1"
DMG_PATH=fixture.dmg NOTARIZATION_PROFILE=profile NOTARIZATION_KEYCHAIN=keychain
xcrun() {
 echo "$*" >> "$ROOT/calls"
 case "$2" in
  submit) cat "$ROOT/submit.out"; return ${submit.status} ;;
  log) cat "$ROOT/log.out"; return ${log.status} ;;
 esac
 return 64
}
${source.slice(start, end)}
echo REACHED_STAPLE
`,
			[root],
		);
		return {
			...result,
			calls: readFileSync(join(root, "calls"), "utf8").trim().split("\n"),
		};
	};
	const verdict = (status: string) =>
		`Submission ID received\n  id: ${SUBMISSION}\nProcessing complete\n  id: ${SUBMISSION}\n  status: ${status}\n`;
	const APPLE_LOG =
		'{ "issues": [{ "message": "The binary is not signed." }] }';
	const logCall = `notarytool log ${SUBMISSION} --keychain-profile profile --keychain keychain`;

	test.each([
		["Invalid with exit 0", 0, "Invalid"],
		["Rejected with exit 0", 0, "Rejected"],
		["a failed submit command", 69, "In Progress"],
	] as const)(
		"a refused notarization prints Apple's log before it exits: %s",
		(_, status, word) =>
			fixture((root) => {
				const r = notarize(
					root,
					{ status, output: verdict(word) },
					{ status: 0, output: APPLE_LOG },
				);
				expect(r.status).toBe(1);
				expect(r.stdout).toContain(`status: ${word}`);
				expect(r.stdout).toContain(APPLE_LOG);
				expect(r.stdout).not.toContain("REACHED_STAPLE");
				expect(r.calls.slice(1)).toEqual([logCall]);
			}),
	);
	test("a notarization log that cannot be read still fails and names the command", () =>
		fixture((root) => {
			const r = notarize(
				root,
				{ status: 0, output: verdict("Invalid") },
				{ status: 69, output: "log is not available yet" },
			);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("log is not available yet");
			expect(r.stdout).toContain(`xcrun notarytool log ${SUBMISSION}`);
			expect(r.stdout).not.toContain("REACHED_STAPLE");
		}));
	test("a submission without an id fails and asks Apple for no log", () =>
		fixture((root) => {
			const r = notarize(
				root,
				{ status: 1, output: "Error: No network route" },
				{ status: 0, output: APPLE_LOG },
			);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("No network route");
			expect(r.stdout).toContain("no submission id");
			expect(r.calls.length).toBe(1);
		}));
	test("an accepted notarization goes on and asks for no log", () =>
		fixture((root) => {
			const r = notarize(
				root,
				{ status: 0, output: verdict("Accepted") },
				{ status: 0, output: APPLE_LOG },
			);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stdout).toContain("REACHED_STAPLE");
			expect(r.calls.length).toBe(1);
		}));
	test("release asset upload retries a transient network error", () =>
		fixture((root) => {
			write(join(root, "calls"), "0");
			write(join(root, "files/a.delta"), "delta");
			const result = shell(
				root,
				upload(
					`count=$(($(cat "$CALLS")+1)); echo $count > "$CALLS"
  [ "$count" = 1 ] && { echo 'net/http: TLS handshake timeout'; return 1; }; return 0`,
					"a.delta",
				),
				libraries,
			);
			expect(result.status, result.stderr).toBe(0);
			expect(readFileSync(join(root, "calls"), "utf8")).toBe("2\n");
			expect(result.stdout).toContain("network error (attempt 1/5)");
			expect(result.stdout).toContain("UPLOADED");
		}));
	test("release asset upload fails at once on a non-transient error", () =>
		fixture((root) => {
			write(join(root, "files/a.dmg"), "dmg");
			const result = shell(
				root,
				upload("echo 'HTTP 403: Resource not accessible'; return 1", "a.dmg"),
				libraries,
			);
			expect(result.status).not.toBe(0);
			expect(result.stdout).toContain("Failed to upload delta");
			expect(result.stdout).not.toContain("retrying");
		}));
	test("release asset upload fails closed on a missing file", () =>
		fixture((root) => {
			write(join(root, "files/a.dmg"), "dmg");
			const result = shell(
				root,
				upload("echo UNEXPECTED_UPLOAD; return 0", "missing.dmg"),
				libraries,
			);
			expect(result.status).not.toBe(0);
			expect(result.stdout).toContain("not found");
			expect(result.stdout).not.toContain("UNEXPECTED_UPLOAD");
		}));
	test.each(["release view", "api"])(
		"release creation fails closed when GitHub does not answer: %s",
		(call) =>
			fixture((root) => {
				const result = shell(
					root,
					`
source "$2"
source "$1"
RELEASE_DIR=.; EXPECTED_COMMIT=built
gh() {
 case "$1 $2" in
  "${call}"*) echo 'HTTP 401: Bad credentials' >&2; return 1 ;;
  "release view") echo 'release not found' >&2; return 1 ;;
  "release create") echo UNEXPECTED_CREATE ;;
 esac
}
ensure_github_release v1.000 "YEN 1.000" notes
`,
					libraries,
				);
				expect(result.status).not.toBe(0);
				expect(result.stdout).toContain("HTTP 401");
				expect(result.stdout).not.toContain("UNEXPECTED_CREATE");
			}),
	);
	// Each answer is one probe's; "-" is a server that does not answer.
	test.each([
		["200", "VERIFIED after 1"],
		["404 200", "VERIFIED after 2"],
		["503 503 503", "HTTP 503 after 3 attempts"],
		["- - -", "after 3 attempts"],
	])("public upload verification of the answers %s: %s", (answers, outcome) =>
		fixture((root) => {
			const result = shell(
				root,
				`
source "$1"
YEN_RELEASE_URL_VERIFY_ATTEMPTS=3
YEN_RELEASE_URL_VERIFY_DELAY_SECONDS=0
# curl runs inside $(...), so the call count lives in a file, not a variable.
curl() { echo probe >> probes; echo "$ANSWERS" | cut -d' ' -f"$(wc -l < probes | tr -d ' ')" | tr -d '\\n-'; }
ANSWERS="$2"
verify_public_url fixture https://example.invalid/fixture HEAD
echo "VERIFIED after $(wc -l < probes | tr -d ' ')"
`,
				[join(finalizeRoot, "02-services.sh"), answers],
			);
			expect(result.stdout).toContain(outcome);
			expect(result.status, result.stderr).toBe(
				outcome.startsWith("VERIFIED") ? 0 : 1,
			);
			expect(readFileSync(join(root, "probes"), "utf8")).toBe(
				"probe\n".repeat(answers.split(" ").length),
			);
		}),
	);
	test("public upload verification waits about three minutes by default", () =>
		fixture((root) => {
			// v1.272 and v1.273 both saw the asset host answer 404 for over a
			// minute after a correct upload; the default window must outlast that.
			const result = shell(
				root,
				`
source "$1"
unset YEN_RELEASE_URL_VERIFY_ATTEMPTS YEN_RELEASE_URL_VERIFY_DELAY_SECONDS
curl() { printf 404; }
sleep() { echo "$1" >> "$PWD/slept"; }
verify_public_url fixture https://example.invalid/fixture.sha256
echo UNEXPECTED
`,
				[join(finalizeRoot, "02-services.sh")],
			);
			expect(result.status).not.toBe(0);
			expect(result.stdout).not.toContain("UNEXPECTED");
			const waited = readFileSync(join(root, "slept"), "utf8")
				.trim()
				.split("\n")
				.reduce((sum, seconds) => sum + Number(seconds), 0);
			expect(waited).toBeGreaterThanOrEqual(170);
		}));
	test.each(["0", "x"])(
		"public upload verification refuses a bad attempt count: %p",
		(attempts) =>
			fixture((root) => {
				const result = shell(
					root,
					`
source "$1"
YEN_RELEASE_URL_VERIFY_ATTEMPTS="$2"
curl() { printf 200; }
verify_public_url fixture https://example.invalid/fixture
echo UNEXPECTED
`,
					[join(finalizeRoot, "02-services.sh"), attempts],
				);
				expect(result.status).not.toBe(0);
				expect(result.stdout).not.toContain("UNEXPECTED");
			}),
	);
});

const bundlePhases = [
	"01-themes.sh",
	"02-cli-resources.sh",
	"03-binaries.sh",
	"04-yazi.sh",
	"05-shell-integration.sh",
	"06-sparkle-english.sh",
];
function installBundleOrchestrator(root: string) {
	copy(root, "yen-terminal/customizations/bundle-yen-resources.sh");
	write(
		join(root, "scripts/lib/version-utils.sh"),
		"get_version() { echo 1.260; }; get_version_int() { echo 1260; }; get_git_commit() { echo fixture; }\n",
	);
	write(
		join(root, "scripts/lib/python-utils.sh"),
		"require_python3() { :; }\n",
	);
	write(join(root, "public/stable/version.json"), "{}\n");
	mkdirSync(join(root, "YEN.app"));
	for (const [index, name] of bundlePhases.entries()) {
		write(
			join(root, "scripts/lib/bundle-resource-phases", name),
			`
test "$VERSION" = 1.260
test "$COMMIT" = fixture
test "\u0024{sequence:-0}" = ${index}
sequence=${index + 1}
echo "phase=${name}"
`,
		);
	}
}
function runBundle(root: string) {
	return shell(
		root,
		'bash yen-terminal/customizations/bundle-yen-resources.sh "$1/YEN.app"',
		[root],
	);
}
describe("resource bundling phases", () => {
	test("orchestrator preserves phase order and shared variables", () =>
		fixture((root) => {
			installBundleOrchestrator(root);
			const result = runBundle(root);
			expect(result.status, result.stdout + result.stderr).toBe(0);
			expect(Array.from(result.stdout.match(/phase=.+/g) ?? [])).toEqual(
				bundlePhases.map((name) => `phase=${name}`),
			);
			expect(result.stdout).toContain(
				"Done. YEN resources bundled successfully.",
			);
		}));
	test("missing phase fails even after a cleanup trap is installed", () =>
		fixture((root) => {
			installBundleOrchestrator(root);
			write(
				join(root, "scripts/lib/bundle-resource-phases/01-themes.sh"),
				"trap 'echo cleanup' EXIT\n",
			);
			rmSync(
				join(root, "scripts/lib/bundle-resource-phases/02-cli-resources.sh"),
			);
			const result = runBundle(root);
			expect(result.status).toBe(1);
			expect(result.stderr).toContain("resource bundling source missing:");
			expect(result.stdout).toContain("cleanup");
		}));
	test("phase failure stops before later resources", () =>
		fixture((root) => {
			installBundleOrchestrator(root);
			write(
				join(root, "scripts/lib/bundle-resource-phases/03-binaries.sh"),
				"exit 7\n",
			);
			const result = runBundle(root);
			expect(result.status).toBe(7);
			expect(Array.from(result.stdout.match(/phase=.+/g) ?? [])).toEqual(
				bundlePhases.slice(0, 2).map((name) => `phase=${name}`),
			);
		}));
	test("CLI phase ships the CLI whole, without what an earlier build left, and stamps the plist", () =>
		fixture((root) => {
			const shipped = join(root, "YEN.app/Contents/Resources");
			for (const stale of ["commands", "fonts", "lib", "Notices"])
				write(join(shipped, stale, "stale"), "stale");
			const plist = join(root, "YEN.app/Contents/Info.plist");
			const versions = {
				CFBundleShortVersionString: "2.001",
				CFBundleVersion: "2001",
				YENBuild: "2.001",
				YENCommit: "fixture",
			};
			write(
				plist,
				`<plist version="1.0"><dict>${Object.keys(versions)
					.map((key) => `<key>${key}</key><string>old</string>`)
					.join("")}</dict></plist>`,
			);
			const result = shell(
				root,
				'set -e; APP_PATH="$1/YEN.app"; YEN_CLI_DIR="$2/yen-cli"; CUSTOMIZATIONS_DIR="$2/yen-terminal/customizations"; VERSION=2.001; VERSION_INT=2001; COMMIT=fixture; source "$2/scripts/lib/bundle-resource-phases/02-cli-resources.sh"',
				[root, repoRoot],
			);
			expect(result.status, result.stdout + result.stderr).toBe(0);
			const tree = (folder: string) =>
				(readdirSync(folder, { recursive: true }) as string[])
					.filter((path) => statSync(join(folder, path)).isFile())
					.sort()
					.map((path) => [path, readFileSync(join(folder, path), "utf8")]);
			const custom = join(repoRoot, "yen-terminal/customizations");
			// The build scripts read the macOS minimum from the checkout.
			const buildOnly = "macos-version.sh";
			const lib = tree(join(repoRoot, "yen-cli/lib"));
			expect(tree(join(shipped, "lib"))).toEqual(
				lib.filter(([path]) => path !== buildOnly),
			);
			expect(tree(join(shipped, "commands"))).toEqual(
				tree(join(repoRoot, "yen-cli/commands")),
			);
			expect(tree(join(shipped, "Notices"))).toEqual(
				tree(join(custom, "notices")),
			);
			expect(
				tree(shipped)
					.filter(([, text]) => text?.includes(buildOnly))
					.map(([path]) => path),
			).toEqual([]);
			expect(readdirSync(shipped).sort()).toEqual([
				"Notices",
				"YENMenuMark.svg",
				"commands",
				"fonts",
				"lib",
			]);
			// The list of the fonts and the test font are for this repository.
			expect(readdirSync(join(shipped, "fonts")).sort()).toEqual(
				readdirSync(join(custom, "fonts"))
					.filter((name) => name.endsWith(".ttf"))
					.sort(),
			);
			expect(readFileSync(join(shipped, "YENMenuMark.svg"))).toEqual(
				readFileSync(join(custom, "icons/YENMenuMark.svg")),
			);
			const stamped = spawnSync(
				"/usr/bin/plutil",
				["-convert", "json", "-o", "-", plist],
				{ encoding: "utf8" },
			);
			expect(JSON.parse(stamped.stdout)).toEqual(versions);
		}));
});

test("the shell resource phase writes the version and the addenda", () =>
	fixture((root) => {
		const custom = "yen-terminal/customizations/";
		for (const file of [
			"shell-integration/zsh/yen-integration.zsh",
			"shell-integration/bash/yen-integration.bash",
		])
			copy(root, custom + file);
		copy(root, "scripts/lib/shell-integration-files.sh");
		copy(root, "yen-cli/lib/macos-version.sh");
		copy(root, "scripts/lib/json-utils.py");
		write(join(root, "version.json"), '{"minOS":"13.0"}\n');
		const result = shell(
			root,
			'set -e; PROJECT_ROOT="$1"; YEN_TERMINAL_DIR="$1/yen-terminal"; YEN_CLI_DIR="$1/yen-cli"; APP_PATH="$1/YEN.app"; CUSTOMIZATIONS_DIR="$1/yen-terminal/customizations"; VERSION_JSON="$1/version.json"; source "$2"; echo shell-phase-complete',
			[
				root,
				join(
					repoRoot,
					"scripts/lib/bundle-resource-phases/05-shell-integration.sh",
				),
			],
		);
		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(result.stdout).toContain("shell-phase-complete");
		expect(
			JSON.parse(
				readFileSync(
					join(root, "YEN.app/Contents/Resources/yen/version.json"),
					"utf8",
				),
			).minOS,
		).toBe("27.0");
		expect(
			JSON.parse(readFileSync(join(root, "version.json"), "utf8")).minOS,
		).toBe("13.0");
		expect(
			existsSync(
				join(
					root,
					"YEN.app/Contents/Resources/yen/shell-integration/bash/yen.bash",
				),
			),
		).toBe(true);
	}));
