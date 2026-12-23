import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { xcodebuildArgs } from "../scripts/rebuild/54-tracked-build";
import { isolateVTWork, vtRequest } from "../scripts/rebuild/lib/vt-debug";

const args = [
	"--config",
	"Debug",
	"--action",
	"build",
	"--vt-release",
	"signed",
];
const link = {
	debug: "/test folder/includes",
	library: "/test folder/libYenVT.dylib",
};
test("only an explicit isolated Debug app build can request VT", () => {
	expect(vtRequest([])).toBeUndefined();
	expect(vtRequest(args)).toBe("signed");
	for (const invalid of [
		args.slice(2),
		args.slice(0, -1),
		[...args, "--vt-release", "other"],
		[...args, "--config", "ReleaseLocal"],
		[...args, "--action", "build-for-testing"],
		[...args, "--clean"],
		[...args, "--trace-tools", "other"],
		[...args, "--admit-rebuilt-engine"],
	]) {
		expect(() => vtRequest(invalid)).toThrow();
	}
});
test("VT flags never reach a candidate or test action", () => {
	for (const config of ["Release", "ReleaseLocal", "Debug"]) {
		const normal = xcodebuildArgs("/scratch", config, "build");
		expect(normal.join(" ")).not.toMatch(
			/YEN_VT_DEBUG|libYenVT|ENABLE_DEBUG_DYLIB/,
		);
		if (config !== "Debug")
			expect(() => xcodebuildArgs("/scratch", config, "build", link)).toThrow();
	}
	expect(() =>
		xcodebuildArgs("/scratch", "Debug", "build-for-testing", link),
	).toThrow();
	const debug = xcodebuildArgs("/scratch", "Debug", "build", link);
	expect(debug).toContain(
		'OTHER_LDFLAGS=$(inherited) "/test folder/libYenVT.dylib"',
	);
	expect(debug).toContain(
		'OTHER_SWIFT_FLAGS=$(inherited) -D YEN_VT_DEBUG -I "/test folder/includes"',
	);
	expect(() =>
		xcodebuildArgs("/scratch", "Debug", "build", {
			...link,
			library: "/$(OTHER)",
		}),
	).toThrow();
});
test("ordinary products cannot share a work folder with a VT build", () => {
	const root = mkdtempSync(join(tmpdir(), "yen-vt-work-"));
	try {
		const work = join(root, "debug");
		expect(() => isolateVTWork(root, true)).toThrow();
		isolateVTWork(work, true);
		expect(() => isolateVTWork(work, false)).toThrow();
		expect(() => isolateVTWork(work, true)).toThrow();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
