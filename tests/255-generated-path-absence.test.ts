import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// A gate that reads the generated tree fails when the path it reads is gone
// (_docs/16-rebuild.md → Generated-tree predicates). 47-path-gates.ts runs
// the predicates it can read as one test of one path, and tests/203 runs the
// required-path manifest; this file runs the rest, each once with its path
// and once without it.

// Each case starts several shells; a loaded Mac needs more than 5 seconds.
setDefaultTimeout(60_000);

const root = join(import.meta.dir, "..");
const scratch: string[] = [];
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { force: true, recursive: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-absent-path-"));
	scratch.push(dir);
	return dir;
}

function put(path: string, body = "", mode = 0o644): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, body);
	chmodSync(path, mode);
}

function bash(
	script: string,
	cwd: string,
	args: string[] = [],
): { status: number | null; output: string } {
	const r = spawnSync("/bin/bash", ["-c", script, "bash", ...args], {
		cwd,
		encoding: "utf8",
		env: { HOME: cwd, NODE_ENV: "test", PATH: "/usr/bin:/bin", TMPDIR: cwd },
	});
	return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

/** The lines of a script from the one that holds `from` to the next that is `to`. */
function lines(file: string, from: string, to: string): string {
	const all = readFileSync(join(root, file), "utf8").split("\n");
	const start = all.findIndex((l) => l.includes(from));
	const end = all.findIndex((l, i) => i >= start && l.trim() === to);
	if (start < 0 || end < 0) throw new Error(`${file}: no block from ${from}`);
	return all.slice(start, end + 1).join("\n");
}

/** The one line of a script that holds `text`. */
function line(file: string, text: string): string {
	const hits = readFileSync(join(root, file), "utf8")
		.split("\n")
		.filter((l) => l.includes(text));
	if (hits.length !== 1)
		throw new Error(`${file}: ${hits.length} lines hold ${text}`);
	return hits[0] as string;
}

const FAIL = 'fail() { echo "FAILED: $1"; }\n';

describe("the bundle gate", () => {
	const gate = "scripts/05-detect-failures.sh";

	test("fails without the bundled zmx and passes with it", () => {
		const dir = tmp();
		const script = `${FAIL}RESOURCES="$1"\n${line(gate, 'fail "zmx binary not bundled"')}`;
		expect(bash(script, dir, [dir]).output).toContain("FAILED: zmx");
		put(join(dir, "bin/zmx"), "", 0o755);
		expect(bash(script, dir, [dir]).output).toBe("");
	});

	test("fails without the update key that its signature check needs", () => {
		const script = `${FAIL}PUB_KEY="$1"\n${line(gate, 'fail "SUPublicEDKey missing"')}`;
		expect(bash(script, tmp(), [""]).output).toContain("FAILED: SUPublicEDKey");
		expect(bash(script, tmp(), ["key"]).output).toBe("");
	});
});

describe("the vendor and overlay steps", () => {
	test("stop the release without the engine's build file", () => {
		const block = lines(
			"scripts/lib/build-release-phases/02-prepare.sh",
			'if [ ! -f "ghostty/build.zig" ]; then',
			"fi",
		);
		const dir = tmp();
		const gone = bash(`${block}\necho passed`, dir);
		expect(gone.status).toBe(1);
		expect(gone.output).toContain("ghostty/build.zig not found");
		put(join(dir, "ghostty/build.zig"));
		expect(bash(`${block}\necho passed`, dir).output).toBe("passed\n");
	});

	test("name an AppleScript dictionary that is gone as a branding issue", () => {
		const gate = "scripts/04-verify-branding.sh";
		const script = `add_issue() { echo "ISSUE: $1"; }\nAPPLE_SCRIPT_SDEF="$1/YEN.sdef"\n${line(gate, "AppleScript dictionary missing at overlays/macos/YEN.sdef")}`;
		const dir = tmp();
		expect(bash(script, dir, [dir]).output).toContain("ISSUE: AppleScript");
		put(join(dir, "YEN.sdef"));
		expect(bash(script, dir, [dir]).output).toBe("");
	});

	test("refuse an upstream CLAUDE.md that is still there", () => {
		const block = lines(
			"scripts/10-update-ghostty.sh",
			'if [ -e "$ghostty_dir/CLAUDE.md" ]',
			"fi",
		);
		const script = `check() { local ghostty_dir="$1"\n${block}\n}\ncheck "$1"`;
		const dir = tmp();
		expect(bash(script, dir, [dir]).status).toBe(0);
		put(join(dir, "CLAUDE.md"));
		expect(bash(script, dir, [dir]).status).toBe(1);
	});
});

describe("the manual scripts", () => {
	test("the AppleScript check needs the bundle and its Info.plist", () => {
		const dir = tmp();
		const script = join(root, "scripts/manual/15-verify-applescript.sh");
		const run = (app: string) =>
			bash('/bin/bash "$1" --app "$2"', dir, [script, app]);
		const app = join(dir, "YEN.app");
		expect(run(app).status).toBe(1);
		expect(run(app).output).toContain("App bundle not found");
		mkdirSync(join(app, "Contents"), { recursive: true });
		expect(run(app).status).toBe(1);
		expect(run(app).output).toContain("missing Info.plist");
	});

	test("the verify copy needs a built app and the release entitlements", () => {
		const dir = tmp();
		const script = "scripts/manual/18-make-verify-copy.sh";
		const built = bash('/bin/bash "$1" --app "$2"', dir, [
			join(root, script),
			join(dir, "zig-out/YEN.app"),
		]);
		expect(built.status).toBe(1);
		expect(built.output).toContain("no built app at");

		const app = join(dir, "zig-out/YEN.app");
		mkdirSync(app, { recursive: true });
		// The release entitlements are the host's tracked file, wherever the app was built.
		const block = `SOURCE_APP="$1"\nYEN_HOST_ENTITLEMENTS="$2"\n${lines(script, 'ENTITLEMENTS="$YEN_HOST_ENTITLEMENTS"', "}")}\necho passed`;
		const entitlements = join(dir, "yen-app/inherited/macos/YEN.entitlements");
		const gone = bash(block, dir, [app, entitlements]);
		expect(gone.status).toBe(1);
		expect(gone.output).toContain("release entitlements not found");
		put(entitlements, "x");
		expect(bash(block, dir, [app, entitlements]).output).toBe("passed\n");
	});

	describe("the update signing check", () => {
		const script = "scripts/manual/11-verify-sparkle-signing.sh";
		/** A release with a stand-in for hdiutil, whose image is a folder. */
		function check(prepare: (dir: string) => void) {
			const dir = tmp();
			mkdirSync(join(dir, "Volumes/YEN"), { recursive: true });
			put(
				join(dir, script),
				readFileSync(join(root, script), "utf8").replaceAll(
					"/Volumes/",
					`${dir}/Volumes/`,
				),
			);
			for (const lib of ["version-utils.sh", "mount-utils.sh"])
				put(
					join(dir, "scripts/lib", lib),
					readFileSync(join(root, "scripts/lib", lib), "utf8"),
				);
			put(join(dir, "public/stable/version.json"), '{"version":"2.000"}');
			put(join(dir, "public/stable/yen-2000.dmg"));
			put(
				join(dir, "public/stable/appcast.xml"),
				`<enclosure sparkle:edSignature="${Buffer.alloc(64, 7).toString("base64")}"/>`,
			);
			put(
				join(dir, "bin/hdiutil"),
				`#!/bin/bash\necho "$1 $2" >> "${dir}/calls"\n[ "$1" = attach ] && printf '/dev/disk9\\tApple_HFS\\t%s\\n' "${dir}/Volumes/YEN"\nexit 0\n`,
				0o755,
			);
			prepare(dir);
			const r = bash(`PATH="$PWD/bin:$PATH" /bin/bash ${script}`, dir);
			return { ...r, calls: readFileSync(join(dir, "calls"), "utf8") };
		}
		const key = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>SUPublicEDKey</key><string>key</string></dict></plist>`;

		test("without the app's Info.plist it fails, and detaches the image", () => {
			const r = check(() => undefined);
			expect(r.status).toBe(1);
			expect(r.output).toContain("YEN-Info.plist not found");
			expect(r.calls).toContain("attach ");
			expect(r.calls).toMatch(/^detach \S+\/Volumes\/YEN$/m);
		});

		test("with no signing key in the keychain it says so", () => {
			const r = check((dir) => {
				put(join(dir, "yen-app/inherited/macos/YEN-Info.plist"), key);
				put(join(dir, "Volumes/YEN/YEN.app/Contents/Info.plist"), key);
				put(
					join(dir, "tools/sparkle/bin/sign_update"),
					"#!/bin/bash\necho 'no key'\nexit 1\n",
					0o755,
				);
			});
			expect(r.output).toContain("OK: Public key matches: key");
			expect(r.output).toContain("Failed to generate signature");
			expect(r.output).toContain("Verification FAILED");
			expect(r.status).toBe(1);
		});
	});

	test("the theme catalog sync needs one of the two theme folders", () => {
		const file = "scripts/manual/26-sync-theme-catalog.sh";
		const all = readFileSync(join(root, file), "utf8").split("\n");
		const at = all.findIndex((l) => l.includes('! -d "$BUNDLED_THEMES_DIR"'));
		const end = all.findIndex((l, i) => i > at && l === "fi");
		const block = `BUNDLED_THEMES_DIR="$1/a"\nBUNDLED_THEMES_DIR_FALLBACK="$1/b"\n${all.slice(at, end + 1).join("\n")}\necho passed`;
		const dir = tmp();
		expect(bash(block, dir, [dir]).status).toBe(1);
		mkdirSync(join(dir, "b"));
		expect(bash(block, dir, [dir]).output).toBe("passed\n");
	});

	test("the theme catalog names no home folder in the public document", () => {
		const dir = tmp();
		const doc = join(dir, "design.md");
		put(doc, readFileSync(join(root, "_docs/02-design-system.md"), "utf8"));
		const names = readFileSync(
			join(root, "yen-terminal/customizations/theme-curated-manifest.txt"),
			"utf8",
		)
			.split("\n")
			.filter((name) => name && !name.startsWith("#"));
		for (const name of names)
			put(join(dir, "Library/themes", name), "background = 000000\n");
		const r = bash('/bin/bash "$1" --doc "$2" --bundled-dir "$3"', dir, [
			join(root, "scripts/manual/26-sync-theme-catalog.sh"),
			doc,
			join(dir, "Library/themes"),
		]);
		expect(r.output).toContain("Theme catalog updated");
		const text = readFileSync(doc, "utf8");
		expect(text).toContain(
			"- Bundled source directory: `$HOME/Library/themes`",
		);
		expect(text).not.toContain(dir);
	});
});
