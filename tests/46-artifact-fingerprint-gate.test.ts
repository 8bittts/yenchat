import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addOwnExecutables } from "./fixtures/own-executables";

// A scan starts several programs for each file and each finding, which takes
// seconds on a busy Mac.
setDefaultTimeout(120_000);

const SCANNER = join(
	import.meta.dir,
	"../scripts/13-scan-artifact-fingerprints.sh",
);
const scratch = mkdtempSync(join(tmpdir(), "yen-fingerprint-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function scan(args: string[], jobs = 6) {
	const r = spawnSync("/bin/bash", [SCANNER, ...args], {
		encoding: "utf8",
		env: { ...process.env, YEN_FINGERPRINT_SCAN_JOBS: String(jobs) },
	});
	return {
		out: r.stdout,
		status: r.status,
		/** Each finding as "<category> <path>", without its line number and text. */
		findings: r.stdout
			.split("\n")
			.filter((line) => line.startsWith("  ! "))
			.map((line) => {
				const [category, place = ""] = line.slice(4).split("|");
				return `${category} ${place.replace(/^app:/, "").replace(/:\d+$/, "")}`;
			}),
	};
}

/** A YEN.app with its executables and one catalog, and `files` on top. */
function makeApp(
	name: string,
	files: Record<string, string>,
	appText?: string,
): string {
	const app = join(scratch, name, "YEN.app");
	addOwnExecutables(app, appText);
	const all = {
		"Contents/Info.plist": "<plist/>",
		"Contents/Resources/locale/de/LC_MESSAGES/com.yenchat.yen.mo":
			"Project-Id-Version: YEN",
		"Contents/Resources/yen/shell-integration/bash/yen.bash": "# bash",
		...files,
	};
	for (const [path, text] of Object.entries(all)) {
		mkdirSync(dirname(join(app, path)), { recursive: true });
		writeFileSync(join(app, path), text);
	}
	return app;
}

describe("artifact fingerprint scanner", () => {
	test("an app that names only YEN passes, also without a code signature", () => {
		const app = makeApp(
			"clean",
			{},
			"https://github.com/8bittts/yenchat/commit/abcd1234 .yen-zig-global-cache/p/cache",
		);
		const r = scan(["--app", app]);
		expect(r.findings).toEqual([]);
		expect(r.out).toContain("remaining=0 scanned=6 mode=enforce");
		expect(r.status).toBe(0);
	});

	test("a residue is found in every kind of file, at any worker count", () => {
		const url = "https://github.com/ghostty-org/ghostty/commit/extra";
		const app = makeApp(
			"residue",
			{
				"Contents/Resources/bin/yen": `#!/bin/bash\necho com.mitchellh.ghostty\n`,
				"Contents/Resources/locale/en/LC_MESSAGES/com.yenchat.yen.mo":
					"About Ghostty",
				"Contents/Resources/yen/shell-integration/bash/ghostty.bash": "# bash",
				"Contents/Resources/yen/themes/GHOSTTY Dark": "# theme",
				"Contents/_CodeSignature/CodeResources": "<key>ghostty.bash</key>",
			},
			`xterm-ghostty ReleaseLocal .zig-global-cache/o`,
		);
		const helper = join(app, "Contents/Frameworks/Helper");
		mkdirSync(dirname(helper));
		const clang = spawnSync("clang", ["-o", helper, "-x", "c", "-"], {
			encoding: "utf8",
			input: `#include <stdio.h>\nint main(void) { return puts("${url}"); }\n`,
		});
		expect(clang.stderr).toBe("");

		const strict = scan(["--app", app]);
		expect(strict.status).toBe(2);
		expect([...new Set(strict.findings)].sort()).toEqual([
			"binary:com_mitchellh_ghostty Contents/Resources/bin/yen",
			"binary:ghostty Contents/Frameworks/Helper",
			"binary:ghostty Contents/Resources/bin/yen",
			"binary:ghostty_upstream_url Contents/Frameworks/Helper",
			"binary:release_local Contents/MacOS/yen",
			"binary:zig_global_cache Contents/MacOS/yen",
			"codesig:ghostty _CodeSignature/CodeResources",
			"locale:ghostty Contents/Resources/locale/en/LC_MESSAGES/com.yenchat.yen.mo",
			"path:ghostty Contents/Resources/yen/shell-integration/bash/ghostty.bash",
			"path:ghostty Contents/Resources/yen/themes/GHOSTTY Dark",
		]);

		// Report mode with no allowlist and one worker: the same findings, and the
		// one name that YEN's own allowlist lets the app hold.
		const none = join(scratch, "no-allowlist.txt");
		writeFileSync(none, "");
		const all = scan(
			["--app", app, "--gate-mode", "report", "--allowlist", none],
			1,
		);
		expect(all.status).toBe(0);
		expect(
			all.findings.filter((f) => f !== "binary:ghostty Contents/MacOS/yen"),
		).toEqual(strict.findings);
		expect(all.findings.length).toBeGreaterThan(strict.findings.length);
	});

	test("the code signature's file list is read, unless --skip-codesig says no", () => {
		const app = makeApp("signature", {
			"Contents/_CodeSignature/CodeResources": "<key>ghostty.bash</key>",
		});
		const read = scan(["--app", app]);
		expect(read.findings).toEqual([
			"codesig:ghostty _CodeSignature/CodeResources",
		]);
		expect(read.status).toBe(2);
		const skipped = scan(["--app", app, "--skip-codesig"]);
		expect(skipped.out).toContain("Code-signature scan: off");
		expect(skipped.out).toContain("remaining=0");
		expect(skipped.status).toBe(0);
	});

	test("a catalog that cannot be read fails the scan", () => {
		const path = "Contents/Resources/locale/zz/LC_MESSAGES/messages.mo";
		const app = makeApp("unreadable", { [path]: "GETTEXT" });
		chmodSync(join(app, path), 0o000);
		const r = scan(["--app", app]);
		expect(r.findings).toEqual([`locale:scan_error ${path}`]);
		expect(r.status).toBe(2);
	});

	test("an app with nothing to scan fails the scan", () => {
		const app = join(scratch, "empty/YEN.app");
		mkdirSync(join(app, "Contents/Resources"), { recursive: true });
		writeFileSync(join(app, "Contents/Resources/readme.txt"), "hi");
		const r = scan(["--app", app]);
		expect(r.out).toContain("scanned=0");
		expect(r.out).toContain("ZERO payloads");
		expect(r.status).not.toBe(0);
	});

	test("off mode says that nothing was scanned", () => {
		const r = scan(["--gate-mode", "off"]);
		expect(r.out).toContain("Result: skipped");
		expect(r.out).toContain("result=DISABLED");
		expect(r.status).toBe(0);
	});
});
