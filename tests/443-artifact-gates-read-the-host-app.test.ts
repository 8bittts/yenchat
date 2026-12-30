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
	appendFileSync,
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
import { HOST_AUDIT_INPUTS, makeAuditRoot } from "./fixtures/audit-root";

setDefaultTimeout(60_000);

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
	for (const folder of ["home", "tmp"]) mkdirSync(at(folder));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(
	script: string,
	args: string[] = [],
): { status: number | null; out: string } {
	const r = spawnSync("/bin/bash", [at(script), ...args], {
		cwd: root,
		encoding: "utf8",
		env: {
			NODE_ENV: "test",
			PATH: process.env.PATH,
			HOME: at("home"),
			TMPDIR: at("tmp"),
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
	test("fails without the host app although the mirror holds one, and on an absent and an empty host Info.plist", () => {
		renameSync(at(PLIST), at(`${PLIST}.away`));
		const absent = detect();
		put(PLIST, "");
		const empty = detect();
		renameSync(at(`${PLIST}.away`), at(PLIST));
		for (const r of [absent, empty]) {
			expect(r.out).toContain("Built app not found");
			expect(r.out).toContain("Missing or empty: YEN-Info.plist");
			expect(r.out).toContain("result=FAIL");
			expect(r.status).toBe(1);
		}
	});

	// The library tests of each check (408, 409, 434, 440 and 448) judge its answers.
	test("runs each bundle check on the host app and fails on its answer", () => {
		const loose = `${PRODUCTS}/YEN.app/Contents/Resources/loose`;
		put(
			"public/stable/appcast.xml",
			"<description><p>Notes</p></description>\n",
		);
		const r = withHostApp(
			{
				"Contents/Resources/YEN.icns": "engine icon",
				"Contents/Resources/loose": "x\n",
				"Contents/Resources/locale/de/LC_MESSAGES/com.yenchat.yen.mo": "x\n",
				"Contents/Resources/man/man1/yen.1": "x\n",
				"Contents/Resources/themes/YEN": "x\n",
				"Contents/Resources/yen/themes-full/YEN": "x\n",
				"Contents/Resources/yen/shell-integration/nushell/vendor/autoload/yen.nu":
					"# export\n",
				"Contents/Info.plist":
					'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>x</string></dict></plist>\n',
			},
			() => {
				chmodSync(at(loose), 0o666);
				return detect();
			},
		);
		rmSync(at("public/stable/appcast.xml"));
		expect(r.out).not.toContain("Built app not found");
		expect(r.out).not.toContain("Missing or empty");
		const issues = r.out.split("\n").map((line) => line.trim());
		expect(
			[
				"X The app's icon file is not Yen.icns",
				"X Sparkle update defaults: SUEnableAutomaticChecks must be true",
				"X Appcast notes: ",
				"X Bundled script tool check failed",
				"X Bundled script: bundled folder missing: bin",
				"X Bundle Mach-O architecture check failed",
				"X Required bundle resource check failed",
				"X Bundle entry check failed",
				"X unlisted entry: Contents/Resources/loose",
				"X unlisted entry: Contents/Resources/locale",
				"X unlisted entry: Contents/Resources/man",
				"X unlisted entry: Contents/Resources/themes",
				"X Themes at wrong path Resources/themes/",
				"X Second theme folder bundled at Resources/yen/themes-full/",
				"X nushell integration missing yen module export",
				"X Bundle mode check failed",
				"X mode or access list: Contents/Resources/loose",
				`X shell integration folder missing: ${at("yen-app/share/yen/shell-integration")}`,
			].filter((issue) => !issues.some((line) => line.startsWith(issue))),
		).toEqual([]);
		expect(r.status).toBe(1);
	});

	// tests/801 judges the check itself.
	test("fails on an app that macOS would show in more than English", () => {
		const issue = "X The app is not English alone";
		const plist = (keys: string) =>
			`<?xml version="1.0"?><plist version="1.0"><dict>${keys}</dict></plist>\n`;
		const region = (code: string) =>
			`<key>CFBundleDevelopmentRegion</key><string>${code}</string>`;
		const english = Object.fromEntries(
			[
				"",
				...[
					"Resources",
					"Updater.app/Contents",
					"XPCServices/Downloader.xpc/Contents",
					"XPCServices/Installer.xpc/Contents",
				].map((path) => `Frameworks/Sparkle.framework/Versions/B/${path}/`),
			].map((path) => [`Contents/${path}Info.plist`, plist(region("en"))]),
		);
		const verdict = (files: Record<string, string>) => {
			const { out } = withHostApp({ ...english, ...files }, detect);
			expect(out).toContain("Bundle ID incorrect");
			return out;
		};
		const passed = verdict({});
		expect(passed).not.toContain(issue);
		expect(passed).toMatch(/^RAN\|build-artifacts\|.* english_bundles=5 /m);
		const german = "Contents/Resources/de.lproj";
		for (const [files, reason] of [
			[{ "Contents/Info.plist": plist("") }, "Contents/Info.plist"],
			[{ "Contents/Info.plist": plist(region("de")) }, "Contents/Info.plist"],
			[{ [`${german}/Localizable.strings`]: "x\n" }, german],
		] as const) {
			const out = verdict(files);
			expect(out).toContain(issue);
			expect(out).toContain(`English alone: ${reason}`);
		}
	});

	test("wants the release's version from the app, in the form of either terminal library", () => {
		const { version } = JSON.parse(
			readFileSync(at("public/stable/version.json"), "utf8"),
		) as { version: string };
		const [major, track] = version.split(".").map(Number) as [number, number];
		const refused = (line: string) =>
			withHostApp(
				{
					"Contents/Info.plist": "x\n",
					"Contents/MacOS/yen": `#!/bin/bash\necho '${line}'\n`,
				},
				() => {
					chmodSync(at(`${PRODUCTS}/YEN.app/Contents/MacOS/yen`), 0o755);
					const { out } = detect();
					expect(out).toContain("Bundle ID incorrect");
					return out.includes("Main binary version mismatch");
				},
			);
		expect(refused(`YEN ${version}`)).toBe(false);
		expect(refused(`YEN ${major}.0.${track}`)).toBe(false);
		expect(refused(`YEN ${major}.0.${track + 1}`)).toBe(true);
		expect(refused(`YEN ${version}1`)).toBe(true);
	});

	test("accepts YEN's icon, and fails on a bundle check that passes without a count", () => {
		const silent = [
			[
				"bundled-script-tools",
				"verify_bundled_script_tools",
				"Bundled script tool check passed but printed no count",
				"script_tools",
			],
			[
				"bundle-arch-policy",
				"verify_bundle_arm64_only",
				"Bundle Mach-O architecture check passed but printed no counts",
				"macho",
			],
			[
				"bundle-required-resources",
				"verify_bundle_required_resources",
				"Required bundle resource check passed but printed no count",
				"required_resources",
			],
			[
				"bundle-entries",
				"verify_bundle_entries",
				"Bundle entry check passed but printed no count",
				"bundle_entries",
			],
			[
				"bundle-entries",
				"verify_bundle_modes",
				"Bundle mode check passed but printed no count",
				"bundle_modes",
			],
			[
				"bundle-english",
				"verify_bundle_english",
				"English check passed but printed no count",
				"english_bundles",
			],
			[
				"shell-integration-files",
				"shell_integration_issues",
				"Shell integration check passed but printed no count",
				"shell_files",
			],
		] as const;
		for (const [library, check] of silent)
			appendFileSync(at(`scripts/lib/${library}.sh`), `\n${check}() { :; }\n`);
		const r = withHostApp({ "Contents/Resources/YEN.icns": "" }, () => {
			cpSync(
				at("yen-terminal/customizations/icons/Yen.icns"),
				at(`${PRODUCTS}/YEN.app/Contents/Resources/YEN.icns`),
			);
			return detect();
		});
		for (const [library] of silent)
			cpSync(
				join(repoRoot, `scripts/lib/${library}.sh`),
				at(`scripts/lib/${library}.sh`),
			);
		expect(r.out).not.toContain("The app's icon file is not Yen.icns");
		const receipt = r.out
			.split("\n")
			.find((line) => line.startsWith("RAN|build-artifacts|"));
		for (const [, , message, count] of silent) {
			expect(r.out).toContain(`X ${message}`);
			expect(receipt).toContain(` ${count}=unchecked`);
		}
	});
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

describe("verify-audit-layers.sh", () => {
	const audit = makeAuditRoot(repoRoot, { binaryVendors: ["yazi"] });
	afterAll(() => rmSync(audit.root, { recursive: true, force: true }));
	const verify = (vendor: string, layers: number[]) => {
		const log = join(audit.root, `${vendor}.log`);
		const range = `from=${audit.tracked12} to=${audit.pin12}`;
		writeFileSync(
			log,
			[
				...layers.map(
					(n) =>
						`LAYER ${n}: recorded finding; baseline: added=0 inherited=0 adopted=0 pending=0 opted-out=0 not-applicable=0 asked=0 vt=1.0.2`,
				),
				`RAN|upstream-inherited-bump|${range} changed=0 renamed=0 removed=0 added=0 disposed=0 findings=0`,
				`RAN|upstream-surface-bump|${range} added=0 removed=0 changed=0 disposed=0 findings=0`,
			].join("\n"),
		);
		const r = spawnSync("/bin/bash", [audit.script, vendor, log], {
			encoding: "utf8",
		});
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	};
	const ghostty = () => verify("ghostty", [1, 2, 3, 4, 5, 6]);

	test("passes a Ghostty audit with the host's files, and names each one", () => {
		const r = ghostty();
		expect([r.status, r.out]).toEqual([
			0,
			expect.stringContaining("all checks passed"),
		]);
		for (const path of HOST_AUDIT_INPUTS)
			expect(r.out).toContain(`[PASS] ${path}`);
	});

	test("names each host file a Ghostty audit lacks, and needs none for a bundled tool", () => {
		for (const path of HOST_AUDIT_INPUTS) rmSync(join(audit.root, path));
		const r = ghostty();
		for (const path of HOST_AUDIT_INPUTS)
			expect(r.out).toContain(`[FAIL] ${path} missing`);
		expect(r.status).toBe(1);
		expect(verify("yazi", [3, 4, 5, 6]).status).toBe(0);
	});
});
