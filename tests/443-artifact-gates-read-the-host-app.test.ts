import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Gates 05 and 13 and the verify copy read a built app. The app that ships is the host that
// `scripts/lib/host-app.sh` builds, so an app in the engine mirror, which an
// old build may have left there, must not satisfy any of them.

const repoRoot = join(import.meta.dir, "..");
const PRODUCTS = "work/dd/Build/Products/ReleaseLocal";
const MIRROR_APP = "yen-terminal/ghostty/zig-out/YEN.app";
const PLIST = "yen-app/inherited/macos/YEN-Info.plist";

let root = "";
const at = (path: string) => join(root, path);
const put = (path: string, text: string) => {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text);
};

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "yen-artifact-gates-"));
	for (const path of [
		"scripts",
		"public/stable/version.json",
		PLIST,
		"yen-cli/lib/common.sh",
		"yen-terminal/customizations/icons/Yen.icns",
	]) {
		mkdirSync(dirname(at(path)), { recursive: true });
		cpSync(join(repoRoot, path), at(path), { recursive: true });
	}
	// The app and the entitlements an old build left in the mirror.
	put(`${MIRROR_APP}/Contents/Info.plist`, "x\n");
	put(`${MIRROR_APP}/Contents/MacOS/yen`, "#!/bin/bash\n");
	chmodSync(at(`${MIRROR_APP}/Contents/MacOS/yen`), 0o755);
	put("yen-terminal/ghostty/macos/YEN.entitlements", "x\n");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(
	script: string,
	args: string[] = [],
): { status: number | null; out: string } {
	const r = spawnSync("/bin/bash", [at(script), ...args], {
		cwd: root,
		encoding: "utf8",
		timeout: 120_000,
		env: {
			...process.env,
			YEN_HOST_WORK: at("work"),
			YEN_VERIFY_DIR: at("verify"),
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const detect = () => run("scripts/05-detect-failures.sh");
const scan = (args: string[] = []) =>
	run("scripts/13-scan-artifact-fingerprints.sh", args);

/** Run with an app of one file at the host's build folder. */
function withHostApp<T>(files: Record<string, string>, body: () => T): T {
	for (const [path, text] of Object.entries(files))
		put(`${PRODUCTS}/YEN.app/${path}`, text);
	try {
		return body();
	} finally {
		rmSync(at("work"), { recursive: true, force: true });
	}
}

describe("05-detect-failures.sh", () => {
	test("fails without the host app although the mirror holds one", () => {
		expect(existsSync(at(MIRROR_APP))).toBe(true);
		const r = detect();
		expect(r.out).toContain("Built app not found");
		expect(r.out).toContain("result=FAIL");
		expect(r.status).not.toBe(0);
	}, 130_000);

	test("reads the host app, and fails when its icon is not YEN's", () => {
		const issue = "The app's icon file is not Yen.icns";
		const icon = "Contents/Resources/YEN.icns";
		const other = withHostApp({ [icon]: "engine icon" }, detect);
		expect(other.out).not.toContain("Built app not found");
		expect(other.out).toContain(issue);
		expect(other.status).not.toBe(0);
		const own = withHostApp({ [icon]: "" }, () => {
			cpSync(
				at("yen-terminal/customizations/icons/Yen.icns"),
				at(`${PRODUCTS}/YEN.app/${icon}`),
			);
			return detect();
		});
		expect(own.out).toContain("RECEIPT gate=05-detect-failures");
		expect(own.out).not.toContain(issue);
	}, 250_000);

	test("fails on an absent and on an empty host Info.plist", () => {
		renameSync(at(PLIST), at(`${PLIST}.away`));
		const absent = detect();
		put(PLIST, "");
		const empty = detect();
		renameSync(at(`${PLIST}.away`), at(PLIST));
		expect(absent.out).toContain("Missing or empty: YEN-Info.plist");
		expect(empty.out).toContain("Missing or empty: YEN-Info.plist");
		const whole = detect();
		expect(whole.out).toContain("RAN|critical-files|");
		expect(whole.out).not.toContain("Missing or empty");
	}, 380_000);
});

describe("13-scan-artifact-fingerprints.sh", () => {
	test("fails without the host app, even with a DMG of the current version", () => {
		const { version } = JSON.parse(
			readFileSync(at("public/stable/version.json"), "utf8"),
		) as { version: string };
		const dmg = `public/stable/yen-${version.replace(/^v/, "")}.dmg`;
		put(dmg, "x\n");
		try {
			const r = scan();
			expect(r.out).toContain(
				`ERROR: No host app at ${at(PRODUCTS)}/YEN.app to scan`,
			);
			expect(r.status).toBe(1);
		} finally {
			rmSync(at(dmg));
		}
	});

	test("scans the host app by default and fails on a token in it", () => {
		const r = withHostApp({ "Contents/Resources/a.txt": "ghostty\n" }, scan);
		expect(r.out).toContain(`${PRODUCTS}/YEN.app`);
		expect(r.status).not.toBe(0);
	}, 130_000);

	test("names the host app in its usage", () => {
		const { out } = scan(["--help"]);
		expect(out).toContain("the host app that scripts/lib/host-app.sh names");
		expect(out).not.toContain("zig-out");
	});
});

describe("18-make-verify-copy.sh", () => {
	const copy = () => run("scripts/manual/18-make-verify-copy.sh");

	test("copies nothing without the host app although the mirror holds one", () => {
		const r = copy();
		expect(r.out).toContain(`ERROR: no built app at ${at(PRODUCTS)}/YEN.app`);
		expect(r.status).toBe(1);
		expect(existsSync(at("verify"))).toBe(false);
	});

	test("copies nothing without the host's release entitlements although the mirror holds some", () => {
		const r = withHostApp({ "Contents/MacOS/yen": "#!/bin/bash\n" }, () => {
			chmodSync(at(`${PRODUCTS}/YEN.app/Contents/MacOS/yen`), 0o755);
			return copy();
		});
		expect(r.out).toContain(
			`ERROR: release entitlements not found at ${at("yen-app/inherited/macos/YEN.entitlements")}`,
		);
		expect(r.status).toBe(1);
		expect(existsSync(at("verify"))).toBe(false);
	});
});
