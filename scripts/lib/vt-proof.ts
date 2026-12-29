import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { comparisonHolds } from "../rebuild/132-vt-replay";
import { REPO_ROOT } from "../rebuild/lib/host";
import { sha256 } from "./rebuild-data";

const { VT_RELEASE, VT_REPLAY, VT_STRICT, VT_TSAN } = process.env;
assert(
	VT_RELEASE && VT_REPLAY && VT_STRICT && VT_TSAN,
	"Set VT_RELEASE, VT_REPLAY, VT_STRICT and VT_TSAN to the verified run paths",
);
const replay = readFileSync(VT_REPLAY);
assert(comparisonHolds(VT_REPLAY, VT_RELEASE), "Comparison inputs changed");
assert.deepEqual(readFileSync(VT_REPLAY), replay);
const saved = JSON.parse(replay.toString());
const { version } = JSON.parse(
	readFileSync(join(REPO_ROOT, "yen-vt/vt-inputs.json"), "utf8"),
);
const input = readFileSync(join(VT_STRICT, "pane-inputs.json"));
const { zip, version: paneVersion } = JSON.parse(input.toString());
assert.equal(paneVersion, version);
assert.equal(zip, saved.zip, "Pane archive differs from replay");
const pair = sha256(input);
const proofPath = join(VT_STRICT, "pane-verified.json");
const proof = readFileSync(proofPath);
const { passed } = JSON.parse(proof.toString());
assert(Number.isSafeInteger(passed) && passed > 0);
const result = execFileSync(
	process.execPath,
	[
		join(REPO_ROOT, "scripts/rebuild/133-vt-pane.ts"),
		"pair",
		VT_STRICT,
		VT_TSAN,
	],
	{ cwd: REPO_ROOT, encoding: "utf8" },
);
assert.equal(result.trim(), `VT pane pair verified ${pair}`);
assert.deepEqual(readFileSync(proofPath), proof);
console.log(
	`RAN|vt-proof|version=${version} tests=${passed} replay=${sha256(replay)} pair=${pair}`,
);
