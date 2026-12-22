// Every release check runs under `pipefail`. There, `printf "$out" | grep -q`
// has the status of the writer, and grep ends at its first match: a writer
// that still holds text then fails. A present entitlement read as absent, and
// a forbidden word read as absent too. The rehearsal of a release met it once
// in 12 runs; these inputs are longer than a pipe holds, so it is certain.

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
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(180_000);

const repoRoot = join(import.meta.dir, "..");
const PHASES = "scripts/lib/finalize-build-phases";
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

/** The lines of a finalize phase from one line up to another. */
function slice(phase: string, from: string, to: string): string {
	const text = readFileSync(join(repoRoot, PHASES, phase), "utf8");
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

describe("a finalize phase reads a long answer to its end", () => {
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
	"03-sign.sh",
	"# Verify entitlements actually embedded",
	"# Verify Sparkle helper entitlements",
)}`,
		]);
	};

	test("an app with the 4 entitlements passes", () => {
		const r = entitlements(ENTITLEMENTS);
		expect(r.out).toContain("REACHED");
		expect(r.status).toBe(0);
	});

	test.each(ENTITLEMENTS)("an app without %s fails", (missing) => {
		const r = entitlements(ENTITLEMENTS.filter((key) => key !== missing));
		expect(r.out).toContain("are not those of YEN.entitlements");
		expect(r.status).toBe(1);
	});

	test.each(["cs.disable-library-validation", "get-task-allow"])(
		"an app that also has %s fails",
		(extra) => {
			const r = entitlements([...ENTITLEMENTS, `com.apple.security.${extra}`]);
			expect(r.out).toContain("are not those of YEN.entitlements");
			expect(r.status).toBe(1);
		},
	);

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
				"03-sign.sh",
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
			slice("04-dmg.sh", "NOTARIZE_STARTED=", "# Staple ticket"),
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
		const services = join(repoRoot, PHASES, "02-services.sh");
		const r = run([
			"/bin/bash",
			"-c",
			`set -eo pipefail; sleep() { :; }; SIGNING_IDENTITY=-; source '${services}'; sign_with_retry x; echo REACHED`,
		]);
		expect(r.out).toContain("REACHED");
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
