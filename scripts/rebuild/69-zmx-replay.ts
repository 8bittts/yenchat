// Compare what the shipped zmx and the experiment zmx replay on attach
// (`_docs/16-rebuild.md` → zmx and linked engines). Each stream of
// `lib/zmx-replay.ts` runs in a session of each binary, in its own short
// ZMX_DIR, which is also its HOME, under the scratch folder: the first client
// starts the session and detaches, the second attaches at the stream's second
// size and keeps every byte it receives. The two replays must be equal byte
// for byte. The negative control changes one input byte for the experiment
// binary and requires the comparison to report a difference.
//
// The probe acts only on the clients it started and the daemon and session
// program `zmx list` and the pid file name for its own ZMX_DIR, and requires
// each to be gone after `zmx kill`.
//
// Usage: bun scripts/rebuild/69-zmx-replay.ts --work <scratch> --experiment-receipt <work of 67>/zmx-experiment-receipt.json [--check]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { EXPERIMENT_RECORD } from "./67-zmx-experiment";

import { writeOrCheck } from "./lib/exit-data";
import { requireGeneratedPath } from "./lib/generated-tree";
import { argValue, checkWorkDir, freshDir, REPO_ROOT, run } from "./lib/host";
import {
	changeOneByte,
	compareReplay,
	PROBE,
	STREAMS,
	type Stream,
} from "./lib/zmx-replay";
import { VENDORED_ZMX } from "./lib/zmx-source";

export const REPLAY_RECORD = "rebuild/zmx/replay.json";
export const REPLAY_DIR = "rebuild/zmx/replay";

interface Probe {
	bytes: Uint8Array;
	started: number;
	gone: number;
	terminated: number;
}

let sessions = 0;

/** One session of one binary on one input; the replay bytes and the process receipts. */
function probe(
	work: string,
	zmx: string,
	stream: Stream,
	input: Uint8Array,
): Probe {
	sessions++;
	const dir = join(work, `z${sessions}`);
	mkdirSync(dir);
	const inputFile = join(dir, "in");
	writeFileSync(inputFile, input);
	const out = join(dir, "replay");
	const script = join(work, "probe.py");
	const r = run(
		"python3",
		[
			"-I",
			script,
			zmx,
			dir,
			inputFile,
			stream.first,
			stream.second,
			out,
			join(dir, "pid"),
		],
		{
			cwd: dir,
		},
	);
	const text = r.stdout;
	const count = (tag: string) =>
		text.split("\n").filter((l) => l.startsWith(tag)).length;
	if (r.status !== 0 || !text.includes("RAN|replay-probe|"))
		throw new Error(
			`probe of ${stream.name} failed: ${(r.stderr || text).slice(0, 400)}`,
		);
	const observed = count("OBSERVED|");
	const p = {
		bytes: new Uint8Array(readFileSync(out)),
		started: count("STARTED|"),
		gone: count("GONE|"),
		terminated: count("TERMINATED|"),
	};
	if (p.started !== 2 || observed !== 2 || p.gone !== 2 || p.terminated !== 0)
		throw new Error(
			`probe of ${stream.name}: started=${p.started} observed=${observed} gone=${p.gone} terminated=${p.terminated}`,
		);
	if (p.bytes.length === 0)
		throw new Error(`probe of ${stream.name}: empty replay`);
	return p;
}

function experimentBinary(receiptPath: string): {
	path: string;
	sha256: string;
} {
	const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as {
		binary: string;
		sha256: string;
	};
	const digest = sha256(readFileSync(receipt.binary));
	if (digest !== receipt.sha256)
		throw new Error("the experiment binary changed after 67 wrote its receipt");
	return { path: receipt.binary, sha256: digest };
}

function main(): void {
	const work = freshDir(checkWorkDir(argValue("--work")), "r");
	const check = process.argv.includes("--check");
	const receipt = argValue("--experiment-receipt");
	if (!receipt) throw new Error("--experiment-receipt <path> is required");
	const shipped = join(REPO_ROOT, VENDORED_ZMX);
	if (
		!requireGeneratedPath(
			shipped,
			"the zmx replay comparison",
			"run scripts/48-vendor-zmx.sh",
		)
	)
		process.exit(1);
	const experiment = experimentBinary(receipt);
	writeFileSync(join(work, "probe.py"), PROBE);
	const outputs: [string, string][] = [];
	const rows = STREAMS.map((s) => {
		const a = probe(work, shipped, s, s.bytes);
		const b = probe(work, experiment.path, s, s.bytes);
		const cmp = compareReplay(a.bytes, b.bytes);
		const text = Buffer.from(a.bytes).toString("utf8");
		if (!Buffer.from(text, "utf8").equals(Buffer.from(a.bytes)))
			throw new Error(`${s.name}: the replay is not valid UTF-8`);
		outputs.push([`${REPLAY_DIR}/${s.name}.replay`, text]);
		return {
			equal: cmp.equal,
			experiment: { bytes: b.bytes.length, sha256: sha256(b.bytes) },
			first: s.first,
			first_difference: cmp.first_difference,
			input: { bytes: s.bytes.length, sha256: sha256(s.bytes) },
			name: s.name,
			second: s.second,
			shipped: { bytes: a.bytes.length, sha256: sha256(a.bytes) },
		};
	});
	const control = STREAMS.find((s) => s.name === "colors") as Stream;
	const at = new TextDecoder().decode(control.bytes).indexOf("red") + 1;
	const changed = probe(
		work,
		experiment.path,
		control,
		changeOneByte(control.bytes, at),
	);
	const original = rows.find((r) => r.name === control.name);
	const shippedOriginal = probe(work, shipped, control, control.bytes);
	const negative = compareReplay(shippedOriginal.bytes, changed.bytes);
	if (negative.equal)
		throw new Error("the negative control did not change the replay");
	const unequal = rows.filter((r) => !r.equal).length;
	const recordText = canonicalJson({
		comparison: "byte for byte, no normalization",
		evidence: "executed",
		experiment: { record: EXPERIMENT_RECORD },
		negative_control: {
			changed_input_byte: at,
			first_difference: negative.first_difference,
			replay_equal: negative.equal,
			shipped_replay_sha256: original?.shipped.sha256,
			stream: control.name,
		},
		sessions,
		shipped: { path: VENDORED_ZMX, sha256: sha256(readFileSync(shipped)) },
		streams: rows,
	});
	const stale = writeOrCheck(
		REPO_ROOT,
		[[REPLAY_RECORD, recordText], ...outputs],
		check,
	);
	const receiptLine = `streams=${rows.length} equal=${rows.length - unequal} unequal=${unequal} sessions=${sessions} negative_first_difference=${negative.first_difference}`;
	if ((check && stale > 0) || unequal > 0) {
		console.error(`FAIL|zmx-replay|${receiptLine} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|zmx-replay|${receiptLine} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
