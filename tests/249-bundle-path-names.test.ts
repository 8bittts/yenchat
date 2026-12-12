import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The release image is HFS+, which stores an accented name decomposed. A code
// signature seals the bytes of each name, so an app that was signed with a
// composed name is invalid on the image and for every user who copies it.
// `verify-decomposed-paths.py` refuses such an app before it is signed.

// A disk image takes a few seconds on a busy Mac.
setDefaultTimeout(90_000);

const ROOT = join(import.meta.dir, "..");
const CHECK = join(ROOT, "scripts/lib/verify-decomposed-paths.py");
const COMPOSED = "Monet — Nymphéas".normalize("NFC");
const DECOMPOSED = COMPOSED.normalize("NFD");
const temp = mkdtempSync(join(tmpdir(), "yen-249-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function run(command: string, ...args: string[]) {
	const r = spawnSync(command, args, { encoding: "utf8", timeout: 60_000 });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const check = (...args: string[]) => run("python3", CHECK, ...args);

let apps = 0;
/** An app with one resource of each given path, signed ad hoc. */
function signedApp(...resources: string[]): { dir: string; app: string } {
	const dir = join(temp, `app-${apps++}`);
	const app = join(dir, "src/YEN.app");
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	copyFileSync("/usr/bin/true", join(app, "Contents/MacOS/yen"));
	writeFileSync(
		join(app, "Contents/Info.plist"),
		'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string><key>CFBundleIdentifier</key><string>com.example.names</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>\n',
	);
	for (const path of ["plain", ...resources]) {
		const full = join(app, "Contents/Resources", path);
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(full, "x");
	}
	expect(run("/usr/bin/codesign", "--force", "--sign", "-", app).status).toBe(
		0,
	);
	return { dir, app };
}

const verified = (app: string) =>
	run("/usr/bin/codesign", "--verify", "--deep", "--strict", app);

describe("an app on an HFS+ image, as a release ships it", () => {
	/** The signature in the build folder, on the image and after a copy from it, and the name the copy holds. */
	function throughImage(name: string) {
		const { dir, app } = signedApp(name);
		const image = join(dir, "t.dmg");
		const mount = join(dir, "mount");
		const copy = join(dir, "copy/YEN.app");
		mkdirSync(mount);
		mkdirSync(join(dir, "copy"));
		const made = run(
			"/usr/bin/hdiutil",
			...["create", "-fs", "HFS+", "-format", "UDRO", "-volname", "yen-249"],
			...["-srcfolder", join(dir, "src"), image],
		);
		expect(made.status, made.out).toBe(0);
		const attached = run(
			"/usr/bin/hdiutil",
			...["attach", "-readonly", "-nobrowse", "-noautoopen"],
			...["-mountpoint", mount, image],
		);
		expect(attached.status, attached.out).toBe(0);
		try {
			expect(run("/sbin/mount").out).toMatch(
				new RegExp(`${dir.split("/").at(-1)}/mount \\(hfs, `),
			);
			const onImage = verified(join(mount, "YEN.app"));
			const copied = run("/usr/bin/ditto", join(mount, "YEN.app"), copy);
			expect(copied.status, copied.out).toBe(0);
			const afterCopy = verified(copy);
			return {
				built: verified(app).status,
				image: onImage.status,
				copy: afterCopy.status,
				why: `${onImage.out}${afterCopy.out}`,
				names: readdirSync(join(copy, "Contents/Resources")).sort(),
			};
		} finally {
			const detached = run("/usr/bin/hdiutil", "detach", "-force", mount);
			expect(detached.status, detached.out).toBe(0);
		}
	}

	test("keeps its signature with a decomposed name", () => {
		const r = throughImage(DECOMPOSED);
		expect([r.built, r.image, r.copy], r.why).toEqual([0, 0, 0]);
		expect(r.names).toEqual([DECOMPOSED, "plain"]);
	});

	test("loses its signature with a composed name, which the build folder does not show", () => {
		const r = throughImage(COMPOSED);
		expect([r.built, r.image, r.copy]).toEqual([0, 1, 1]);
		expect(r.why).toContain("a sealed resource is missing or invalid");
		expect(r.names).toEqual([DECOMPOSED, "plain"]);
	});
});

describe("the check of the app's path names", () => {
	test("passes an app with no composed name and counts what it read", () => {
		const { app } = signedApp(DECOMPOSED);
		const r = check(app);
		expect(r.status, r.out).toBe(0);
		expect(r.out).toMatch(
			/^Verified path names: \d+ paths, none composed\.\n$/,
		);
		const entries = run("/usr/bin/find", app, "-mindepth", "1").out;
		expect(r.out).toContain(`: ${entries.trim().split("\n").length} paths`);
	});

	test("names each composed file, folder and link, and their count", () => {
		const { app } = signedApp(COMPOSED, "café/inside".normalize("NFC"));
		run(
			"/bin/ln",
			"-s",
			"plain",
			join(app, "Contents/Resources", "é-link".normalize("NFC")),
		);
		const r = check(app);
		expect(r.status).toBe(1);
		expect(r.out.split("\n").filter(Boolean)).toEqual([
			"ERROR: 3 composed path names; a copy from the release image would break the signature",
			...[COMPOSED, "café", "é-link"]
				.map((n) => `  Contents/Resources/${n.normalize("NFC")}`)
				.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
		]);
	});

	test("fails on an empty folder, a missing one, a file and no argument", () => {
		const empty = join(temp, "Empty.app");
		mkdirSync(empty);
		expect(check(empty)).toEqual({
			status: 1,
			out: `ERROR: no path to check in ${empty}\n`,
		});
		const gone = join(temp, "Gone.app");
		expect(check(gone)).toEqual({
			status: 1,
			out: `ERROR: no app folder at ${gone}\n`,
		});
		const file = join(empty, "..", "file");
		writeFileSync(file, "x");
		expect(check(file).status).toBe(1);
		expect(check().status).toBe(1);
	});

	test("fails on a folder it cannot read", () => {
		const { app } = signedApp();
		const closed = join(app, "Contents/Resources/closed");
		mkdirSync(closed, { mode: 0o000 });
		const r = check(app);
		run("/bin/chmod", "700", closed);
		expect(r.status).toBe(1);
		expect(r.out).toContain("ERROR: could not read");
	});
});

describe("the signing phase", () => {
	const phase = readFileSync(
		join(ROOT, "scripts/lib/finalize-build-phases/03-sign.sh"),
		"utf8",
	);

	test("stops on the check before the first signature", () => {
		const call =
			/^if ! python3 "\$REPO_ROOT\/scripts\/lib\/verify-decomposed-paths\.py" "\$BUILD_PATH"; then\n[^\n]*ERROR[^\n]*\n {4}exit 1\nfi$/m;
		expect(phase).toMatch(call);
		const first = phase.indexOf("sign_with_retry");
		expect(first).toBeGreaterThan(0);
		expect(phase.search(call)).toBeLessThan(first);
	});
});
