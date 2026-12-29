import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { withFolderLock } from "./folder-lock";
import { REPO_ROOT } from "./host";
import { fileHashes, verifyInput } from "./vt-inputs";

export type ShaderPins = {
	sources: {
		name: string;
		repository: string;
		version: string;
		commit: string;
		/** SHA-256 of the GitHub archive of the commit. */
		archive: string;
		/** The archive of the same files that Ghostty pins. */
		engine: string;
	}[];
	/** SHA-256 of each file of yen-vt/Shader that the library was built from. */
	translator: Record<string, string>;
	compiler: string;
	/** SHA-256 of the built library. */
	library: string;
};

export const shaderPinPath = join(REPO_ROOT, "yen-vt/shader-inputs.json");
export const translator = join(REPO_ROOT, "yen-vt/Shader");
export const shaderFramework = join(REPO_ROOT, "yen-vt/YenShader.xcframework");
export const shaderSlice = "macos-arm64";
export const shaderLibrary = "libYenShader.a";

export const readShaderPins = (): ShaderPins =>
	JSON.parse(readFileSync(shaderPinPath, "utf8"));

export const translatorHashes = () =>
	fileHashes(
		translator,
		readdirSync(translator, { recursive: true, encoding: "utf8" }).filter(
			(name) => /\.\w+$/.test(name),
		),
	);

export function verifyShaderFramework(
	root = shaderFramework,
	pin = readShaderPins().library,
) {
	const library = join(root, shaderSlice, shaderLibrary);
	assert(
		existsSync(root) && lstatSync(root).isDirectory() && existsSync(library),
		"Missing shader library. Run bun scripts/rebuild/141-shader-library.ts",
	);
	verifyInput(library, pin);
	return library;
}

/** The library is not in git, so a checkout builds it when it is missing or older than its pin. */
export async function provideShaderFramework(
	build: () => Promise<void>,
	root = shaderFramework,
	pin = readShaderPins().library,
) {
	const library = join(root, shaderSlice, shaderLibrary);
	return withFolderLock(dirname(root), 600, async () => {
		if (!existsSync(library) || sha256(readFileSync(library)) !== pin)
			await build();
		return verifyShaderFramework(root, pin);
	});
}

/** Text that a shipped file must not hold: a home, temporary or build path, or the upstream name. */
export function leaks(bytes: Buffer, roots: string[] = []) {
	const text = bytes.toString("latin1");
	const found = text.match(
		/\/(?:Users|private|var\/folders|tmp|Volumes)\/[\w./-]*|ghostty|mitchellh/gi,
	);
	return [
		...new Set([...(found ?? []), ...roots.filter((r) => text.includes(r))]),
	];
}
