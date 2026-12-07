// The bytes the reference build compiled for a generated-tree path
// (`_docs/16-rebuild.md` → Source inventory).
//
// The generated tree follows the overlays: `apply-overlays.sh` copies each
// YEN-owned file into it, so a shipping fix after the reference changes the
// tree's copy. A `source-files` row keeps the digest of the bytes the
// reference compiled. For a YEN-owned file those bytes are the overlay file at
// `app.commit`; a patched or inherited file has no such overlay and fails.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { REPO_ROOT } from "./host";

const MIRROR = "yen-terminal/ghostty";
const OVERLAYS = "yen-terminal/overlays";

/** The overlay file for a generated-tree path at `commit`, or null when the commit holds none. */
function overlayAt(commit: string, path: string): Buffer | null {
	const shown = spawnSync("git", ["show", `${commit}:${OVERLAYS}/${path}`], {
		cwd: REPO_ROOT,
		maxBuffer: 64 * 1024 * 1024,
	});
	return shown.status === 0 ? shown.stdout : null;
}

/**
 * The reference's bytes for `path`, accepted only by `digest`: the file of the
 * generated tree under `root`, or, when a later shipping change moved that
 * file on, the overlay file at `commit`. Null when the tree lacks the file or
 * neither source holds the recorded bytes.
 */
export function referenceBytes(
	root: string,
	commit: string,
	path: string,
	digest: string,
): Buffer | null {
	const full = join(root, MIRROR, path);
	if (!existsSync(full)) return null;
	const bytes = readFileSync(full);
	if (sha256(bytes) === digest) return bytes;
	const overlay = overlayAt(commit, path);
	return overlay && sha256(overlay) === digest ? overlay : null;
}
