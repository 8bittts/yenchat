// The signing phase signs only after the 3 receipts of prepare_release_app
// (archive, strip, build-path check), each once, with the archived dSYM's UUID
// equal to the app's (_docs/05-infrastructure.md → Signing and notarization).

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const LIBRARY = join(root, "scripts/lib/build-paths.sh");
const UUID = "0A1B2C3D-4E5F-4061-8293-A4B5C6D7E8F9";
const OTHER = "FFFFFFFF-4E5F-4061-8293-A4B5C6D7E8F9";
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const GOOD = [
	"STRIPPED|Contents/MacOS/yen|uuid=X functions=10 paths_before=3 paths_after=0",
	"RAN|strip-build-paths|files=2",
	"RAN|release-build-paths|executables=5 findings=0",
];
const ARCHIVE = (uuid: string) =>
	`RAN|archive-symbols|release=2.000-2000 uuid=${uuid} files=4`;

function check(lines: string[]) {
	const dir = mkdtempSync(join(tmpdir(), "yen-strip-receipts-"));
	dirs.push(dir);
	const file = join(dir, "receipts");
	writeFileSync(file, `${lines.join("\n")}\n`);
	return spawnSync(
		"/bin/bash",
		[
			"-c",
			`source "$1"; macho_uuid() { echo ${UUID}; }; require_strip_receipts "$2/YEN.app" "$3"`,
			"fixture",
			LIBRARY,
			dir,
			file,
		],
		{ encoding: "utf8" },
	);
}

describe("the strip receipts", () => {
	test("pass with each receipt once and the app's UUID", () => {
		const r = check([ARCHIVE(UUID), ...GOOD]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(`RAN|strip-receipts|receipts=3 uuid=${UUID}`);
	});

	test("pass on an app that an earlier run stripped", () => {
		const again = GOOD.map((l) =>
			l.startsWith("RAN|strip-build-paths|")
				? "RAN|strip-build-paths|files=0 already_stripped=2"
				: l,
		).filter((l) => !l.startsWith("STRIPPED|"));
		expect(check([ARCHIVE(UUID), ...again]).status).toBe(0);
	});

	test.each([
		["the archive receipt", "RAN|archive-symbols|"],
		["the strip receipt", "RAN|strip-build-paths|"],
		["the build-path receipt", "RAN|release-build-paths|"],
	])("fail without %s", (_, prefix) => {
		const r = check(
			[ARCHIVE(UUID), ...GOOD].filter((l) => !l.startsWith(prefix)),
		);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(`${prefix.slice(4, -1)} receipt`);
	});

	test("fail on a receipt printed twice", () => {
		const r = check([ARCHIVE(UUID), ARCHIVE(UUID), ...GOOD]);
		expect(r.status).not.toBe(0);
	});

	test("fail when the archived symbols are of another build", () => {
		const r = check([ARCHIVE(OTHER), ...GOOD]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("of another build");
	});

	test("fail on a build-path receipt with a finding", () => {
		const r = check([
			ARCHIVE(UUID),
			...GOOD.map((l) => l.replace("findings=0", "findings=1")),
		]);
		expect(r.status).not.toBe(0);
	});

	test("the signing phase requires them before the first signature", () => {
		const sign = readFileSync(
			join(root, "scripts/lib/finalize-build-phases/03-sign.sh"),
			"utf8",
		);
		const call = sign.indexOf("require_strip_receipts");
		expect(call).toBeGreaterThan(sign.indexOf("if ! prepare_release_app "));
		expect(call).toBeLessThan(sign.indexOf("sign_with_retry"));
	});
});
