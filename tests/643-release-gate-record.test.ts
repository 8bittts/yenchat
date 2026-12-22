import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	type GatesRecord,
	gateEnds,
	gateFindings,
	readGateFacts,
	readGatesRecord,
} from "../scripts/rebuild/lib/release-gates";

// The release gates read files that no commit holds, so their record is the
// only proof that they judged the candidate. A record of another app, of a gate
// that skipped its work, or of an image that was not published proves nothing.

const root = join(import.meta.dir, "..");
const facts = readGateFacts(root);
const record = readGatesRecord(root) as GatesRecord;
const GATE = "scripts/05-detect-failures.sh";
const SIGNING = "scripts/manual/11-verify-sparkle-signing.sh";
const changed = (script: string, from: string, to: string): GatesRecord => {
	const out = structuredClone(record);
	const run = out.runs[script];
	if (!run?.lines.some((l) => l.includes(from)))
		throw new Error(`${script} has no line with ${from}`);
	run.lines = run.lines.map((l) => l.replace(from, to));
	return out;
};

describe("the committed record", () => {
	test("stands for the candidate and ends the waits of both gates", () => {
		expect(gateFindings(record, facts)).toEqual([]);
		expect(Object.keys(gateEnds(record, facts)).sort()).toEqual([
			`run ${GATE}`,
			`run ${SIGNING}`,
		]);
	});

	test("ends nothing when it is missing", () => {
		expect(gateEnds(null, facts)).toEqual({});
		expect(gateFindings(null, facts)).toHaveLength(1);
	});
});

describe("a record that proves nothing ends no wait", () => {
	const SHIPPED = "scripts/rebuild/09-signed-candidate.ts --shipped";
	test.each<[string, GatesRecord]>([
		["another commit", { ...record, commit: "a".repeat(40) }],
		["another app", changed(SHIPPED, facts.tar_sha256, "b".repeat(64))],
		["a finding", changed(SHIPPED, "findings=0", "findings=1")],
		["a failed gate", changed(GATE, "result=PASS", "result=FAIL")],
		["a unit that did not run", changed(GATE, "RAN|security", "SKIP|security")],
		[
			"an unread part",
			changed(GATE, "macho_exempt=5", "macho_exempt=unchecked"),
		],
		[
			"a Mach-O file nobody counted",
			changed(GATE, "macho_arm64_only=6", "macho_arm64_only=5"),
		],
		[
			"a sixth universal file",
			changed(
				GATE,
				"macho_arm64_only=6 macho_exempt=5",
				"macho_arm64_only=5 macho_exempt=6",
			),
		],
		["no system floor", changed(GATE, "Verified macOS 27.0", "Verified")],
		["a refusal by Gatekeeper", changed("spctl", "accepted", "rejected")],
		["no ticket", changed("stapler", "worked", "failed")],
		[
			"a non-zero exit",
			{
				...record,
				runs: {
					...record.runs,
					[GATE]: { exit: 1, lines: record.runs[GATE]?.lines ?? [] },
				},
			},
		],
	])("%s", (_, broken) => {
		expect(gateFindings(broken, facts).length).toBeGreaterThan(0);
		expect(gateEnds(broken, facts)).toEqual({});
	});

	test("a failed signing check leaves the release gate's own proof", () => {
		const broken = changed(SIGNING, "Public key matches: ", "Key mismatch: ");
		expect(Object.keys(gateEnds(broken, facts))).toEqual([`run ${GATE}`]);
	});

	test("another published image of the same version", () => {
		const published = { version: record.version, sha256: "c".repeat(64) };
		expect(gateEnds(record, { ...facts, published })).toEqual({});
		const same = { version: record.version, sha256: record.image_sha256 };
		expect(gateFindings(record, { ...facts, published: same })).toEqual([]);
		const older = { version: "1.313", sha256: "c".repeat(64) };
		expect(gateFindings(record, { ...facts, published: older })).toEqual([]);
	});
});
