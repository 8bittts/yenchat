// Judge a release folder as an installed YEN judges it. The feed holds one item
// of the version, the minimum system of the app, and for the image and each delta
// the GitHub address, the length and the signature. The checksum file holds the
// image's digest, and version.sig signs version.json.
//
//   bun scripts/release/check-feed.ts <release folder> <YEN.app>

import { verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plistValue } from "../rebuild/lib/capture-input";
import {
	buildOf,
	publicKey,
	readRelease,
} from "../rebuild/lib/rehearsal-release";

try {
	const [folder = "", app = ""] = process.argv.slice(2);
	const text = (name: string) => readFileSync(join(folder, name), "utf8");
	const key = plistValue(app, "SUPublicEDKey") ?? "";
	const { version, sha256 } = JSON.parse(text("version.json"));
	if (!/^[0-9a-f]{64}$/.test(sha256))
		throw new Error("version.json names no image digest");
	const release = readRelease(
		folder,
		version,
		key,
		plistValue(app, "LSMinimumSystemVersion") ?? "",
		sha256,
	);
	const checksum = `${release.archive.name}.sha256`;
	if (text(checksum).trim() !== sha256)
		throw new Error(`${checksum} is not the digest of the image`);
	if (
		!verify(
			null,
			readFileSync(join(folder, "version.json")),
			publicKey(key),
			Buffer.from(text("version.sig"), "base64"),
		)
	)
		throw new Error("version.sig is not the signature of version.json");
	console.log(
		`RAN|release-feed|build=${buildOf(version)} files=${release.deltas.length + 1}`,
	);
} catch (error) {
	console.log(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
