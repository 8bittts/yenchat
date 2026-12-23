// Every release script runs under `pipefail`, where a pipe has the status of a
// writer that SIGPIPE ended, and `grep -q`, `head` and `awk ... exit` stop
// reading at their first answer. A writer that still holds lines then turns a
// match into a miss: a present entitlement or a forbidden word reads as absent,
// and a plain assignment ends the script without a word. The rehearsal of a
// release met it once in 12 runs. The first test looks for such pipes; the
// others give a check more text than a pipe holds, so the fault is certain.

import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(180_000);

const repoRoot = join(import.meta.dir, "..");
const APP = "work/dd/Build/Products/ReleaseLocal/YEN.app";
/** Shell text that prints more than a pipe holds. */
const FILLER =
	"for i in $(seq 1 20000); do echo 'padding padding padding'; done";

let root = "";
const at = (path: string) => join(root, path);
function put(path: string, text: string, mode = 0o644) {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text);
	chmodSync(at(path), mode);
}

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "yen-whole-output-"));
	for (const path of [
		"scripts",
		"public/stable/version.json",
		"yen-app/inherited/macos/YEN-Info.plist",
		"yen-cli/lib/common.sh",
		"yen-terminal/customizations/icons/Yen.icns",
	]) {
		mkdirSync(dirname(at(path)), { recursive: true });
		cpSync(join(repoRoot, path), at(path), { recursive: true });
	}
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(command: string[]) {
	const r = spawnSync(command[0] as string, command.slice(1), {
		cwd: root,
		encoding: "utf8",
		timeout: 170_000,
		env: {
			...process.env,
			PATH: `${at("bin")}:${process.env.PATH}`,
			YEN_HOST_WORK: at("work"),
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const shellFiles = (folder: string) =>
	readdirSync(join(repoRoot, folder), { recursive: true, encoding: "utf8" })
		.filter((file) => file.endsWith(".sh"))
		.map((file) => join(folder, file));

/** The build, the signing path and the gates of a release, and the vendor check before it. */
const SCRIPTS = [
	".agents/skills/update-yen/scripts/verify-agent-work.sh",
	"yen-terminal/prepare-engine.sh",
	"yen-terminal/customizations/build-release.sh",
	"yen-terminal/customizations/finalize-build.sh",
	"yen-terminal/customizations/generate-appcast.sh",
	...["build-release", "bundle-resource", "finalize-build"].flatMap((name) =>
		shellFiles(`scripts/lib/${name}-phases`),
	),
	"scripts/01-verify-release-target.sh",
	"scripts/03-verify-components.sh",
	"scripts/05-detect-failures.sh",
	"scripts/12-verify-vendor-audit.sh",
	"scripts/13-scan-artifact-fingerprints.sh",
	"scripts/40-vendor-parity-snapshot.sh",
	...[
		"build-paths",
		"bundle-entries",
		"component-xcode-regression",
		"signature-utils",
		"verify-macos-floor",
		"verify-signed-file",
		"xcode-policy",
	].map((name) => `scripts/lib/${name}.sh`),
	"scripts/manual/12-check-recent-crashes.sh",
	"scripts/manual/14-verify-dmg-layout.sh",
	"scripts/manual/16-verify-applescript-if-needed.sh",
];

/** Writers that cannot meet the fault: one line, or a few lines of a small
 * file that sed or grep hands over in one write. */
const ONE_WRITE = [
	'echo "$1"',
	'echo "$FEED_URL"',
	'echo "$MAIN_VERSION"',
	'echo "$SNAPSHOT_DATE"',
	'echo "$VERSION_SEMVER"',
	'echo "$VERSION_SIG_BODY"',
	'echo "$base"',
	'echo "$domain"',
	'echo "$sync_value"',
	"printf '%s\\n' \"$finding\"",
	"printf '%s\\n' \"$pin\"",
	'ls -ldO "$MOUNT_DIR/.background"',
	'"$version_json"',
	'"$DOC_PATH"',
	'"$YAZI_BASELINE"',
	'printf "%s" "$raw" | sed',
	// The size check after it judges what was read, not the status.
	'tail -c "+$((offset + 1))"',
];

const EARLY_EXIT =
	/\|\s*(?:\/usr\/bin\/)?(?:(?:e|f)?grep\s+(?:-\S+\s+)*(?:-[a-zA-Z]*q|--quiet|-m)|head\b|awk\b[^|]*\bexit\b)/;

function earlyExitPipes(text: string): string[] {
	return (
		text
			// `find -exec sh -c '...'` starts a shell without pipefail.
			.replace(/-exec sh -c '[^']*'/g, "")
			.replace(/^\s*#.*$/gm, "")
			.replace(/\\\n\s*/g, "")
			.split("\n")
			.filter((line) => EARLY_EXIT.test(line))
			// `|| true` keeps what the reader printed and drops the status.
			.filter((line) => !/\|\s*head\b[^|]*\|\| true/.test(line))
			.filter((line) => !ONE_WRITE.some((writer) => line.includes(writer)))
			.map((line) => line.trim())
	);
}

test("no script of a release has a pipe that its reader can break", () => {
	expect(SCRIPTS.length).toBeGreaterThan(30);
	const found = SCRIPTS.flatMap((path) =>
		earlyExitPipes(readFileSync(join(repoRoot, path), "utf8")).map(
			(line) => `${path}: ${line}`,
		),
	);
	expect(found).toEqual([]);
});

/** The lines of a phase script from one line up to another. */
function slice(phase: string, from: string, to: string): string {
	const text = readFileSync(join(repoRoot, "scripts/lib", phase), "utf8");
	const start = text.indexOf(from);
	const end = text.indexOf(to, start);
	expect(start, from).toBeGreaterThanOrEqual(0);
	expect(end, to).toBeGreaterThan(start);
	return `set -eo pipefail\n${text.slice(start, end)}\necho REACHED\n`;
}

const ENTITLEMENTS = [
	"com.apple.security.automation.apple-events",
	"com.apple.security.device.audio-input",
	"com.apple.security.personal-information.photos-library",
	"com.apple.security.personal-information.speech-recognition",
];

describe("a release phase reads a long answer to its end", () => {
	const entitlements = (keys: string[]) => {
		put(
			"bin/codesign",
			`#!/bin/bash
echo '<?xml version="1.0"?><plist version="1.0"><dict>${keys.map((key) => `<key>${key}</key><true/>`).join("")}</dict></plist><!--'
${FILLER}
echo '-->'
`,
			0o755,
		);
		return run([
			"/bin/bash",
			"-c",
			`BUILD_PATH=x REPO_ROOT='${repoRoot}' ENTITLEMENTS_PATH='${repoRoot}/yen-app/inherited/macos/YEN.entitlements'
require_finalize_source() { :; }
${slice(
	"finalize-build-phases/03-sign.sh",
	"# Verify entitlements actually embedded",
	"# Verify Sparkle helper entitlements",
)}`,
		]);
	};

	// tests/547 signs apps with other sets and judges them with Apple's tool.
	test("an app with the 4 entitlements passes, and one without the last fails", () => {
		const whole = entitlements(ENTITLEMENTS);
		expect(whole.out).toContain("REACHED");
		expect(whole.status).toBe(0);
		const short = entitlements(ENTITLEMENTS.slice(0, -1));
		expect(short.out).toContain("are not those of YEN.entitlements");
		expect(short.status).toBe(1);
	});

	const helper = (signature: string) => {
		mkdirSync(
			at(
				"Updater/Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app",
			),
			{
				recursive: true,
			},
		);
		put("bin/codesign", `#!/bin/bash\necho '${signature}'\n${FILLER}\n`, 0o755);
		return run([
			"/bin/bash",
			"-c",
			`BUILD_PATH=Updater TEAM_ID=TEAM\n${slice(
				"finalize-build-phases/03-sign.sh",
				"# Verify Sparkle helper entitlements",
				"# ====",
			)}`,
		]);
	};
	test("a Sparkle helper of the team passes and an ad hoc one fails by name", () => {
		expect(helper("TeamIdentifier=TEAM").out).toContain("REACHED");
		const adhoc = helper("Signature=adhoc");
		expect(adhoc.out).toContain("has ad-hoc signature");
		expect(adhoc.status).toBe(1);
	});

	const notarize = (status: string) => {
		put("bin/xcrun", `#!/bin/bash\necho '  ${status}'\n${FILLER}\n`, 0o755);
		return run([
			"/bin/bash",
			"-c",
			slice(
				"finalize-build-phases/04-dmg.sh",
				"NOTARIZE_STARTED=",
				"# Staple ticket",
			),
		]);
	};
	test("an accepted notarization passes and an invalid one fails", () => {
		expect(notarize("status: Accepted").out).toContain("REACHED");
		const invalid = notarize("status: Invalid");
		expect(invalid.out).toContain("did not return 'Accepted' status");
		expect(invalid.status).toBe(1);
	});

	test("a signature is tried again after a long timestamp error", () => {
		put(
			"bin/codesign",
			`#!/bin/bash\n[ -f signed-once ] && exit 0\ntouch signed-once\n{ echo 'The timestamp service is not available.'; ${FILLER}; } >&2\nexit 1\n`,
			0o755,
		);
		const services = join(
			repoRoot,
			"scripts/lib/finalize-build-phases/02-services.sh",
		);
		const r = run([
			"/bin/bash",
			"-c",
			`set -eo pipefail; sleep() { :; }; SIGNING_IDENTITY=-; source '${services}'; sign_with_retry x; echo REACHED`,
		]);
		expect(r.out).toContain("REACHED");
		expect(r.status).toBe(0);
	});

	test("a locale catalog that names Ghostty before a long rest is refused", () => {
		put("YEN.app/Contents/Resources/locale/de/com.yenchat.yen.mo", "");
		put("bin/strings", `#!/bin/bash\necho 'Ghostty'\n${FILLER}\n`, 0o755);
		const check = slice(
			"bundle-resource-phases/06-locales.sh",
			"# Fail closed if locale catalogs still contain",
			"# Fail closed if Ghostty-branded filenames",
		);
		const r = run(["/bin/bash", "-c", `APP_PATH=YEN.app\n${check}`]);
		expect(r.out).toContain("Ghostty branding residue detected");
		expect(r.status).toBe(1);
	});

	test("the mounted device is read from a long hdiutil answer", () => {
		const check = slice(
			"finalize-build-phases/04-dmg.sh",
			"MOUNT_DEVICE=$(",
			"MOUNT_DIR=$(",
		);
		const answer = `MOUNT_OUTPUT=$(echo '/dev/disk9 GUID'; ${FILLER})`;
		const r = run([
			"/bin/bash",
			"-c",
			`${answer}\n${check}\necho "device=$MOUNT_DEVICE"`,
		]);
		expect(r.out).toBe("REACHED\ndevice=/dev/disk9\n");
		expect(r.status).toBe(0);
	});
});

test("the staged release set is seen in a long list", () => {
	const script = ".agents/skills/update-yen/scripts/verify-agent-work.sh";
	put(script, readFileSync(join(repoRoot, script), "utf8"), 0o755);
	put(
		"bin/git",
		`#!/bin/bash
[ "$2" = --cached ] || exit 0
printf 'public/stable/%s\\n' version.json version.sig appcast.xml yen-2000.dmg.sha256
${FILLER}
`,
		0o755,
	);
	const r = run(["/bin/bash", at(script), "verify"]);
	rmSync(at("bin/git"));
	expect(r.out).not.toContain("[FAIL]");
	expect(r.out.match(/\[PASS\] staged/g)).toHaveLength(4);
	expect(r.status).toBe(0);
});

test("gate 05 refuses a forbidden word before a long rest, and sees a required one", () => {
	put(
		`${APP}/Contents/MacOS/yen`,
		`#!/bin/bash\ncase "$1" in\n+version) echo 'YEN 2.0.0' ;;\n+help) echo '+show-config +crash-report +boo +ssh-cache'; ${FILLER} ;;\nesac\n`,
		0o755,
	);
	put(
		`${APP}/Contents/Resources/bin/yen`,
		`#!/bin/bash\ncase "$1" in\ninit) printf 'yen()\\nbrowse()\\nbtop()\\n' ;;\nhelp) printf '  sessions x\\n  btop\\n' ;;\nesac\n${FILLER}\n`,
		0o755,
	);
	put(
		`${APP}/Contents/Info.plist`,
		'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.yenchat.yen</string></dict></plist>\n',
	);
	put(
		"bin/codesign",
		`#!/bin/bash\nprintf 'flags=0x10000(runtime)\\nTimestamp=now\\n'\n${FILLER}\n`,
		0o755,
	);
	const { out, status } = run([
		"/bin/bash",
		at("scripts/05-detect-failures.sh"),
	]);
	expect(out).toContain("RECEIPT gate=05-detect-failures");
	expect(status).toBe(1);
	for (const refused of [
		"+show-config should be hidden",
		"+crash-report should be hidden",
		"+boo should be hidden",
		"CLI init zsh still defines removed name: btop",
		"CLI help still lists removed command: btop",
	])
		expect(out).toContain(refused);
	for (const absent of [
		"+ssh-cache should remain visible",
		"CLI init zsh broken",
		"CLI init zsh missing browse shell wrapper",
		"CLI help missing sessions command",
		"Hardened runtime not enabled",
		"No timestamp on signature",
	])
		expect(out).not.toContain(absent);
});
