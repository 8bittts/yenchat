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
import {
	libraryFindings,
	libraryRecord,
} from "../scripts/rebuild/lib/released-library";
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

describe.skipIf(process.platform !== "darwin")(
	"the receipt's facts of the library",
	() => {
		/** An app whose executable holds these functions. */
		function app(...functions: string[]): string {
			const bundle = join(dir, "YEN.app");
			const source = join(dir, "app.c");
			const code = [...functions, "main"].map(
				(f) => `int ${f}(void) { return 0; }`,
			);
			put(source, `${code.join("\n")}\n`);
			mkdirSync(join(bundle, "Contents/MacOS"), { recursive: true });
			mustRun("/usr/bin/clang", [
				...["-target", "arm64-apple-macosx27.0", source],
				...["-o", join(bundle, "Contents/MacOS/yen")],
			]);
			return bundle;
		}
		const RELEASED = "ghostty_terminal_new";

		test("are read from the files that the build linked and from the app", () => {
			expect(libraryRecord(app(RELEASED), release, pin)).toEqual({
				version: "9.9.9",
				archive: sha256("archive\n"),
				engines: ["release-static"],
				findings: [],
			});
		});

		test("name each reason to refuse the app", () => {
			appendFileSync(join(release, SLICE, "libghostty-vt.a"), "x");
			const facts = libraryRecord(app(RELEASED, "yen_init"), release, pin);
			expect(facts.archive).toBe(sha256("archive\nx"));
			expect(facts.engines).toEqual(["internal-framework", "release-static"]);
			expect(facts.findings).toEqual([
				"changed libghostty-vt.a",
				"another engine is linked: internal-framework",
			]);
		});

		test("need the unpacked library", () => {
			const bundle = app(RELEASED);
			rmSync(join(release, SLICE), { recursive: true });
			expect(() => libraryRecord(bundle, release, pin)).toThrow(
				"the build kept no released library",
			);
		});
	},
);
