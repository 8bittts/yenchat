// Gate 05 must judge the app that ships. `finalize-build.sh --app` signs an app
// outside the host build folder, so the gate takes the same two options; and
// what users install is the app in the image, so the image must hold the app
// that the gate read, with the release entitlements and nothing more.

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
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appWithSymbols } from "./fixtures/app-with-symbols";

setDefaultTimeout(180_000);

const repoRoot = join(import.meta.dir, "..");
const LIBRARY = join(repoRoot, "scripts/lib/signature-utils.sh");
const MOUNTS = join(repoRoot, "scripts/lib/mount-utils.sh");
const ENTITLEMENTS = join(repoRoot, "yen-app/inherited/macos/YEN.entitlements");

const mac = describe.skipIf(process.platform !== "darwin");
let dir = "";
beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-shipped-app-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(command: string[], cwd = dir, env: Record<string, string> = {}) {
	const r = spawnSync(command[0] as string, command.slice(1), {
		cwd,
		encoding: "utf8",
		timeout: 170_000,
		env: {
			...process.env,
			YEN_HOST_WORK: join(dir, "no-host-build"),
			...env,
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
function must(...command: string[]): string {
	const r = run(command);
	expect(r.status, `${command.join(" ")}: ${r.out}`).toBe(0);
	return r.out;
}
const call = (library: string, ...command: string[]) =>
	run([
		"/bin/bash",
		"-c",
		'set -eo pipefail; source "$1"; shift; "$@"',
		"_",
		library,
		...command,
	]);

/** A small app signed without a certificate, with the given entitlements file. */
function signedApp(folder: string, text: string, entitlements = ENTITLEMENTS) {
	const app = appWithSymbols(join(dir, folder), text);
	writeFileSync(
		join(app, "Contents/Info.plist"),
		'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string><key>CFBundleIdentifier</key><string>com.yenchat.yen</string></dict></plist>\n',
	);
	mkdirSync(join(app, "Contents/Resources"));
	writeFileSync(join(app, "Contents/Resources/data"), "data\n");
	must(
		"/usr/bin/codesign",
		"--force",
		"--sign",
		"-",
		"--entitlements",
		entitlements,
		app,
	);
	return app;
}

/** An image whose only item is a copy of the app. */
function image(app: string, name: string, change?: (copy: string) => void) {
	const staging = join(dir, `${name}-staging`);
	mkdirSync(staging);
	must("/bin/cp", "-Rp", app, join(staging, "YEN.app"));
	change?.(join(staging, "YEN.app"));
	const dmg = join(dir, `${name}.dmg`);
	must(
		"/usr/bin/hdiutil",
		"create",
		"-volname",
		"YEN",
		"-srcfolder",
		staging,
		"-fs",
		"HFS+",
		"-format",
		"UDZO",
		dmg,
	);
	return dmg;
}

mac("the app in the release image", () => {
	let app = "";
	beforeAll(() => {
		app = signedApp("built", "built");
	});
	const issue = (dmg: string) =>
		call(LIBRARY, "release_image_app_issue", dmg, app);

	test("passes when it is the app that was checked, and leaves no mount", () => {
		const r = issue(image(app, "same"));
		expect(r.out).toMatch(/^RAN\|release-image-app\|cdhash=[0-9a-f]{40}\n$/);
		expect(r.status).toBe(0);
		expect(run(["/sbin/mount"]).out).not.toContain("yen-release-image.");
	});

	test("fails when the image holds another signed app", () => {
		const r = issue(image(signedApp("other", "other"), "another"));
		expect(r.out).toContain("the image holds another app than the one checked");
		expect(r.status).toBe(1);
	});

	test("fails when a file of the app in the image changed", () => {
		const r = issue(
			image(app, "changed", (copy) =>
				appendFileSync(join(copy, "Contents/Resources/data"), "more\n"),
			),
		);
		expect(r.out).toContain("the app in the image has no valid signature");
		expect(r.status).toBe(1);
	});

	test("fails on an image without the app and on a file that is no image", () => {
		const empty = image(app, "empty", (copy) =>
			rmSync(copy, { recursive: true }),
		);
		expect(issue(empty).status).toBe(1);
		writeFileSync(join(dir, "text.dmg"), "text\n");
		const text = issue(join(dir, "text.dmg"));
		expect(text.out).toContain("could not mount");
		expect(text.status).toBe(1);
	});
});

mac("the entitlements of the signed app", () => {
	const issue = (app: string) =>
		call(LIBRARY, "app_entitlements_issue", app, ENTITLEMENTS);

	test("pass when they are the release set", () => {
		const r = issue(signedApp("release-set", "a"));
		expect(r.out).toBe("RAN|app-entitlements|count=4\n");
		expect(r.status).toBe(0);
	});

	test.each([
		[
			"one is missing",
			(text: string) =>
				text.replace(/\t<key>[^<]*photos[^\n]*\n\t<true\/>\n/, ""),
		],
		[
			"a development one is added",
			(text: string) =>
				text.replace(
					"<dict>",
					"<dict><key>com.apple.security.get-task-allow</key><true/>",
				),
		],
	])("fail when %s", (name, change) => {
		const file = join(dir, `${name.replaceAll(" ", "-")}.entitlements`);
		const text = readFileSync(ENTITLEMENTS, "utf8");
		expect(change(text)).not.toBe(text);
		writeFileSync(file, change(text));
		const r = issue(signedApp(name.replaceAll(" ", "-"), "b", file));
		expect(r.out).toContain("are not those of YEN.entitlements");
		expect(r.status).toBe(1);
	});

	test("fail when the app has none", () => {
		const app = appWithSymbols(join(dir, "unsigned"), "c");
		must(
			"/usr/bin/codesign",
			"--remove-signature",
			`${app}/Contents/MacOS/yen`,
		);
		expect(issue(app).status).toBe(1);
	});
});

describe("a stale mount of a YEN image", () => {
	// Two images as `hdiutil info` lists them on macOS 27: the mount point is
	// the third column of the partition's line, after a tab.
	const listed = (path: string, disk: string, mount: string) =>
		[
			"================================================",
			`image-path      : ${path}`,
			"image-type      : UDIF read-only compressed (zlib)",
			`/dev/${disk}\tGUID_partition_scheme\t`,
			`/dev/${disk}s1\t48465300-0000-11AA-AA11-00306543ECAC\t${mount}`,
		].join("\n");

	test("is detached, and no other image is", () => {
		const bin = join(dir, "bin");
		const log = join(dir, "detached");
		mkdirSync(bin);
		writeFileSync(
			join(dir, "info"),
			[
				"framework       : 710.60.3",
				listed("/tmp/a b/yen-1313.dmg", "disk10", "/Volumes/YEN"),
				listed("/tmp/yen-2000.dmg", "disk11", "/Volumes/YEN 1"),
				listed("/tmp/other.dmg", "disk12", "/Volumes/YEN 2"),
				listed("/tmp/yen-notes.dmg", "disk13", "/Volumes/Notes"),
				"",
			].join("\n"),
		);
		writeFileSync(
			join(bin, "hdiutil"),
			`#!/bin/bash\nif [ "$1" = info ]; then cat '${join(dir, "info")}'; else echo "$1 $2" >> '${log}'; fi\n`,
			{ mode: 0o755 },
		);
		const r = run([
			"/bin/bash",
			"-c",
			'PATH="$1:$PATH"; source "$2"; detach_stale_yen_mounts',
			"_",
			bin,
			MOUNTS,
		]);
		expect(r.status, r.out).toBe(0);
		expect(existsSync(log) ? readFileSync(log, "utf8") : "").toBe(
			"detach /Volumes/YEN\ndetach /Volumes/YEN 1\n",
		);
	});
});

describe("05-detect-failures.sh --app", () => {
	let root = "";
	let app = "";
	let commit = "";
	const detect = (...args: string[]) =>
		run(["/bin/bash", join(root, "scripts/05-detect-failures.sh"), ...args]);
	beforeAll(() => {
		root = join(dir, "checkout");
		for (const path of [
			"scripts",
			"public/stable/version.json",
			"yen-app/inherited/macos",
			"yen-cli/lib/common.sh",
		]) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			cpSync(join(repoRoot, path), join(root, path), { recursive: true });
		}
		const git = (...args: string[]) => must("git", "-C", root, ...args);
		git("init", "-q");
		git("add", "public");
		git("commit", "-qm", "fixture");
		commit = git("rev-parse", "HEAD").trim();
		app = join(dir, "candidate/YEN.app");
		mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
		writeFileSync(
			join(app, "Contents/Info.plist"),
			`<?xml version="1.0"?><plist version="1.0"><dict><key>YENCommit</key><string>${commit.slice(0, 7)}</string></dict></plist>\n`,
		);
	});

	test("checks the given app, not the host build", () => {
		expect(detect().out).toContain("Built app not found");
		const r = detect("--app", app, "--commit", commit);
		expect(r.out).not.toContain("Built app not found");
		expect(r.out).not.toContain("is the build of");
		expect(r.out).toContain("Main binary not found");
		expect(r.out).toContain(
			"Required resource: [info-plist] missing file: Contents/PkgInfo",
		);
		expect(r.out).toContain("RECEIPT gate=05-detect-failures");
		expect(r.status).toBe(1);
	});

	mac("with an image of another app", () => {
		test("names the image and the entitlements", () => {
			const stable = join(root, "public/stable");
			const { version } = JSON.parse(
				readFileSync(join(stable, "version.json"), "utf8"),
			) as { version: string };
			const dmg = join(stable, `yen-${version.replace(".", "")}.dmg`);
			must("/bin/mv", image(signedApp("stranger", "e"), "stranger"), dmg);
			// The layout check opens the image in Finder.
			writeFileSync(
				join(root, "scripts/manual/14-verify-dmg-layout.sh"),
				"#!/bin/bash\nexit 0\n",
			);
			const r = detect("--app", app, "--commit", commit);
			const quick = run(
				[
					"/bin/bash",
					join(root, "scripts/05-detect-failures.sh"),
					"--app",
					app,
					"--commit",
					commit,
				],
				dir,
				{ YEN_DMG_LAYOUT_SKIP_FINDER_CHECK: "1" },
			);
			rmSync(dmg);
			expect(r.out).toContain("DMG: the image holds another app");
			expect(r.out).toContain("are not those of YEN.entitlements");
			// The fixture app holds no tool, so no tool signature was verified.
			expect(r.out).toContain(
				"RAN|security|image_app=unchecked signed_tools=0\n",
			);
			expect(r.out).toMatch(/RAN\|build-artifacts\|.* dmg_layout=full /);
			expect(quick.out).toMatch(
				/RAN\|build-artifacts\|.* dmg_layout=structure-only /,
			);
			expect(r.status).toBe(1);
		});
	});

	test("prints what the two scans counted, and fails when one counted nothing", () => {
		const scan = (path: string, line: string) =>
			writeFileSync(join(root, path), `#!/bin/bash\necho '${line}'\n`, {
				mode: 0o755,
			});
		const audit = "scripts/12-verify-vendor-audit.sh";
		const names = "scripts/13-scan-artifact-fingerprints.sh";
		scan(audit, "RAN|app-bundle|macho=11 sparkle_files=5 sparkle_slices=10");
		scan(names, "RAN|payload-scan|scanned=92 text_files=2764 findings=0");
		const whole = detect("--app", app, "--commit", commit).out;
		expect(whole).toMatch(
			/RAN\|build-artifacts\|.* sparkle_files=5 sparkle_slices=10 /,
		);
		expect(whole).toMatch(
			/RAN\|fingerprint-gate\|outcome=pass .* text_files=2764\n/,
		);
		scan(audit, "done");
		scan(names, "done");
		const silent = detect("--app", app, "--commit", commit).out;
		expect(silent).toContain("the vendor audit counted no Sparkle file");
		expect(silent).toContain("the fingerprint scan counted no text file");
	});

	test("fails on an app of another commit", () => {
		const r = detect("--app", app, "--commit", "0".repeat(40));
		expect(r.out).toContain("is the build of");
		expect(r.status).toBe(1);
	});

	test("fails on the host build of another commit", () => {
		const products = join(root, "work/dd/Build/Products/ReleaseLocal");
		mkdirSync(products, { recursive: true });
		cpSync(app, join(products, "YEN.app"), { recursive: true });
		const plist = join(products, "YEN.app/Contents/Info.plist");
		writeFileSync(
			plist,
			readFileSync(plist, "utf8").replace(commit.slice(0, 7), "abcdef0"),
		);
		const link = join(dir, "no-host-build");
		symlinkSync(join(root, "work"), link);
		try {
			expect(detect().out).toContain("is the build of abcdef0");
		} finally {
			rmSync(link);
		}
	});

	test.each([
		[["--app"], "--app needs a path"],
		[["--app", "/nonexistent/YEN.app", "--commit", "x"], "no app at"],
		[["--app", "."], "--app needs --commit"],
		[["--unknown"], "Unknown argument"],
	])("refuses %p", (args, message) => {
		const r = detect(...args);
		expect(r.out).toContain(message);
		expect(r.out).not.toContain("result=PASS");
		expect(r.status).toBe(1);
	});
});
