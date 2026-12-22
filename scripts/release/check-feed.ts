// Judge the feed of a release folder as an installed YEN judges it: one item of
// the version, the minimum system of the app, and for the image and each delta
// the GitHub address, the length and the signature.
//
//   bun scripts/release/check-feed.ts <release folder> <YEN.app>

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plistValue } from "../rebuild/lib/capture-input";
import { buildOf, readRelease } from "../rebuild/lib/rehearsal-release";

try {
	const [folder = "", app = ""] = process.argv.slice(2);
	const { version, sha256 } = JSON.parse(
		readFileSync(join(folder, "version.json"), "utf8"),
	);
	if (!/^[0-9a-f]{64}$/.test(sha256))
		throw new Error("version.json names no image digest");
	const release = readRelease(
		folder,
		version,
		plistValue(app, "SUPublicEDKey") ?? "",
		plistValue(app, "LSMinimumSystemVersion") ?? "",
		sha256,
	);
	console.log(
		`RAN|release-feed|build=${buildOf(version)} files=${release.deltas.length + 1}`,
	);
} catch (error) {
	console.log(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
