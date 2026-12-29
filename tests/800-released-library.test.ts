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
import { hostArgs } from "../scripts/rebuild/87-candidate-audit";
import {
	libraryAuditFindings,
	linkedLibrary,
	releasedHeaderControl,
	releasedPin,
} from "../scripts/rebuild/lib/candidate-root-audit";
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

describe("the audit of a root without the engine", () => {
	const WORK = "host/vt/release";
	const DESCRIPTION = "host/dd/x.xcbuilddata";
	const audit = () => libraryAuditFindings(dir, DESCRIPTION, pin);
	const linked = (...archives: string[]) =>
		put(
			join(dir, DESCRIPTION, "manifest.json"),
			JSON.stringify({
				commands: {
					link: {
						args: [
							...["clang", ...archives, "-lc++"],
							...["-o", "/r/YEN.app/Contents/MacOS/yen"],
						],
					},
				},
			}),
		);
	const at = (path: string) => join(dir, WORK, SLICE, path);
	beforeEach(() => {
		mkdirSync(join(dir, "host/vt"), { recursive: true });
		cpSync(release, join(dir, WORK), { recursive: true });
		put(join(dir, "host/vt/libYenVT.a"), "panes\n");
		linked(join(dir, "host/vt/libYenVT.a"), at("libghostty-vt.a"));
	});

	test("passes when the app links the pinned archive and compiles against its headers", () => {
		expect(audit()).toEqual([]);
		expect(linkedLibrary(dir, DESCRIPTION)).toEqual({
			path: `${WORK}/${SLICE}/libghostty-vt.a`,
			sha256: pin.macos.library,
		});
	});

	test("reads from the root's record whether it holds an engine", () => {
		const name = (record: object) =>
			put(join(dir, "root.json"), JSON.stringify(record));
		put(join(dir, "src/yen-vt/vt-inputs.json"), JSON.stringify(pin));
		name({ engine: null, library: { version: "9.9.9" } });
		expect(releasedPin(dir)).toEqual(pin);
		name({ engine: { files: [] } });
		expect(releasedPin(dir)).toBeNull();
		for (const record of [{}, { engine: { files: [] }, library: {} }]) {
			name(record);
			expect(() => releasedPin(dir)).toThrow("must name either");
		}
	});

	test("the setting control builds as the root did", () => {
		const work = join(dir, "host");
		put(join(dir, "src/yen-vt/vt-inputs.json"), JSON.stringify(pin));
		put(join(dir, "root.json"), '{"engine":null,"library":{}}');
		const args = hostArgs(dir, work);
		expect(args[args.indexOf("-project") + 1]).toBe(`${work}/YEN.xcodeproj`);
		expect(args.at(-1)).toBe("build");
		const flags = args.find((arg) => arg.startsWith("OTHER_LDFLAGS=")) ?? "";
		expect([...flags.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual([
			`${work}/vt/libYenVT.a`,
			at("libghostty-vt.a"),
			`${dir}/src/yen-vt/YenShader.xcframework/macos-arm64/libYenShader.a`,
		]);
		put(join(dir, "root.json"), '{"engine":{}}');
		const engine = hostArgs(dir, work);
		expect(engine[engine.indexOf("-project") + 1]).toBe(
			`${dir}/src/yen-app/YEN.xcodeproj`,
		);
		expect(engine.join(" ")).not.toContain("OTHER_LDFLAGS");
	});

	test("the header control fails for its reason alone and is undone", () => {
		const control = releasedHeaderControl(dir);
		control.apply();
		expect(audit()).toEqual([
			{
				reason: "foreign-header",
				where: `${WORK}/${SLICE}/Headers/ghostty/vt.h`,
				detail: "changed: not the file of the pinned release",
			},
		]);
		control.undo();
		expect(audit()).toEqual([]);
	});

	test("fails on another library, a link without it and an engine tree", () => {
		appendFileSync(at("libghostty-vt.a"), "x");
		mkdirSync(join(dir, "src/yen-terminal/ghostty"), { recursive: true });
		expect(audit().map((f) => [f.reason, f.where])).toEqual([
			["foreign-library", `${WORK}/${SLICE}/libghostty-vt.a`],
			["foreign-library", `${WORK}/${SLICE}/libghostty-vt.a`],
			["foreign-library", "src/yen-terminal/ghostty"],
		]);
		cpSync(join(release, SLICE), join(dir, WORK, SLICE), { recursive: true });
		rmSync(join(dir, "src"), { recursive: true });
		linked(join(dir, "host/vt/libYenVT.a"));
		expect(audit()).toEqual([
			{
				reason: "foreign-library",
				where: "host/dd/Build/Products/ReleaseLocal/YEN.app/Contents/MacOS/yen",
				detail: "the link names no released library",
			},
		]);
	});
});
