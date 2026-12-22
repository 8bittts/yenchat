// The app that is about to be signed holds the bytes that the candidate gates
// judged: its manifest is the one that the pack's tracked record names.
//
//   bun scripts/release/check-packed-app.ts <YEN.app> <pack.json>

import { readFileSync } from "node:fs";
import { manifestSha256 } from "../rebuild/lib/capture-input";

const [app = "", record = ""] = process.argv.slice(2);
const named = JSON.parse(readFileSync(record, "utf8")).manifest_sha256;
const actual = manifestSha256(app);
if (!/^[0-9a-f]{64}$/.test(named) || actual !== named) {
	console.log(
		`  ERROR: the app is not the one that pack.json names (${actual}, not ${named}); unpack the candidate again`,
	);
	process.exit(1);
}
console.log(`RAN|packed-app|manifest=${actual}`);
