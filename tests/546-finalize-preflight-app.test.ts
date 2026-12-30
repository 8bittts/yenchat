// The upload comes before gate 05. An app that is
// not the release version.json names, that lacks a part, or that trusts another
// update key must therefore stop the run in its first phase: before a signature,
// a notarization, or an upload that replaces a published image.

import {
	afterAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { outerEnvironment } from "./fixtures/outer-environment";
import { pinSparkleTools, SPARKLE_TOOLS } from "./fixtures/sparkle-pins";

setDefaultTimeout(60_000);

const repoRoot = join(import.meta.dir, "..");
const APP = "work/dd/Build/Products/ReleaseLocal/YEN.app";
const KEY = "the-public-half";
const REQUIRED = "scripts/lib/bundle-required-resources.txt";

const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

let root = "";
let commit = "";
const at = (path: string) => join(root, path);
function put(path: string, text: string, mode = 0o644) {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text);
	chmodSync(at(path), mode);
}
function git(...args: string[]): string {
	const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	expect(r.status, r.stderr).toBe(0);
	return r.stdout.trim();
}

const SPARKLE = `${APP}/Contents/Frameworks/Sparkle.framework/Versions/B`;
const putPlist = (path: string, values: Record<string, string>) => {
	const rows = Object.entries(values)
		.map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
		.join("");
	put(
		path,
		`<?xml version="1.0"?><plist version="1.0"><dict>${rows}</dict></plist>\n`,
	);
};
const plist = (changes: Record<string, string> = {}) =>
	putPlist(`${APP}/Contents/Info.plist`, {
		CFBundleDevelopmentRegion: "en",
		CFBundleShortVersionString: "2.000",
		CFBundleVersion: "2000",
		SUPublicEDKey: KEY,
		YENCommit: commit.slice(0, 7),
		...changes,
	});

function putRequiredPaths() {
	const entries = readFileSync(
		join(repoRoot, "scripts/lib/bundle-entries.txt"),
		"utf8",
	).split("\n");
	// Every path the release needs, from the list the release reads.
	for (const line of readFileSync(join(repoRoot, REQUIRED), "utf8").split(
		"\n",
	)) {
		const [, kind, path, minimum] = line.trim().split(/\s+/);
		if (!path || line.startsWith("#")) continue;
		if (kind === "file")
			put(`${APP}/${path}`, "x\n", entries.includes(path) ? 0o755 : 0o644);
		else
			for (let i = 0; i < Number(minimum); i++)
				put(`${APP}/${path}/filler-${i}`, "x\n");
	}
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "yen-finalize-preflight-"));
	temps.push(root);
	for (const path of [
		"scripts/lib",
		"yen-cli/lib",
		"yen-terminal/customizations/finalize-build.sh",
		"yen-terminal/customizations/generate-appcast.sh",
		"yen-app/inherited/macos/YEN.entitlements",
	]) {
		mkdirSync(dirname(at(path)), { recursive: true });
		cpSync(join(repoRoot, path), at(path), { recursive: true });
	}
	put("package.json", "{}\n");
	// Each later phase only says that it ran.
	for (const phase of [
		"02-services",
		"03-sign",
		"04-dmg",
		"05-metadata",
		"06-appcast",
	])
		put(
			`scripts/lib/finalize-build-phases/${phase}.sh`,
			`echo "phase=${phase}"\n`,
		);
	put(
		"scripts/lib/finalize-build-phases/07-upload.sh",
		"echo phase=07-upload; FINALIZE_DONE=1; exit 0\n",
	);
	// The compiled files of a real app; their own tests cover these checks.
	put("scripts/lib/verify-macos-floor.sh", "exit 0\n");
	put("scripts/12-verify-vendor-audit.sh", 'echo "audited $1 $2"\n');
	// tests/551 judges the files; the stand-in phases make none.
	put(
		"scripts/release/check-feed.ts",
		'console.log("RAN|release-feed|build=2000 files=1");\n',
	);
	put(
		"bin/gh",
		'#!/bin/bash\ncase "$2" in */commits/*) echo "${2##*/}"; exit 0 ;; esac\n[ "$1" = api ] && exit 0\necho "release not found" >&2; exit 1\n',
		0o755,
	);
	put("bin/xcrun", "#!/bin/bash\necho history\n", 0o755);
	for (const name of SPARKLE_TOOLS)
		put(`tools/sparkle/bin/${name}`, "#!/bin/bash\nexit 9\n", 0o755);
	put("tools/sparkle/bin/generate_keys", `#!/bin/bash\necho '${KEY}'\n`, 0o755);
	pinSparkleTools(root);
	// The commit of the pack record holds an older version, so this release is an
	// ordinary one.
	git("init", "-q");
	put("public/stable/version.json", '{ "version": "1.313" }\n');
	git("add", "package.json", "public/stable/version.json");
	git("commit", "-qm", "fixture");
	commit = git("rev-parse", "HEAD");
	put("public/stable/version.json", '{ "version": "2.000" }\n');
	put("rebuild/build/candidate/pack.json", `{ "commit": "${commit}" }\n`);

	putRequiredPaths();
	for (const name of ["zmx", "yazi"])
		put(`${APP}/Contents/Resources/bin/${name}`, "x\n", 0o755);
	put(`${SPARKLE}/Sparkle`, "x\n", 0o755);
	for (const folder of [
		"Resources",
		"Updater.app/Contents",
		"XPCServices/Downloader.xpc/Contents",
		"XPCServices/Installer.xpc/Contents",
	])
		putPlist(`${SPARKLE}/${folder}/Info.plist`, {
			CFBundleDevelopmentRegion: "en",
		});
	put(`${APP}/Contents/MacOS/yen`, "x\n", 0o755);
	plist();
}, 60_000);

function finalize() {
	const r = spawnSync(
		"/bin/bash",
		[at("yen-terminal/customizations/finalize-build.sh")],
		{
			cwd: root,
			encoding: "utf8",
			env: {
				...outerEnvironment(),
				PATH: `${at("bin")}:${process.env.PATH}`,
				TMPDIR: `${root}/`,
				YEN_HOST_WORK: at("work"),
				YEN_ZIP_NOTIFY: "off",
			},
		},
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function refused(message: string) {
	const r = finalize();
	expect(r.out).toContain(message);
	expect(r.out).not.toContain("phase=");
	expect(r.status).toBe(1);
}

describe("the first finalize phase", () => {
	test("lets a whole app of this release through", () => {
		const r = finalize();
		expect(r.out).toContain("RAN|host-app-version|version=2.000 build=2000");
		expect(r.out).toContain("phase=07-upload");
		expect(r.status).toBe(0);
	});

	test("refuses an app whose tools or updater hold other code than their pins", () => {
		expect(finalize().out).toMatch(
			/audited --app \S+\/ReleaseLocal\/YEN\.app\n/,
		);
		put(
			"scripts/12-verify-vendor-audit.sh",
			"echo 'ERROR: other code'; exit 1\n",
		);
		refused("ERROR: other code");
	});

	test("refuses an app for an older macOS than YEN requires", () => {
		put(
			"scripts/lib/verify-macos-floor.sh",
			"echo 'ERROR: wrong floor'; exit 1\n",
		);
		refused("ERROR: wrong floor");
	});

	test("refuses an app that holds a file nobody decided to ship", () => {
		put(`${APP}/Contents/Resources/stray`, "x\n");
		refused("unlisted entry: Contents/Resources/stray");
		rmSync(at(`${APP}/Contents/Resources/stray`));
		put(`${APP}/Contents/Resources/lib/tool`, "x\n", 0o755);
		refused("unlisted executable: Contents/Resources/lib/tool");
	});

	test("refuses an app with a set-user-id file", () => {
		put(`${APP}/Contents/Resources/lib/data`, "x\n", 0o4644);
		refused("mode or access list: Contents/Resources/lib/data");
	});

	test("refuses an app that macOS would show in more than English", () => {
		const german = `${SPARKLE}/Resources/de.lproj`;
		put(`${german}/Sparkle.strings`, "x\n");
		refused(`not in English alone: ${german.slice(APP.length + 1)}`);
		rmSync(at(german), { recursive: true });
		plist({ CFBundleDevelopmentRegion: "de" });
		refused("not in English alone: Contents/Info.plist");
	});

	test("refuses an app of another version", () => {
		plist({ CFBundleShortVersionString: "1.313" });
		refused("is version 1.313 (2000), not 2.000 (2000)");
	});

	test("refuses an app of another build number", () => {
		plist({ CFBundleVersion: "1313" });
		refused("is version 2.000 (1313), not 2.000 (2000)");
	});

	test("refuses an app that trusts another update key", () => {
		plist({ SUPublicEDKey: "T1RIRVI=" });
		refused("SUPublicEDKey is not the public key of the signing key");
	});

	test("refuses to compare with a key tool that prints nothing", () => {
		put("tools/sparkle/bin/generate_keys", "#!/bin/bash\nexit 0\n", 0o755);
		pinSparkleTools(root);
		refused("SUPublicEDKey is not the public key of the signing key");
	});

	test("runs no Sparkle tool when one is not the pinned one", () => {
		const key = `#!/bin/bash\ntouch '${at("ran")}'\necho '${KEY}'\n`;
		put("tools/sparkle/bin/generate_keys", key, 0o755);
		pinSparkleTools(root);
		expect(finalize().status).toBe(0);
		rmSync(at("ran"));
		put("tools/sparkle/bin/sign_update", "#!/bin/bash\nexit 8\n", 0o755);
		refused("tools/sparkle/bin/sign_update is not the pinned one");
		expect(existsSync(at("ran"))).toBe(false);
	});

	test.each([
		"Contents/Resources/bin/zmx",
		"Contents/Resources/bin/yazi",
		"Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle",
		"Contents/Resources/terminfo/78/xterm-yen",
	])("refuses an app without %s", (path) => {
		rmSync(at(`${APP}/${path}`));
		refused(`missing file: ${path}`);
	});
});
