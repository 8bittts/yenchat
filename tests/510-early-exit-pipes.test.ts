// Under `pipefail` a pipe has the status of a writer that SIGPIPE ended, and
// `grep -q`, `head` and `awk ... exit` stop reading at their first answer. A
// writer that still holds lines then turns a match into a miss: a forbidden
// word reads as absent, and a plain assignment ends the script without a word.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const phases = (name: string) =>
	readdirSync(join(repoRoot, "scripts/lib", name))
		.filter((file) => file.endsWith(".sh"))
		.map((file) => `scripts/lib/${name}/${file}`);

/** The build, the signing path and the gates that run under `pipefail`. */
const SCRIPTS = [
	".agents/skills/update-yen/scripts/verify-agent-work.sh",
	"yen-terminal/customizations/build-release.sh",
	"yen-terminal/customizations/finalize-build.sh",
	...phases("build-release-phases"),
	...phases("bundle-resource-phases"),
	...phases("finalize-build-phases"),
	"scripts/01-verify-release-target.sh",
	"scripts/03-verify-components.sh",
	"scripts/05-detect-failures.sh",
	"scripts/12-verify-vendor-audit.sh",
	"scripts/13-scan-artifact-fingerprints.sh",
	"scripts/lib/component-xcode-regression.sh",
	"scripts/lib/signature-utils.sh",
	"scripts/lib/xcode-policy.sh",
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
	'echo "$signature_body"',
	'echo "$sync_value"',
	"printf '%s\\n' \"$finding\"",
	"printf '%s\\n' \"$pin\"",
	'ls -ldO "$MOUNT_DIR/.background"',
	'"$version_json"',
	'"$DOC_PATH"',
	'"$YAZI_BASELINE"',
	'printf "%s" "$raw" | sed',
	'"$VERSION_JSON" | sed',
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

test.each(SCRIPTS)("%s has no pipe that a reader can break", (path) => {
	expect(earlyExitPipes(read(path))).toEqual([]);
});

/** Shell text that prints more than a pipe holds. */
const FILLER =
	"for i in $(seq 1 20000); do echo 'padding padding padding'; done";

describe("a check reads a long input to its end", () => {
	let root = "";
	beforeAll(() => {
		root = mkdtempSync(join(tmpdir(), "yen-early-exit-"));
	});
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	const slice = (path: string, from: string, to: string) => {
		const text = read(path);
		const start = text.indexOf(from);
		const end = text.indexOf(to, start);
		expect(start, from).toBeGreaterThanOrEqual(0);
		expect(end, to).toBeGreaterThan(start);
		return text.slice(start, end);
	};
	const command = (name: string, body: string) => {
		mkdirSync(join(root, "bin"), { recursive: true });
		const path = join(root, "bin", name);
		writeFileSync(path, `#!/bin/bash\n${body}\n`);
		chmodSync(path, 0o755);
	};
	const bash = (body: string) => {
		const r = spawnSync("/bin/bash", ["-c", `set -eo pipefail\n${body}`], {
			cwd: root,
			encoding: "utf8",
			timeout: 60_000,
			env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` },
		});
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	};

	test("a locale catalog that names Ghostty before a long rest is refused", () => {
		const locale = join(root, "YEN.app/Contents/Resources/locale/de");
		mkdirSync(locale, { recursive: true });
		writeFileSync(join(locale, "com.yenchat.yen.mo"), "");
		command("strings", `echo 'Ghostty'; ${FILLER}`);
		const r = bash(
			`APP_PATH=YEN.app\n${slice(
				"scripts/lib/bundle-resource-phases/06-locales.sh",
				"# Fail closed if locale catalogs still contain",
				"# Fail closed if Ghostty-branded filenames",
			)}`,
		);
		expect(r.out).toContain("Ghostty branding residue detected");
		expect(r.status).toBe(1);
	}, 60_000);

	test("the mounted device is read from a long hdiutil answer", () => {
		const r = bash(
			`MOUNT_OUTPUT=$(echo '/dev/disk9 GUID'; ${FILLER})\n${slice(
				"scripts/lib/finalize-build-phases/04-dmg.sh",
				"MOUNT_DEVICE=$(",
				"MOUNT_DIR=$(",
			)}\necho "device=$MOUNT_DEVICE"`,
		);
		expect(r.out).toBe("device=/dev/disk9\n");
		expect(r.status).toBe(0);
	}, 60_000);
});
