import { describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// macOS 27 draws the app icon from the asset catalog, so `Yen.icns` carries
// only the sizes the stock engine icon carries, built from the icon PNGs.

const root = process.cwd();
const icons = join(root, "yen-terminal/customizations/icons");
const script = join(root, "scripts/manual/39-build-app-icns.sh");

/** The image types of an `.icns` file, without its `info` record. */
function imageTypes(file: Buffer): string[] {
	expect(file.toString("latin1", 0, 4)).toBe("icns");
	expect(file.readUInt32BE(4)).toBe(file.length);
	const types: string[] = [];
	for (let at = 8; at < file.length; at += file.readUInt32BE(at + 4)) {
		expect(file.readUInt32BE(at + 4)).toBeGreaterThan(8);
		types.push(file.toString("latin1", at, at + 4));
	}
	return types.filter((type) => type !== "info").sort();
}

describe("Yen.icns", () => {
	const icns = readFileSync(join(icons, "Yen.icns"));

	test("carries 16, 32, 128 and 256 pixels, as the stock engine icon does", () => {
		// 16x16, 128x128, 16x16@2x and 128x128@2x.
		expect(imageTypes(icns)).toEqual(["ic04", "ic07", "ic11", "ic13"]);
	});

	test("is no larger than the stock file", () => {
		expect(icns.length).toBeLessThanOrEqual(96_373);
	});

	test.if(process.platform === "darwin")(
		"is what the build script makes from the PNGs",
		() => {
			const run = Bun.spawnSync(["bash", script, "--check"]);
			expect(run.stderr.toString()).toBe("");
			expect(run.stdout.toString()).toContain("matches its source images");
			expect(run.exitCode).toBe(0);
		},
	);

	test.if(process.platform === "darwin")(
		"the check fails on another icon file",
		() => {
			const dir = mkdtempSync(join(tmpdir(), "yen-icns-"));
			try {
				const other = join(dir, "Yen.icns");
				writeFileSync(other, icns.subarray(0, icns.length - 1));
				const run = Bun.spawnSync(["bash", script, "--check", other]);
				expect(run.exitCode).toBe(1);
				expect(run.stderr.toString()).toContain("differs");
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);
});

describe("the branding gate", () => {
	const gate = readFileSync(
		join(root, "scripts/04-verify-branding.sh"),
		"utf8",
	);
	const start = gate.indexOf("# Check 2: Yen.icns");
	const check = gate.slice(start, gate.indexOf("# Check 3:", start));

	/** Runs check 2 alone in a checkout whose app icon is `installed`. */
	function issues(installed: Buffer | string | null): string {
		const dir = mkdtempSync(join(tmpdir(), "yen-icns-gate-"));
		try {
			const at = join(dir, "yen-terminal/customizations/icons");
			cpSync(icons, at, { recursive: true });
			mkdirSync(join(dir, "scripts/manual"), { recursive: true });
			cpSync(script, join(dir, "scripts/manual/39-build-app-icns.sh"));
			if (installed === null) rmSync(join(at, "Yen.icns"));
			else writeFileSync(join(at, "Yen.icns"), installed);
			const run = Bun.spawnSync(
				[
					"bash",
					"-c",
					`REPO_ROOT="$1"\nsubject_present() { [ -f "$2" ]; }\nadd_issue() { echo "ISSUE: $1"; }\n${check}`,
					"check",
					dir,
				],
				{ cwd: join(dir, "yen-terminal") },
			);
			expect(run.stderr.toString()).toBe("");
			return run.stdout.toString().trim();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	test.if(process.platform === "darwin")(
		"accepts the icon the host bundles and refuses another or none",
		() => {
			expect(start).toBeGreaterThan(0);
			expect(check).not.toContain("ghostty/macos");
			expect(issues(readFileSync(join(icons, "Yen.icns")))).toBe("");
			expect(issues("engine icon")).toContain("ISSUE: ");
			expect(issues(null)).toContain("ISSUE: ");
		},
	);
});
