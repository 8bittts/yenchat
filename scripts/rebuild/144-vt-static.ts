// Link YenVT, libghostty-vt and the shader translator into one program without
// the engine tree, run it, and judge it as `54 --without-engine` judges the app.
//
// Usage: bun scripts/rebuild/144-vt-static.ts
//
// The same check must refuse the program with one of YENKit's functions in it,
// and with an engine whose functions are private, also after they are stripped.
// VT_RELEASE names a local release folder; without it the vendor cache fetches.
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { factsOf, surfaces } from "./68-linked-engines";
import { mustRun, REPO_ROOT } from "./lib/host";
import { ENGINE_MARKERS } from "./lib/linked-engines";
import { buildStatic, type StaticLink, staticFindings } from "./lib/vt-static";

const TARGET = ["-target", "arm64-apple-macosx27.0"];

function linkProbe(
	work: string,
	name: string,
	link: StaticLink,
	extra: string[] = [],
): string {
	const out = join(work, name);
	mustRun("/usr/bin/swiftc", [
		...TARGET,
		...["-swift-version", "6", "-O"],
		...["-module-cache-path", join(work, "module-cache")],
		...link.includes.flatMap((path) => ["-I", path]),
		join(work, "main.swift"),
		...link.archives,
		...extra,
		"-lc++",
		...["-Xlinker", "-dead_strip", "-o", out],
	]);
	mustRun("/usr/bin/strip", ["-S", out]);
	return out;
}

const judge = (path: string, name: string) =>
	staticFindings(factsOf(path, name, "app-main"), surfaces());

async function main() {
	assert.equal(process.argv.length, 2, "Expected no arguments");
	const work = mkdtempSync(join(tmpdir(), "yen-vt-static-"));
	try {
		const link = await buildStatic(join(work, "library"));
		writeFileSync(
			join(work, "main.swift"),
			'import YenVT\nprint("VT", try HostPane.verifyLibrary())\n',
		);
		const program = linkProbe(work, "probe", link);
		assert.deepEqual(judge(program, "probe"), []);
		const home = join(work, "home");
		mkdirSync(home);
		const said = mustRun(program, [], {
			cwd: home,
			env: { NODE_ENV: "test", HOME: home, CFFIXED_USER_HOME: home },
		});
		assert.equal(said, `VT ${link.version}\n`);
		const bytes = readFileSync(program);
		for (const path of [work, REPO_ROOT, homedir()])
			assert(!bytes.includes(path), "The program holds a build path");
		const control = (name: string, code: string) => {
			const source = join(work, `${name}.c`);
			const object = join(work, `${name}.o`);
			writeFileSync(source, code);
			mustRun("/usr/bin/clang", [...TARGET, "-c", source, "-o", object]);
			return linkProbe(work, `control-${name}`, link, [object]);
		};
		const INTERNAL = "another engine is linked: internal-framework";
		const PREPARED = "another engine is linked: prepared-module";
		const open = control(
			"open",
			"__attribute__((used)) int yen_init(void) { return 0; }\n",
		);
		assert.deepEqual(judge(open, "open"), [INTERNAL]);
		// An engine whose names are all private, first with its names and then without.
		const hidden = control(
			"hidden",
			`__attribute__((used, visibility("hidden"))) int yen_init(void) { return 0; }
__attribute__((used)) static const char *const strings[] = {${[...ENGINE_MARKERS, "libyen"].map((text) => JSON.stringify(text)).join(", ")}};
`,
		);
		assert.deepEqual(judge(hidden, "hidden"), [INTERNAL, PREPARED]);
		mustRun("/usr/bin/strip", ["-x", hidden]);
		assert.deepEqual(judge(hidden, "hidden"), [PREPARED]);
		const functions = factsOf(program, "probe", "app-main").symbols.defined;
		console.log(
			`RAN|vt-static|version=${link.version} released_functions=${[...surfaces().released].filter((name) => functions.has(name)).length} findings=0 controls=3`,
		);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

if (import.meta.main) await main();
