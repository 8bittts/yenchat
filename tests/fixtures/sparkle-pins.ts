// The pins of the Sparkle tools in a checkout that a test made.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SPARKLE_TOOLS = [
	"BinaryDelta",
	"generate_appcast",
	"generate_keys",
	"sign_update",
];

/** Name the tools that the checkout holds now as the pinned ones. */
export function pinSparkleTools(root: string) {
	const folder = join(root, "tools/sparkle");
	const pins = SPARKLE_TOOLS.map((name) => {
		const bytes = readFileSync(join(folder, "bin", name));
		return `${createHash("sha256").update(bytes).digest("hex")}  ${name}\n`;
	});
	writeFileSync(join(folder, "VERSION"), pins.join(""));
}
