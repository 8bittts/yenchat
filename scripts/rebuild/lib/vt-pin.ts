// The pin of the released libghostty-vt, and where its files stand. Judges of
// committed records read this file, so it imports no build step.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./host";

/** The pins of the released library. */
export const VT_PIN = "yen-vt/vt-inputs.json";
/** The macOS files in the unpacked release. */
export const SLICE = "ghostty-vt.xcframework/macos-arm64_x86_64";
/** The folder of the static libraries in a work folder of 54, and the unpacked release in it. */
export const STATIC_DIR = "vt";
export const RELEASE_DIR = `${STATIC_DIR}/release`;
/** The unpacked release in the inputs of the candidate gates. */
export const LIBRARY_INPUT = "yen-vt/release";

export interface VTPin {
	version: string;
	publicKey: string;
	signed: Record<string, { sha256: string; signature: string }>;
	macos: { library: string; headers: string; functions: string[] };
}

export const vtPin = (root = REPO_ROOT): VTPin =>
	JSON.parse(readFileSync(join(root, VT_PIN), "utf8"));

export const releaseZip = (pin: VTPin): string =>
	`ghostty-vt-${pin.version}.xcframework.zip`;
