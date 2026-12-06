// The one opt-out for a gate whose input lives in a generated tree
// (`yen-terminal/ghostty/` or `yen-terminal/customizations/vendor/`):
// `YEN_ALLOW_MISSING_VENDOR_TREE=1` (`_docs/16-rebuild.md` → Generated-tree
// predicates). A gate may honor it only by saying so in its output, so a
// skipped check never reads as a pass. This file imports nothing but Node
// built-ins, so a test copied into a scratch folder can still load it.

import { existsSync } from "node:fs";
import { relative } from "node:path";

export const OPT_OUT = "YEN_ALLOW_MISSING_VENDOR_TREE";

/**
 * True when `path` exists. When it is absent: under the opt-out, print a
 * `SKIP|generated-tree|...` line and return false; otherwise throw, naming the
 * path, the check and how to restore the tree.
 */
export function requireGeneratedPath(
	path: string,
	check: string,
	restore: string,
): boolean {
	if (existsSync(path)) return true;
	const shown = relative(process.cwd(), path) || path;
	if (process.env[OPT_OUT] === "1") {
		console.warn(
			`SKIP|generated-tree|${check}|${shown} is absent and ${OPT_OUT}=1: this check did not run`,
		);
		return false;
	}
	throw new Error(
		`${shown} is absent, so ${check} cannot run: ${restore}, or set ${OPT_OUT}=1 to acknowledge that it did not run`,
	);
}
