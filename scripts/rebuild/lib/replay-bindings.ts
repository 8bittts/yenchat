// What a replay record must have been made from to stand for this tree
// (`_docs/16-rebuild.md` → VT core replay): the driver source, the pinned
// release and the reference commits.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { DRIVER_SOURCE } from "./replay-build";
import type { Bindings } from "./replay-record";

export function currentBindings(root: string): Bindings {
	const inputs = JSON.parse(
		readFileSync(join(root, "yen-vt/vt-inputs.json"), "utf8"),
	) as {
		version: string;
		sha256sums_sha256: string;
		xcframework: { sha256: string };
	};
	const reference = JSON.parse(
		readFileSync(join(root, "rebuild/reference.json"), "utf8"),
	) as { engine: { commit: string }; app: { commit: string } };
	return {
		driver_sha256: sha256(readFileSync(join(root, DRIVER_SOURCE))),
		xcframework_sha256: inputs.xcframework.sha256,
		sha256sums_sha256: inputs.sha256sums_sha256,
		version: inputs.version,
		engine_commit: reference.engine.commit,
		app_commit: reference.app.commit,
	};
}
