import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	leaks,
	provideShaderFramework,
	readShaderPins,
	translatorHashes,
	verifyShaderFramework,
} from "../scripts/rebuild/lib/shader-library";

const repo = join(import.meta.dir, "..");
const pins = readShaderPins();

test("the shader compilers are pinned by commit and archive digest", () => {
	expect(pins.sources.map(({ name }) => name)).toEqual([
		"glslang",
		"SPIRV-Cross",
	]);
	for (const source of pins.sources) {
		expect(source.commit).toMatch(/^[0-9a-f]{40}$/);
		expect(source.archive).toMatch(/^[0-9a-f]{64}$/);
	}
	expect(pins.library).toMatch(/^[0-9a-f]{64}$/);
	expect(pins.compiler).toStartWith("Apple clang version ");
});

test("the pinned library was built from the translator in this tree", () => {
	expect(Object.keys(pins.translator)).toContain("translate.cpp");
	expect(translatorHashes()).toEqual(pins.translator);
});

// A shader that Ghostty accepts must work in YEN, so a new pin there needs a review here.
test("the engine still pins the same shader compilers", () => {
	const engine = readFileSync(join(repo, "rebuild/reference.json"), "utf8");
	for (const source of pins.sources)
		expect(engine).toContain(`"url": "${source.engine}"`);
});

test("a custom shader sees the declarations of the vendored engine", () => {
	const lines = (text: string) =>
		text
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line && !line.startsWith("//"));
	const engine = readFileSync(
		join(
			repo,
			"yen-terminal/ghostty/src/renderer/shaders/shadertoy_prefix.glsl",
		),
		"utf8",
	);
	const swift = readFileSync(
		join(repo, "yen-vt/Sources/YenVT/CustomShaders.swift"),
		"utf8",
	);
	const own = /prefix = """\n([\s\S]*?)#line 1\n/.exec(swift)?.[1] ?? "";
	expect(lines(own)).toEqual(lines(engine));
	expect(lines(engine).length).toBeGreaterThan(40);
});

test("each shader compiler has a license notice", () => {
	const notices = readFileSync(
		join(repo, "yen-terminal/customizations/notices/ThirdPartyComponents.txt"),
		"utf8",
	);
	for (const source of pins.sources)
		expect(notices).toContain(
			`Project: https://github.com/${source.repository}\nArchive: ${source.engine}\n`,
		);
});

test("a missing, empty or changed shader library stops the build", () => {
	const root = mkdtempSync(join(tmpdir(), "shader-library-"));
	const digest =
		"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
	const check = () => verifyShaderFramework(root, digest);
	try {
		expect(() => verifyShaderFramework(join(root, "none"), digest)).toThrow(
			/141-shader-library/,
		);
		expect(check).toThrow(/141-shader-library/);
		const library = join(root, "macos-arm64/libYenShader.a");
		mkdirSync(join(root, "macos-arm64"));
		writeFileSync(library, "abc");
		expect(check()).toBe(library);
		writeFileSync(library, "abd");
		expect(check).toThrow(/changed/);
	} finally {
		rmSync(root, { recursive: true });
	}
});

test("a checkout builds a missing or old shader library by itself", async () => {
	const root = mkdtempSync(join(tmpdir(), "shader-library-"));
	const digest =
		"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
	const library = join(root, "macos-arm64/libYenShader.a");
	let builds = 0;
	const provide = (made: string) =>
		provideShaderFramework(
			async () => {
				builds++;
				mkdirSync(join(root, "macos-arm64"), { recursive: true });
				writeFileSync(library, made);
			},
			root,
			digest,
		);
	try {
		expect(await provide("abc")).toBe(library);
		expect(builds).toBe(1);
		await provide("abc");
		expect(builds).toBe(1);
		writeFileSync(library, "old");
		await provide("abc");
		expect(builds).toBe(2);
		writeFileSync(library, "old");
		await expect(provide("wrong")).rejects.toThrow(/changed/);
		writeFileSync(library, "old");
		builds = 0;
		const slow = () =>
			provideShaderFramework(
				async () => {
					builds++;
					await Bun.sleep(200);
					writeFileSync(library, "abc");
				},
				root,
				digest,
			);
		expect(await Promise.all([slow(), slow(), slow()])).toEqual([
			library,
			library,
			library,
		]);
		expect(builds, "builds of three callers at once").toBe(1);
	} finally {
		rmSync(root, { recursive: true });
	}
});

test("a path or the upstream name in the library is found", () => {
	expect(leaks(Buffer.from("SPIRV\0main0\0/usr/lib/libc++.dylib"))).toEqual([]);
	for (const text of [
		"/Users/dev/yen/x.cpp",
		"/private/var/folders/ab/T/x.o",
		"/var/folders/ab/T/x.o",
		"/tmp/x.cpp",
	])
		expect(leaks(Buffer.from(`a\0${text}\0b`))).toEqual([text]);
	expect(leaks(Buffer.from("a\0Ghostty\0b"))).toEqual(["Ghostty"]);
	expect(leaks(Buffer.from("a\0/work/yen-1/x.o\0b"), ["/work/yen-1"])).toEqual([
		"/work/yen-1",
	]);
});
