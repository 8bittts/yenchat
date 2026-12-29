import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	appendFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import { mustRun } from "../scripts/rebuild/lib/host";
import { libraryFindings } from "../scripts/rebuild/lib/released-library";
import type { VTPin } from "../scripts/rebuild/lib/vt-static";

// A candidate without the engine links the released libghostty-vt. The signed
// archive that its pin names is the reference for each unpacked file.

const ZIP = "ghostty-vt-9.9.9.xcframework.zip";
const SLICE = "ghostty-vt.xcframework/macos-arm64_x86_64";
let dir = "";
let release = "";
let pin: VTPin;

function put(path: string, text: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "yen-released-"));
	release = join(dir, "release");
	put(join(release, SLICE, "libghostty-vt.a"), "archive\n");
	put(join(release, SLICE, "Headers/module.modulemap"), "module GhosttyVt\n");
	put(join(release, SLICE, "Headers/ghostty/vt.h"), "int vt(void);\n");
	put(join(release, "ghostty-vt.xcframework/ios-arm64/x.a"), "other\n");
	mustRun("/usr/bin/zip", ["-qr", ZIP, "ghostty-vt.xcframework"], {
		cwd: release,
	});
	const digest = sha256(readFileSync(join(release, ZIP)));
	pin = {
		version: "9.9.9",
		publicKey: "",
		signed: { [ZIP]: { sha256: digest, signature: "" } },
		macos: { library: sha256("archive\n"), headers: "" },
	};
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the files of the released library", () => {
	test("pass as the pinned archive holds them", () => {
		expect(libraryFindings(release, pin)).toEqual([]);
	});

	test("fail by name when one is changed, missing or not in the archive", () => {
		appendFileSync(join(release, SLICE, "Headers/module.modulemap"), "x");
		rmSync(join(release, SLICE, "Headers/ghostty/vt.h"));
		put(join(release, SLICE, "extra.a"), "x");
		expect(libraryFindings(release, pin)).toEqual([
			{ path: "Headers/ghostty/vt.h", detail: "missing" },
			{ path: "Headers/module.modulemap", detail: "changed" },
			{ path: "extra.a", detail: "undeclared" },
		]);
	});

	test("fail without any unpacked file", () => {
		rmSync(join(release, SLICE), { recursive: true });
		expect(libraryFindings(release, pin).map((f) => f.detail)).toEqual([
			"missing",
			"missing",
			"missing",
		]);
	});

	test("fail when the archive is not the pinned one, whatever stands beside it", () => {
		const zip = join(release, ZIP);
		cpSync(zip, join(dir, "saved"));
		appendFileSync(zip, "x");
		expect(libraryFindings(release, pin)).toEqual([
			{ path: ZIP, detail: "changed" },
		]);
		rmSync(zip);
		expect(libraryFindings(release, pin)).toEqual([
			{ path: ZIP, detail: "missing" },
		]);
		cpSync(join(dir, "saved"), zip);
		expect(libraryFindings(release, { ...pin, signed: {} })).toEqual([
			{ path: ZIP, detail: "changed" },
		]);
	});
});
