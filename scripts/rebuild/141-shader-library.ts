// Builds the custom shader translator, glslang and SPIRV-Cross behind one C function,
// into yen-vt/YenShader.xcframework from the sources that yen-vt/shader-inputs.json pins.
//
// bun scripts/rebuild/141-shader-library.ts            build it, or check the one that is there
// bun scripts/rebuild/141-shader-library.ts --record   build twice, compare, and write the pins

import assert from "node:assert/strict";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import { mustRun } from "./lib/host";
import {
	leaks,
	provideShaderFramework,
	readShaderPins,
	type ShaderPins,
	shaderFramework,
	shaderLibrary,
	shaderPinPath,
	shaderSlice,
	translator,
	translatorHashes,
} from "./lib/shader-library";

// The headers sit in a folder named for the module, because SwiftPM copies the headers of every
// framework into one folder and GhosttyVt already has a module map at the top of it.
const target = ["-target", "arm64-apple-macosx27.0"];
// The files of Ghostty's pkg/glslang/build.zig and pkg/spirv-cross/build.zig.
const files = {
	glslang: [
		..."CodeGen Link".split(" ").map((n) => `glslang/GenericCodeGen/${n}`),
		..."glslang_tab attribute Constant iomapper InfoSink Initialize IntermTraverse Intermediate ParseContextBase ParseHelper PoolAlloc RemoveTree Scan ShaderLang SpirvIntrinsics SymbolTable Versions intermOut limits linkValidate parseConst reflection propagateNoContraction preprocessor/Pp preprocessor/PpAtom preprocessor/PpContext preprocessor/PpScanner preprocessor/PpTokens"
			.split(" ")
			.map((n) => `glslang/MachineIndependent/${n}`),
		"glslang/CInterface/glslang_c_interface",
		"glslang/ResourceLimits/ResourceLimits",
		"glslang/ResourceLimits/resource_limits_c",
		"glslang/OSDependent/Unix/ossource",
		..."GlslangToSpv InReadableOrder Logger SpvBuilder SpvPostProcess doc disassemble CInterface/spirv_c_interface"
			.split(" ")
			.map((n) => `SPIRV/${n}`),
	],
	"SPIRV-Cross":
		"spirv_cross spirv_parser spirv_cross_parsed_ir spirv_cfg spirv_cross_c spirv_glsl spirv_msl".split(
			" ",
		),
};

async function fetchSources(work: string, pins: ShaderPins, record: boolean) {
	for (const source of pins.sources) {
		const url = `https://github.com/${source.repository}/archive/${source.commit}.tar.gz`;
		const response = await fetch(url);
		assert(response.ok, `${url} answered ${response.status}`);
		const archive = Buffer.from(await response.arrayBuffer());
		const digest = sha256(archive);
		if (record) source.archive = digest;
		assert.equal(digest, source.archive, `Changed archive ${url}`);
		const file = join(work, `${source.name}.tar.gz`);
		const dir = join(work, source.name);
		writeFileSync(file, archive);
		mkdirSync(dir);
		mustRun("/usr/bin/tar", ["-xzf", file, "-C", dir, "--strip-components=1"]);
		console.log(`Verified ${source.name} ${source.version} ${digest}`);
	}
	mustRun("/usr/bin/patch", [
		"--batch",
		"--strip=1",
		"--fuzz=0",
		"--directory",
		join(work, "glslang"),
		"--input",
		join(translator, "glslang.patch"),
	]);
	mustRun("/usr/bin/python3", [
		"-I",
		join(work, "glslang/build_info.py"),
		join(work, "glslang"),
		"-i",
		join(work, "glslang/build_info.h.tmpl"),
		"-o",
		join(work, "glslang/glslang/build_info.h"),
	]);
}

async function compile(work: string) {
	const flags = [
		...target,
		"-c",
		"-Os",
		"-std=c++17",
		"-DNDEBUG",
		"-DSPIRV_CROSS_C_API_GLSL=1",
		"-DSPIRV_CROSS_C_API_MSL=1",
		"-fvisibility=hidden",
		"-w",
	];
	// Relative paths keep the work folder out of the objects.
	const units = [
		...files.glslang.map((name) => ({
			args: ["-I.", `${name}.cpp`],
			cwd: "glslang",
		})),
		...files["SPIRV-Cross"].map((name) => ({
			args: ["-I.", `${name}.cpp`],
			cwd: "SPIRV-Cross",
		})),
		{
			args: ["-Iinclude", "-I../glslang", "-I../SPIRV-Cross", "translate.cpp"],
			cwd: "Shader",
		},
	];
	cpSync(translator, join(work, "Shader"), { recursive: true });
	const objects = units.map((_, index) => join(work, `${index}.o`));
	const queue = units.entries();
	const worker = async () => {
		for (const [index, unit] of queue) {
			const child = Bun.spawn(
				[
					"/usr/bin/nice",
					"/usr/bin/clang++",
					...flags,
					...unit.args,
					"-o",
					objects[index] as string,
				],
				{ cwd: join(work, unit.cwd), stderr: "pipe" },
			);
			const errors = await new Response(child.stderr).text();
			assert.equal(await child.exited, 0, `${unit.args.at(-1)}\n${errors}`);
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(6, availableParallelism()) }, worker),
	);
	return objects;
}

function link(work: string, objects: string[]) {
	const object = join(work, "YenShader.o");
	const library = join(work, shaderLibrary);
	// YENKit holds the same two libraries, so only the one function may stay visible.
	mustRun("/usr/bin/ld", [
		"-r",
		"-arch",
		"arm64",
		"-exported_symbol",
		"_yen_shader_translate",
		...objects,
		"-o",
		object,
	]);
	mustRun("/usr/bin/strip", ["-x", object]);
	mustRun("/usr/bin/libtool", ["-static", "-D", "-o", library, object]);
	const exported = mustRun("/usr/bin/nm", ["-gjU", object]).trim();
	assert.equal(exported, "_yen_shader_translate");
	assert.equal(
		mustRun("/usr/bin/lipo", ["-archs", library]).trim(),
		"arm64",
		"The shader library must be arm64 only",
	);
	assert.deepEqual(leaks(readFileSync(library), [work]), []);
	return library;
}

async function build(pins: ShaderPins, record: boolean) {
	const work = mkdtempSync(join(tmpdir(), "yen-shader-"));
	await fetchSources(work, pins, record);
	return { work, library: link(work, await compile(work)) };
}

function install(work: string, library: string) {
	const staged = join(work, "YenShader.xcframework");
	mustRun("/usr/bin/xcodebuild", [
		"-create-xcframework",
		"-library",
		library,
		"-headers",
		join(translator, "include"),
		"-output",
		staged,
	]);
	assert(existsSync(join(staged, shaderSlice, shaderLibrary)));
	rmSync(shaderFramework, { recursive: true, force: true });
	renameSync(staged, shaderFramework);
}

/** Every build of the pane calls this, so no checkout needs a manual step. */
export function shaderLibraryReady() {
	assert.deepEqual(
		translatorHashes(),
		readShaderPins().translator,
		"yen-vt/Shader changed. Run bun scripts/rebuild/141-shader-library.ts --record",
	);
	return provideShaderFramework(() => make(false));
}

async function make(record: boolean) {
	const pins = readShaderPins();
	const compiler = mustRun("/usr/bin/clang", ["--version"]).split("\n")[0];
	assert(compiler);
	assert(
		record || compiler === pins.compiler,
		`The shader library is pinned to ${pins.compiler}, this is ${compiler}. Run bun scripts/rebuild/141-shader-library.ts --record`,
	);
	const first = await build(pins, record);
	const digest = sha256(readFileSync(first.library));
	if (record) {
		const second = await build(pins, false);
		assert.equal(
			sha256(readFileSync(second.library)),
			digest,
			"Two builds of the same sources differ",
		);
		rmSync(second.work, { recursive: true });
		pins.translator = translatorHashes();
		pins.compiler = compiler;
		pins.library = digest;
		writeFileSync(shaderPinPath, `${JSON.stringify(pins, null, "\t")}\n`);
	}
	assert.equal(digest, pins.library, "The built library differs from its pin");
	install(first.work, first.library);
	rmSync(first.work, { recursive: true });
	console.log("Shader library built", digest);
}

async function main() {
	const [option, ...extra] = process.argv.slice(2);
	assert(
		(option === undefined || option === "--record") && !extra.length,
		"Expected no option or --record",
	);
	if (option === "--record") await make(true);
	console.log("Shader library verified", await shaderLibraryReady());
}

if (import.meta.main) await main();
