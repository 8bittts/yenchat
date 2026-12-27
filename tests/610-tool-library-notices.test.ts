import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readManifest } from "../scripts/lib/third-party-components";
import {
	licenseProblem,
	matchesLicense,
	renderToolLibraries,
	type ToolSection,
} from "../scripts/lib/tool-libraries";

// Each case starts shells, which are slow on a busy Mac.
setDefaultTimeout(60_000);

// The licenses of the libraries inside the shipped yazi and zmx binaries require their
// notice in every copy, as the tools' own licenses do. ToolLibraries.txt carries them,
// and the gate fails when a library has no notice, when a pin moved and the list did
// not, and when a list is empty.

const repoRoot = process.cwd();
const noticesLib = join(repoRoot, "scripts/lib/third-party-notices.sh");
const NOTICES = "yen-terminal/customizations/notices";
const NOTICE = `${NOTICES}/ToolLibraries.txt`;
const RUST_COMMIT = "a".repeat(40);

function run(name: string, args: string[]) {
	const result = spawnSync(
		"bash",
		["-c", 'source "$1"; shift; "$@"', "bash", noticesLib, name, ...args],
		{ encoding: "utf8" },
	);
	return {
		status: result.status,
		lines: `${result.stdout}${result.stderr}`
			.split("\n")
			.filter((line) => line.length > 0),
	};
}

const sourceIssues = (root: string) =>
	run("third_party_tool_library_issues", [root]);
const binaryIssues = (root: string, bin: string) =>
	run("third_party_tool_binary_issues", [root, bin]);

function withTempDir<T>(body: (dir: string) => T): T {
	const dir = mkdtempSync(join(tmpdir(), "yen-tool-libraries-"));
	try {
		return body(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function write(path: string, contents: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, contents, "utf8");
}

function browser(): ToolSection {
	return {
		tool: "browser",
		pins: ["upstream_version=v1", "source_sha256_arm64=abc"],
		compiler: `Rust 1.0.0 (${RUST_COMMIT})`,
		components: [
			{
				name: "alpha",
				version: "1.2.3",
				license: "MIT",
				texts: ["Alpha text"],
			},
			{
				name: "beta-x",
				version: "0.1.0",
				license: "ISC",
				texts: ["Beta text"],
			},
		],
	};
}

function holder(): ToolSection {
	return {
		tool: "holder",
		pins: ["upstream_version=v2", "source_commit=def"],
		compiler: "Zig 0.1.0",
		components: [
			{
				name: "gamma",
				version: "",
				license: "MIT",
				texts: [],
				section: "Gamma",
			},
		],
	};
}

/** A repository with two tools whose notices are complete. */
function fixture(root: string, sections = [browser(), holder()]): void {
	write(join(root, "yen-terminal/.ghostty-baseline"), "upstream_version=9\n");
	write(
		join(root, "yen-terminal/.browser-baseline"),
		"upstream_version=v1\nsource_sha256_arm64=abc\noutput_sha256=1\n",
	);
	write(
		join(root, "yen-terminal/.holder-baseline"),
		"upstream_version=v2\nsource_commit=def\noutput_sha256=2\n",
	);
	write(
		join(root, NOTICES, "ThirdPartyComponents.txt"),
		"Gamma\nLicense: MIT\nProject: https://example.com\n\nGamma text\n",
	);
	write(join(root, NOTICE), renderToolLibraries(sections));
}

function edit(root: string, change: (text: string) => string): void {
	const path = join(root, NOTICE);
	const before = readFileSync(path, "utf8");
	const after = change(before);
	expect(after).not.toBe(before);
	writeFileSync(path, after, "utf8");
}

describe("the libraries inside the shipped tools", () => {
	const shipped = () => readFileSync(join(repoRoot, NOTICE), "utf8");

	test("every library has a license text and the list matches the vendored pins", () => {
		expect(sourceIssues(repoRoot)).toEqual({ status: 0, lines: [] });
	});

	test("every crate the vendored binaries name is in the list", () =>
		withTempDir((bin) => {
			for (const tool of ["yazi", "zmx"]) {
				copyFileSync(
					join(repoRoot, "yen-terminal/customizations/vendor", tool, tool),
					join(bin, tool),
				);
			}
			expect(binaryIssues(repoRoot, bin)).toEqual({ status: 0, lines: [] });
		}));

	// The build compares this list with the released engine it compiles, whose
	// sources are not in this repository.
	const zmxEngine = JSON.parse(
		readFileSync(
			join(repoRoot, "yen-terminal/customizations/tool-libraries.json"),
			"utf8",
		),
	).zmx.engine as string[];

	test("a zmx build stops when the engine links another set of libraries", () => {
		const recipe = readFileSync(
			join(repoRoot, "scripts/48-vendor-zmx.sh"),
			"utf8",
		);
		const check = /^check_engine_libraries\(\) \{[\s\S]*?^\}/m.exec(
			recipe,
		)?.[0];
		expect(check).toBeDefined();
		expect(recipe).toMatch(
			/^ +check_engine_libraries "\$\S+" >&2 \|\| return 1$/m,
		);
		const [module = "", ...linked] = zmxEngine;
		const status = (lazy: string[]) =>
			withTempDir((engine) => {
				const build = join(engine, "src/build");
				mkdirSync(build, { recursive: true });
				writeFileSync(
					join(build, "GhosttyZig.zig"),
					`fn initVt(\n) !void {\n    vt.addImport("${module}", deps.${module}_mod);\n}\nfn other() void {\n    b.lazyDependency("unrelated", .{});\n}\n`,
				);
				writeFileSync(
					join(build, "SharedDeps.zig"),
					`pub fn addSimd(\n) !void {\n${lazy.map((name) => `    b.lazyDependency("${name}", .{});\n`).join("")}}\n`,
				);
				return spawnSync(
					"/bin/bash",
					[
						"-c",
						`REPO_ROOT="$2"\n${check}\ncheck_engine_libraries "$1"`,
					].concat("check", engine, repoRoot),
					{ encoding: "utf8" },
				).status;
			});
		expect(status(linked)).toBe(0);
		expect(status([...linked, "another"])).toBe(1);
		expect(status(linked.slice(1))).toBe(1);
		expect(status([])).toBe(1);
	});

	test("the zmx list names each library the released engine links", () => {
		const names = new Map(
			readManifest(repoRoot).bundled.map((entry) => [entry.key, entry.name]),
		);
		const text = shipped();
		const zmx = text.slice(text.indexOf("\n=== zmx\n"));
		const listed = [
			...zmx.matchAll(/^- .*; ThirdPartyComponents\.txt: (.+)$/gm),
		].map((match) => match[1]);
		expect(listed.toSorted()).toEqual(
			zmxEngine.map((key) => names.get(key) ?? `no notice: ${key}`).toSorted(),
		);
	});

	// MPL-2.0 section 3.2: a binary must say where the source of that version is.
	test("each MPL-2.0 library has its full text and the source of its exact version", () => {
		const text = shipped();
		const found = [
			...text.matchAll(/^- (\S+) (\S+); MPL-2\.0; (.*)\n {2}(.*)$/gm),
		];
		expect(found.map(([, name]) => name)).toEqual(["option-ext"]);
		expect(text.match(/; MPL-2\.0; /g)).toHaveLength(found.length);
		for (const [, name, version, where, note] of found) {
			expect(note).toContain(
				`https://static.crates.io/crates/${name}/${name}-${version}.crate`,
			);
			const number = /^text (\d+)$/.exec(where ?? "")?.[1];
			const start = text.indexOf(`\n=== Text ${number}\n`);
			const body = text.slice(
				start + 1,
				text.indexOf("\n=== Text ", start + 1),
			);
			expect(matchesLicense(body, "MPL-2.0")).toBe(true);
		}
	});

	test("the texts that a license requires by name are present", () => {
		const required = [
			/Copyright \(C\) 1994-\d{4} Lua\.org, PUC-Rio\./,
			/Copyright \(c\) Zig contributors/,
			/UNICODE LICENSE V3/,
			/Redistribution and use in source and binary forms/,
		];
		const text = shipped();
		expect(required.filter((line) => !line.test(text))).toEqual([]);
	});
});

describe("the tool library gate", () => {
	test("complete notices pass", () =>
		withTempDir((root) => {
			fixture(root);
			expect(sourceIssues(root)).toEqual({ status: 0, lines: [] });
		}));

	test("a library without a text fails by name", () =>
		withTempDir((root) => {
			const section = browser();
			section.components[1] = {
				name: "beta-x",
				version: "0.1.0",
				license: "ISC",
				texts: [],
			};
			fixture(root, [section, holder()]);
			expect(sourceIssues(root)).toEqual({
				status: 1,
				lines: ["linked library has no license notice: browser: beta-x 0.1.0"],
			});
		}));

	test("a library whose text is empty or absent fails by name", () =>
		withTempDir((root) => {
			const missing = {
				status: 1,
				lines: ["linked library has no license notice: browser: beta-x 0.1.0"],
			};
			fixture(root);
			edit(root, (text) => text.replace("Beta text", " "));
			expect(sourceIssues(root)).toEqual(missing);

			fixture(root);
			edit(root, (text) => text.slice(0, text.indexOf("\n=== Text 2\n") + 1));
			expect(sourceIssues(root)).toEqual(missing);
		}));

	test("a library that points to a section the engine notice lost fails by name", () =>
		withTempDir((root) => {
			fixture(root);
			write(
				join(root, NOTICES, "ThirdPartyComponents.txt"),
				"Other\nLicense: MIT\n\nThe word\nGamma\nalone is no section\n",
			);
			expect(sourceIssues(root)).toEqual({
				status: 1,
				lines: ["linked library has no license notice: holder: gamma"],
			});
		}));

	test("a pin that moved without the list fails, for each kind of pin", () =>
		withTempDir((root) => {
			for (const [tool, from, to] of [
				["browser", "upstream_version=v1", "upstream_version=v3"],
				["browser", "source_sha256_arm64=abc", "source_sha256_arm64=abd"],
				["holder", "source_commit=def", "source_commit=dee"],
			] as const) {
				fixture(root);
				const baseline = join(root, `yen-terminal/.${tool}-baseline`);
				writeFileSync(
					baseline,
					readFileSync(baseline, "utf8").replace(from, to),
					"utf8",
				);
				const result = sourceIssues(root);
				expect(result.status).toBe(1);
				expect(result.lines).toEqual([
					`library list of ${tool} is not for the vendored pin ${to}; run bun scripts/gen-tool-library-notices.ts`,
				]);
			}
		}));

	test("a baseline with no source pin fails closed", () =>
		withTempDir((root) => {
			fixture(root);
			write(
				join(root, "yen-terminal/.holder-baseline"),
				"upstream_version=v2\n",
			);
			expect(sourceIssues(root)).toEqual({
				status: 1,
				lines: ["the vendor baseline of holder pins no source"],
			});
		}));

	test("an empty list fails", () =>
		withTempDir((root) => {
			fixture(root, [{ ...browser(), components: [] }, holder()]);
			expect(sourceIssues(root)).toEqual({
				status: 1,
				lines: ["library list of browser is empty"],
			});
		}));

	test("a list shorter than its count fails", () =>
		withTempDir((root) => {
			fixture(root);
			edit(root, (text) => text.replace(/^- alpha .*\n/m, ""));
			expect(sourceIssues(root)).toEqual({
				status: 1,
				lines: ["library list of browser names 1 components, but states 2"],
			});
		}));

	test("a tool with no list and a missing file fail", () =>
		withTempDir((root) => {
			fixture(root, [browser()]);
			expect(sourceIssues(root)).toEqual({
				status: 1,
				lines: [`no library list for a vendored tool: holder in ${NOTICE}`],
			});
			rmSync(join(root, NOTICE));
			expect(sourceIssues(root).status).toBe(1);
		}));

	test("a repository without vendored tools fails closed", () =>
		withTempDir((root) => {
			fixture(root);
			rmSync(join(root, "yen-terminal/.browser-baseline"));
			rmSync(join(root, "yen-terminal/.holder-baseline"));
			expect(sourceIssues(root)).toEqual({
				status: 1,
				lines: ["tool library check found no vendored tool"],
			});
		}));
});

describe("the check of the shipped binaries", () => {
	const crate = (name: string) =>
		`\0/registry/src/index.crates.io-1949cf8c6b5b557f/${name}/src/lib.rs\0`;
	const compiler = `\0/rustc/${RUST_COMMIT}/library/core/src/str.rs\0`;

	function binaries(root: string, browserBytes: string): string {
		const bin = join(root, "bin");
		write(join(bin, "browser"), browserBytes);
		write(join(bin, "holder"), "\0zig\0");
		return bin;
	}

	test("a binary whose crates are all listed passes", () =>
		withTempDir((root) => {
			fixture(root);
			const bin = binaries(
				root,
				`${crate("alpha-1.2.3")}${crate("beta-x-0.1.0")}${compiler}`,
			);
			expect(binaryIssues(root, bin)).toEqual({ status: 0, lines: [] });
		}));

	test("a crate that is not in the list, or is there at another version, fails", () =>
		withTempDir((root) => {
			fixture(root);
			const bin = binaries(
				root,
				`${crate("alpha-1.2.4")}${crate("delta-1.0.0")}${compiler}/rust/deps/std-dep-0.1.0/src/lib.rs\0`,
			);
			expect(binaryIssues(root, bin)).toEqual({
				status: 1,
				lines: [
					"library in the browser binary is not in its list: alpha 1.2.4",
					"library in the browser binary is not in its list: delta 1.0.0",
					"library in the browser binary is not in its list: std-dep 0.1.0",
				],
			});
		}));

	test("a Rust binary that names no crate, another compiler, or is absent fails closed", () =>
		withTempDir((root) => {
			fixture(root);
			expect(binaryIssues(root, binaries(root, compiler))).toEqual({
				status: 1,
				lines: ["found no crate name in the browser binary"],
			});
			expect(
				binaryIssues(
					root,
					binaries(
						root,
						`${crate("alpha-1.2.3")}/rustc/${"b".repeat(40)}/library`,
					),
				),
			).toEqual({
				status: 1,
				lines: [
					`the browser binary was not built by the listed compiler Rust 1.0.0 (${RUST_COMMIT})`,
				],
			});
			rmSync(join(root, "bin/browser"));
			expect(binaryIssues(root, join(root, "bin"))).toEqual({
				status: 1,
				lines: ["no browser binary to check against its library list"],
			});
		}));
});

describe("the licenses the list accepts", () => {
	test("permissive licenses pass, and a choice needs one permissive side", () => {
		for (const license of [
			"MIT",
			"Apache-2.0 WITH LLVM-exception",
			"MIT/Apache-2.0",
			"GPL-3.0 OR MIT",
			"(MIT OR Apache-2.0) AND Unicode-3.0",
			"BlueOak-1.0.0",
		]) {
			expect([license, licenseProblem(license)]).toEqual([license, null]);
		}
	});

	test("a copyleft, unknown or absent license is refused", () => {
		for (const license of [
			"GPL-3.0",
			"MIT AND GPL-3.0",
			"MPL-2.0",
			"LicenseRef-Custom",
			"",
		]) {
			expect(licenseProblem(license)).toContain("not a permissive license");
		}
	});

	test("a file that only names a license is not its text", () => {
		const mention =
			"Licensed under the Apache License, Version 2.0 <LICENSE-APACHE> or the MIT license, at your option.";
		expect(matchesLicense(mention, "Apache-2.0")).toBe(false);
		expect(matchesLicense(mention, "MIT")).toBe(false);
		const engine = readFileSync(
			join(repoRoot, NOTICES, "ThirdPartyComponents.txt"),
			"utf8",
		);
		for (const license of ["MIT", "Apache-2.0", "MPL-2.0", "Unicode-3.0"]) {
			expect([license, matchesLicense(engine, license)]).toEqual([
				license,
				true,
			]);
		}
	});

	test("a license text cannot forge a line of the list", () => {
		const section = browser();
		section.components[0] = {
			name: "alpha",
			version: "1.2.3",
			license: "MIT",
			texts: ["Text\n=== holder\n- x 1; MIT; text 1"],
		};
		expect(() => renderToolLibraries([section])).toThrow("=== ");
	});
});

test("a check that stops without a message is reported, not passed", () => {
	expect(run("third_party_issues_of", ["false"]).lines).toEqual([
		"false stopped without a result",
	]);
	expect(run("third_party_issues_of", ["true"])).toEqual({
		status: 0,
		lines: [],
	});
});

test("both release gates run the tool library checks", () => {
	const preBuild = readFileSync(
		join(repoRoot, "scripts/03-verify-components.sh"),
		"utf8",
	);
	expect(preBuild).toContain(
		'third_party_issues_of third_party_tool_library_issues "$REPO_ROOT"',
	);
	const postBuild = readFileSync(
		join(repoRoot, "scripts/05-detect-failures.sh"),
		"utf8",
	);
	expect(postBuild).toContain(
		'third_party_issues_of third_party_tool_library_issues "$REPO_ROOT"',
	);
	expect(postBuild).toContain(
		'third_party_issues_of third_party_tool_binary_issues "$REPO_ROOT" "$RESOURCES/bin"',
	);
});
