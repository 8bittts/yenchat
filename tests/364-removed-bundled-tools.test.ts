import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// YEN 2.000 bundles only zmx and yazi (with its three native preview helpers).
// lazygit, btop, fastfetch and the file browser's ya, fd and rg left the
// bundle, so no vendor script, pin, notice, bundle list, arch list or update
// step may name them, and the kept tools keep every entry they had.

const repoRoot = process.cwd();
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

const REMOVED_VENDORS = ["lazygit", "btop", "fastfetch", "fd", "ripgrep"];
const KEPT_VENDORS = ["ghostty", "yazi", "zmx"];
const KEPT_BINARIES = [
	"yazi",
	"zmx",
	"yen-vidthumb",
	"yen-pdfthumb",
	"yen-svgthumb",
];

const PIPELINE_FILES = [
	"scripts/14-vendor.sh",
	"scripts/11-sync-vendor-audit.sh",
	"scripts/12-verify-vendor-audit.sh",
	"scripts/13-scan-artifact-fingerprints.sh",
	"scripts/03-verify-components.sh",
	"scripts/04-verify-branding.sh",
	"scripts/40-vendor-parity-snapshot.sh",
	"scripts/lib/vendor-manifest.sh",
	"scripts/lib/vendor-binary.sh",
	"scripts/lib/bundle-arch-policy.sh",
	"scripts/lib/bundle-required-resources.txt",
	"scripts/lib/fingerprint-allowlist.txt",
	"scripts/lib/gate-roster.txt",
	"scripts/lib/third-party-notices.sh",
	"scripts/lib/required-app-bins.sh",
	"scripts/00-scripts-readme.md",
	...readdirSync(join(repoRoot, "scripts/lib/bundle-resource-phases")).map(
		(name) => `scripts/lib/bundle-resource-phases/${name}`,
	),
	...[
		"SKILL.md",
		...readdirSync(join(repoRoot, ".agents/skills/update-yen/references")).map(
			(name) => `references/${name}`,
		),
		...readdirSync(join(repoRoot, ".agents/skills/update-yen/scripts")).map(
			(name) => `scripts/${name}`,
		),
	].map((name) => `.agents/skills/update-yen/${name}`),
];

function manifestRecords(): string[][] {
	const body = read("scripts/lib/vendor-manifest.sh").match(
		/YEN_VENDOR_MANIFEST=\(\n([\s\S]*?)\n\)/,
	)?.[1];
	if (!body) throw new Error("YEN_VENDOR_MANIFEST array not found");
	return [...body.matchAll(/"([^"]*)"/g)].map((m) => (m[1] ?? "").split("|"));
}

function shellArray(text: string, name: string): string[] {
	const body = text.match(
		new RegExp(`${name}=\\(\\n([\\s\\S]*?)\\n\\s*\\)`),
	)?.[1];
	if (body === undefined) throw new Error(`${name} array not found`);
	return [...body.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? "");
}

describe("vendor pipeline", () => {
	test("the manifest holds only the engine, yazi without a companion, and zmx", () => {
		const records = manifestRecords();
		expect(records.map((r) => r[0])).toEqual(KEPT_VENDORS);
		const yazi = records.find((r) => r[0] === "yazi");
		expect(yazi?.[5]).toBe("yazi");
		expect(yazi?.[6]).toBe("15-vendor-yazi.sh");
		// The record format has no companion field left to fill.
		for (const record of records) expect(record).toHaveLength(7);
		expect(read("scripts/lib/vendor-manifest.sh")).not.toMatch(/companion/i);
		const zmx = records.find((r) => r[0] === "zmx");
		expect(zmx?.[5]).toBe("zmx");
		expect(zmx?.[6]).toBe("48-vendor-zmx.sh");
	});

	test("no vendor script, baseline or notice is left for a removed tool", () => {
		const scripts = readdirSync(join(repoRoot, "scripts"));
		const leftovers = [
			...scripts.filter((name) =>
				REMOVED_VENDORS.some(
					(vendor) =>
						name === `vendor-${vendor}.sh` ||
						name.endsWith(`-vendor-${vendor}.sh`),
				),
			),
			...REMOVED_VENDORS.map((v) => `yen-terminal/.${v}-baseline`).filter(
				(path) => existsSync(join(repoRoot, path)),
			),
			...REMOVED_VENDORS.map(
				(v) => `yen-terminal/customizations/notices/${v}.txt`,
			).filter((path) => existsSync(join(repoRoot, path))),
		];
		expect(leftovers).toEqual([]);
		expect(
			existsSync(join(repoRoot, "yen-terminal/customizations/lazygit")),
		).toBe(false);
	});

	test("the kept vendors keep their script, baseline and notice", () => {
		for (const path of [
			"scripts/15-vendor-yazi.sh",
			"scripts/48-vendor-zmx.sh",
			"yen-terminal/.yazi-baseline",
			"yen-terminal/.zmx-baseline",
			"yen-terminal/.ghostty-baseline",
			"yen-terminal/customizations/notices/yazi.txt",
			"yen-terminal/customizations/notices/zmx.txt",
			"yen-terminal/customizations/notices/TerminalEngine.txt",
		]) {
			expect(existsSync(join(repoRoot, path)), path).toBe(true);
		}
	});

	test("yazi installs no ya companion and its pin records no companion digest", () => {
		const script = read("scripts/15-vendor-yazi.sh");
		expect(script).not.toMatch(/COMPANION/);
		expect(script).not.toMatch(/\bya\b/);
		const baseline = read("yen-terminal/.yazi-baseline");
		expect(baseline).not.toMatch(/^companion_output_sha256=/m);
		expect(baseline).toMatch(/^output_sha256=[0-9a-f]{64}$/m);
	});

	test("the audit-layer script accepts exactly the manifest's vendors by type", () => {
		const text = read(
			".agents/skills/update-yen/scripts/verify-audit-layers.sh",
		);
		const arms = [
			...text.matchAll(/^ {4}([a-z|-]+)\)\n {8}vendor_type="([a-z-]+)"/gm),
		].map((m) => [m[1], m[2]]);
		expect(arms).toEqual([
			["ghostty", "source"],
			["zmx", "source-built"],
			["yazi", "binary"],
		]);
	});
});

describe("bundle and release lists", () => {
	test("no pipeline, bundle, arch or update-step file names a removed tool", () => {
		const hits: string[] = [];
		const names = /\b(lazygit|btop|fastfetch|ripgrep|yengit)\b/i;
		const binaries =
			/(bin\/|vendor\/|["' ])(fd|rg|ya)(["' /:|]|$)|\.(fd|ripgrep)-baseline|\bya\b companion|companion \(ya\)/;
		for (const path of PIPELINE_FILES) {
			const lines = read(path).split("\n");
			lines.forEach((line, index) => {
				if (names.test(line) || binaries.test(line)) {
					hits.push(`${path}:${index + 1}: ${line.trim()}`);
				}
			});
		}
		// 03-verify-components runs the developer's own rg to scan sources;
		// that is a host tool, not a bundled one.
		expect(
			hits.filter(
				(hit) =>
					!/^scripts\/03-verify-components\.sh:\d+: .*(command -v rg|rg -n)/.test(
						hit,
					),
			),
		).toEqual([]);
	});

	test("the required binaries are exactly the kept tools", () => {
		const text = read("scripts/lib/required-app-bins.sh");
		expect(shellArray(text, "REQUIRED_APP_BINS")).toEqual(KEPT_BINARIES);
	});

	test("the bundle phase copies only the kept vendor binaries and no lazygit config", () => {
		const binaries = read("scripts/lib/bundle-resource-phases/03-binaries.sh");
		const copied = [
			...binaries.matchAll(/^bundle_vendor_bin "\$[A-Z_]+" "([^"]+)"/gm),
		].map((m) => m[1]);
		expect(copied).toEqual(["yazi", "zmx"]);
		const shell = read(
			"scripts/lib/bundle-resource-phases/05-shell-integration.sh",
		);
		expect(shell).not.toMatch(/lazygit/i);
	});

	test("the release check requires no removed binary or its config", () => {
		// The shell wrappers, command files, init and help names in this file
		// belong to the CLI removal and its own contract.
		const text = read("scripts/05-detect-failures.sh");
		expect(text).not.toMatch(
			/\$RESOURCES\/bin\/(lazygit|btop|fastfetch|fd|rg|ya)["/]/,
		);
		expect(text).not.toMatch(/yen\/lazygit\/|companion \(ya\)/);
	});

	test("the release check still requires every kept binary", () => {
		const text = read("scripts/05-detect-failures.sh");
		for (const kept of KEPT_BINARIES) {
			expect(text).toContain(`"$RESOURCES/bin/${kept}"`);
		}
	});

	test("the fingerprint allowance keeps yazi and drops the removed binaries", () => {
		const text = read("scripts/lib/fingerprint-allowlist.txt");
		expect(text).toContain("Contents/Resources/bin/yazi:[0-9]+");
	});
});

describe("native palette", () => {
	test("the palette starts no removed tool", () => {
		const types = read(
			"yen-terminal/overlays/macos/Sources/Features/Command Palette/TerminalCommandPaletteTypes.swift",
		);
		expect(types).not.toMatch(/terminal:(btop|fastfetch)/);
		expect(types).not.toMatch(/command: "(btop|fastfetch|lazygit|yengit)"/);
		expect(types).toContain('id: "terminal:sessions"');
		expect(types).toContain('id: "terminal:usage"');
		const tests = read(
			"yen-terminal/overlays/macos/Tests/Settings/TerminalCommandPalettePresentationTests.swift",
		);
		expect(tests).toContain(
			'#expect(blueprints.map(\\.command) == ["yen sessions", "yen usage"])',
		);
	});
});
