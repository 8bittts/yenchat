import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addOwnExecutables } from "./fixtures/own-executables";

// A scan starts several programs for each file and each finding, which takes
// seconds on a busy Mac.
setDefaultTimeout(120_000);

const SCANNER = join(
	import.meta.dir,
	"../scripts/13-scan-artifact-fingerprints.sh",
);
const scratch = mkdtempSync(join(tmpdir(), "yen-fingerprint-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function scan(args: string[], jobs = 6, env: Record<string, string> = {}) {
	const r = spawnSync("/bin/bash", [SCANNER, ...args], {
		encoding: "utf8",
		env: {
			...process.env,
			YEN_FINGERPRINT_SCAN_JOBS: String(jobs),
			...env,
		},
	});
	return {
		out: r.stdout,
		status: r.status,
		/** Each finding as "<category> <path>", without its line number and text. */
		findings: r.stdout
			.split("\n")
			.filter((line) => line.startsWith("  ! "))
			.map((line) => {
				const [category, place = ""] = line.slice(4).split("|");
				return `${category} ${place.replace(/^app:/, "").replace(/:\d+$/, "")}`;
			}),
	};
}

/** A YEN.app with its executables and two text files, and `files` on top. */
function makeApp(
	name: string,
	files: Record<string, string>,
	appText?: string,
): string {
	const app = join(scratch, name, "YEN.app");
	addOwnExecutables(app, appText);
	const all = {
		"Contents/Info.plist": "<plist/>",
		"Contents/Resources/yen/shell-integration/bash/yen.bash": "# bash",
		...files,
	};
	for (const [path, text] of Object.entries(all)) {
		mkdirSync(dirname(join(app, path)), { recursive: true });
		writeFileSync(join(app, path), text);
	}
	return app;
}

describe("artifact fingerprint scanner", () => {
	test("only the main app may carry the reviewed VT type and reply strings", () => {
		const app = makeApp("vt-types", {}, "GhosttyString");
		expect(scan(["--app", app]).status).toBe(0);
		const reply = makeApp("vt-reply", {}, "libghostty");
		expect(scan(["--app", reply]).status).toBe(0);
		const wrong = makeApp("vt-extra", {}, "GhosttyString changed");
		expect(scan(["--app", wrong]).status).toBe(2);
		copyFileSync(
			join(app, "Contents/MacOS/yen"),
			join(reply, "Contents/Resources/bin/yen-pdfthumb"),
		);
		expect(scan(["--app", reply]).findings).toContain(
			"binary:ghostty Contents/Resources/bin/yen-pdfthumb",
		);
	});

	test("the app may carry each reviewed type and file name, and no longer or other one", () => {
		const names = [
			...["KittyImageFormat", "OptimizeMode", "SelectionAdjust", "MouseAction"],
			...["Style", "RowData", "PointCoordinate", "TerminalCompressionResult"],
			...["TerminalMemoryUsage", "StyleColor", "StyleColorValue", "Cell"],
		].map((name) => `Ghostty${name}`);
		const reviewed = [...names, "YEN/Ghostty.App.swift"];
		const others = ["GhosttyStyles", "GhosttyRow", "YEN/Ghostty.Config.swift"];
		const text = (list: string[]) => list.join("\n");
		const good = scan(["--app", makeApp("types", {}, text(reviewed))]);
		expect(good.out).toContain(`allowlisted=${reviewed.length} remaining=0`);
		expect(good.status).toBe(0);
		const bad = scan(["--app", makeApp("others", {}, text(others))]);
		expect(bad.out).toContain(`allowlisted=0 remaining=${others.length}`);
		expect(bad.status).toBe(2);
	});

	test("the app may carry the library's own type table, and no other text around the name", () => {
		const table = (version: string, types: string) =>
			`{"schema":1,"abi":{"target":"aarch64","os":"macos","environment":"none","pointer_size":8,"usize_size":8,"max_alignment":8,"endian":"little"},"library_version":"${version}","commit":null,"dirty":null,"types":{${types}}}`;
		const types = '"GhosttyAllocator":{"kind":"struct","size":16,"align":8}';
		for (const version of ["1.1.0", "1.12.3"]) {
			const app = makeApp(`table-${version}`, {}, table(version, types));
			const good = scan(["--app", app]);
			expect(good.out).toContain("allowlisted=1 remaining=0");
			expect(good.status).toBe(0);
		}
		const others = [
			table("Ghostty", types),
			table("1.1.0", '"Terminal":"Ghostty"'),
			`Ghostty ${table("1.1.0", types)}`,
		].join("\n");
		const bad = scan(["--app", makeApp("other-tables", {}, others)]);
		expect(bad.out).toContain("allowlisted=0 remaining=3");
		expect(bad.status).toBe(2);
	});

	test("zmx may carry the released engine's exact version reply, and no other use of the name", () => {
		const scanWith = (text: string, tool: string) => {
			const name = `${tool}-${text.replaceAll(/\W/g, "-")}`;
			const app = makeApp(name, {});
			const donor = makeApp(`${name}-donor`, {}, text);
			copyFileSync(
				join(donor, "Contents/MacOS/yen"),
				join(app, "Contents/Resources/bin", tool),
			);
			return scan(["--app", app]);
		};
		const reply = scanWith("libghostty", "zmx");
		expect(reply.findings).toEqual([]);
		expect(reply.status).toBe(0);
		for (const [text, tool] of [
			["libghostty-vt", "zmx"],
			["my libghostty", "zmx"],
			["ghostty 1.3.2", "zmx"],
			["libghostty", "zmx-old"],
		] as const) {
			const other = scanWith(text, tool);
			expect(other.findings, `${text} in ${tool}`).toEqual([
				`binary:ghostty Contents/Resources/bin/${tool}`,
			]);
			expect(other.status).toBe(2);
		}
	});

	test("the theme allowance cannot cover bindings without API symbols", () => {
		const unknown = makeApp("missing-api", {}, "ghostty_terminal_new");
		const result = scan(["--app", unknown]);
		expect(result.status).toBe(2);
		expect(result.findings).toContain("binary:ghostty Contents/MacOS/yen");
		const theme = makeApp("theme", {}, "Ghostty Default Style Dark");
		expect(scan(["--app", theme]).status).toBe(0);
	});

	test("the release rejects unstripped VT names even with a reviewed section string", () => {
		const app = makeApp("vt-symbols", {});
		const exe = join(app, "Contents/MacOS/yen");
		function compile(name: string, text: string) {
			const built = spawnSync(
				"/usr/bin/clang",
				["-arch", "arm64", "-xc", "-", "-o", exe],
				{
					encoding: "utf8",
					input: `#include <stdio.h>\nint ${name}(void){return puts("${text}");}\nint main(void){return ${name}();}\n`,
				},
			);
			expect(built.status, built.stderr).toBe(0);
		}
		compile("ghostty_one", "YEN");
		const denied = scan(["--app", app]);
		expect(denied.status).toBe(2);
		expect(denied.findings).toContain("symbols:ghostty Contents/MacOS/yen");
		const review = () => scan(["--app", app]);
		const other = makeApp("vt-helper", {});
		copyFileSync(exe, join(other, "Contents/Resources/bin/yen-pdfthumb"));
		const helper = scan(["--app", other]);
		expect(helper.status).toBe(2);
		expect(helper.findings).toContain(
			"symbols:ghostty Contents/Resources/bin/yen-pdfthumb",
		);
		compile("ghostty_two", "GhosttyString");
		expect(review().findings).toContain("symbols:ghostty Contents/MacOS/yen");
		compile("ghostty_one", "ghostty_other");
		expect(review().findings).toContain("symbols:ghostty Contents/MacOS/yen");
	});

	test("an app that names only YEN passes, also without a code signature", () => {
		const app = makeApp(
			"clean",
			{},
			"https://github.com/8bittts/yenchat/commit/abcd1234 .yen-zig-global-cache/p/cache",
		);
		const r = scan(["--app", app]);
		expect(r.findings).toEqual([]);
		expect(r.out).toContain("remaining=0 scanned=5 mode=enforce");
		expect(r.status).toBe(0);
	});

	test("a residue is found in every kind of file, at any worker count", () => {
		const url = "https://github.com/ghostty-org/ghostty/commit/extra";
		const app = makeApp(
			"residue",
			{
				"Contents/Resources/bin/yen": `#!/bin/bash\necho com.mitchellh.ghostty\n`,
				"Contents/Resources/lib/init.sh": "# About Ghostty",
				"Contents/Resources/yen/shell-integration/bash/ghostty.bash": "# bash",
				"Contents/Resources/yen/themes/GHOSTTY Dark": "# theme",
				"Contents/_CodeSignature/CodeResources": "<key>ghostty.bash</key>",
			},
			`xterm-ghostty ReleaseLocal .zig-global-cache/o`,
		);
		const helper = join(app, "Contents/Frameworks/Helper");
		mkdirSync(dirname(helper));
		const clang = spawnSync("clang", ["-o", helper, "-x", "c", "-"], {
			encoding: "utf8",
			input: `#include <stdio.h>\nint main(void) { return puts("${url}"); }\n`,
		});
		expect(clang.stderr).toBe("");

		const strict = scan(["--app", app]);
		expect(strict.status).toBe(2);
		expect([...new Set(strict.findings)].sort()).toEqual([
			"binary:com_mitchellh_ghostty Contents/Resources/bin/yen",
			"binary:ghostty Contents/Frameworks/Helper",
			"binary:ghostty Contents/MacOS/yen",
			"binary:ghostty Contents/Resources/bin/yen",
			"binary:ghostty_upstream_url Contents/Frameworks/Helper",
			"binary:release_local Contents/MacOS/yen",
			"binary:zig_global_cache Contents/MacOS/yen",
			"codesig:ghostty _CodeSignature/CodeResources",
			"path:ghostty Contents/Resources/yen/shell-integration/bash/ghostty.bash",
			"path:ghostty Contents/Resources/yen/themes/GHOSTTY Dark",
			"text:ghostty Contents/Resources/lib/init.sh",
		]);

		const none = join(scratch, "no-allowlist.txt");
		writeFileSync(none, "");
		const all = scan(
			["--app", app, "--gate-mode", "report", "--allowlist", none],
			1,
		);
		expect(all.status).toBe(0);
		expect(all.findings).toEqual(strict.findings);
	});

	test("the allowlist takes as many programs for many findings as for a few", () => {
		const bin = join(scratch, "counting-bin");
		const calls = join(scratch, "grep-calls");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "grep"),
			`#!/bin/sh\necho >> "${calls}"\nexec /usr/bin/grep "$@"\n`,
			{ mode: 0o755 },
		);
		const greps = (count: number) => {
			const app = makeApp(
				`findings-${count}`,
				Object.fromEntries(
					Array.from({ length: count }, (_, i) => [
						`Contents/Resources/ghostty-${i}`,
						"# text",
					]),
				),
			);
			writeFileSync(calls, "");
			const { status, findings } = scan(["--app", app], 6, {
				PATH: `${bin}:${process.env.PATH}`,
			});
			expect(status).toBe(2);
			expect(findings).toHaveLength(count);
			return readFileSync(calls, "utf8").length;
		};
		const few = greps(2);
		expect(few).toBeGreaterThan(0);
		expect(greps(30)).toBe(few);
	});

	test("an allowlist rule that cannot be read allows nothing", () => {
		const app = makeApp("bad-rule", {}, "Ghostty Default Style Dark");
		const rules = join(scratch, "bad-rules.txt");
		for (const [text, status] of [
			["# a comment\n\n^binary:ghostty\\|\n", 0],
			["^binary:ghostty\\|\n(\n", 2],
			["# a comment\n\n", 2],
		] as const) {
			writeFileSync(rules, text);
			const result = scan(["--app", app, "--allowlist", rules]);
			expect(result.status, text).toBe(status);
			expect(result.findings, text).toEqual(
				status ? ["binary:ghostty Contents/MacOS/yen"] : [],
			);
		}
	});

	test("the code signature's file list is read, unless --skip-codesig says no", () => {
		const app = makeApp("signature", {
			"Contents/_CodeSignature/CodeResources": "<key>ghostty.bash</key>",
		});
		const read = scan(["--app", app]);
		expect(read.findings).toEqual([
			"codesig:ghostty _CodeSignature/CodeResources",
		]);
		expect(read.status).toBe(2);
		const skipped = scan(["--app", app, "--skip-codesig"]);
		expect(skipped.out).toContain("Code-signature scan: off");
		expect(skipped.out).toContain("remaining=0");
		expect(skipped.status).toBe(0);
	});

	test("a file that cannot be read fails the scan", () => {
		const path = "Contents/Resources/lib/init.sh";
		const app = makeApp("unreadable", { [path]: "# YEN" });
		chmodSync(join(app, path), 0o000);
		const r = scan(["--app", app]);
		expect(r.findings).toEqual(["text:scan_error app"]);
		expect(r.status).toBe(2);
	});

	test("an app with nothing to scan fails the scan", () => {
		const app = join(scratch, "empty/YEN.app");
		mkdirSync(join(app, "Contents/Resources"), { recursive: true });
		writeFileSync(join(app, "Contents/Resources/readme.txt"), "hi");
		const r = scan(["--app", app]);
		expect(r.out).toContain("scanned=0");
		expect(r.out).toContain("ZERO payloads");
		expect(r.status).not.toBe(0);
	});

	test("off mode says that nothing was scanned", () => {
		const r = scan(["--gate-mode", "off"]);
		expect(r.out).toContain("Result: skipped");
		expect(r.out).toContain("result=DISABLED");
		expect(r.status).toBe(0);
	});
});
