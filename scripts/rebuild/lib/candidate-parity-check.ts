// The offline judgment of candidate parity (`49-candidate-parity.ts`): the
// committed candidate side against root.json, the tree's host inputs and the
// host snapshot, each later build against the same and against the first
// build (`candidate-builds.ts`), and the guest probe records of the candidate's
// signed copy (`signed-candidate.ts`) against the release's and the
// checkout-built host's (`candidate-parity-guest.ts`).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	type Row,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import type { Snapshot } from "../57-host-bundle";
import {
	type AdmittedBuild,
	type CandidateBuild,
	identityOf,
	readFirstBuild,
	readLaterBuilds,
	sameBuildFindings,
} from "./candidate-builds";
import {
	causeFindings,
	type Difference,
	kindCounts,
	PARITY_CAUSES,
	PARITY_RECORD,
	PARITY_ROWS,
	type ParityBundle,
	type ParityCause,
	type ParityReceipt,
	parityDifferences,
	receiptFindings,
	SNAPSHOT_FILE,
	signatureFindings,
} from "./candidate-parity";
import {
	type GuestJudgment,
	type GuestRecord,
	guestJudgment,
} from "./candidate-parity-guest";
import { type HostInputs, hostInputs } from "./host-inputs";
import { copyOfBuilds } from "./signed-candidate";
import { rowId } from "./tree";

const OWNER = "_docs/16-rebuild.md";
const PROBES_DIR = "rebuild/guest/probes";
/** The candidate's probe records: `cp-` files whose built block names the candidate. */
export const CANDIDATE_PREFIX = "cp-";

export interface BundleInput {
	receipt: ParityReceipt;
	current: HostInputs;
	bundle: ParityBundle;
	snapshot: Pick<Snapshot, "host" | "built_at" | "host_inputs">;
}

export interface BundleJudgment {
	findings: string[];
	assigned: (Difference & { cause: string })[];
	counts: Record<string, Record<string, number>>;
	paths: number;
}

/** The bundle side: the record is the receipt's bundle of this tree's inputs, signed ad hoc throughout, and each difference has its one cause. */
export function bundleJudgment(
	input: BundleInput,
	causes: ParityCause[] = PARITY_CAUSES,
): BundleJudgment {
	const { receipt, current, bundle, snapshot } = input;
	const findings = [
		...receiptFindings(bundle, receipt),
		...signatureFindings(bundle),
	];
	if (
		receipt.host_inputs.sha256 !== current.sha256 ||
		receipt.host_inputs.files !== current.files
	)
		findings.push(
			"root.json's candidate was built from other host inputs than this tree holds",
		);
	if (snapshot.host_inputs?.sha256 !== receipt.host_inputs.sha256)
		findings.push(
			"the snapshot's host was built from other host inputs than the candidate",
		);
	const { outcomes, differences } = parityDifferences(
		bundle.entries,
		snapshot.host,
	);
	const judged = causeFindings(
		differences,
		{ bundle, snapshot, receipt },
		causes,
	);
	return {
		findings: [...findings, ...judged.findings],
		assigned: judged.assigned,
		counts: kindCounts(outcomes, bundle.entries),
		paths: outcomes.length,
	};
}

function readJson<T>(root: string, path: string): T {
	const full = join(root, path);
	if (!existsSync(full)) throw new Error(`${path} is missing`);
	return JSON.parse(readFileSync(full, "utf8")) as T;
}

/** Every committed probe record, by file name without `.json`. */
export function readProbeRecords(root: string): GuestRecord[] {
	const dir = join(root, PROBES_DIR);
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((name) => {
			const text = readFileSync(join(dir, name), "utf8");
			return {
				name: name.replace(/\.json$/, ""),
				path: `${PROBES_DIR}/${name}`,
				text,
				record: JSON.parse(text) as Record<string, unknown>,
			};
		});
}

function kindRows(b: BundleJudgment): Row[] {
	return Object.entries(b.counts).map(([kind, results]) => {
		const causes = [
			...new Set(b.assigned.filter((d) => d.kind === kind).map((d) => d.cause)),
		].sort();
		const compared = Object.values(results).reduce((x, y) => x + y, 0);
		return {
			id: rowId("CPR", `bundle:${kind}`),
			owner: OWNER,
			evidence: "executed",
			subject: `bundle:${kind}`,
			side: "bundle",
			compared,
			results,
			causes,
			result: causes.length === 0 ? "equal" : "explained",
		};
	});
}

function guestRows(g: GuestJudgment): Row[] {
	return g.probes.map((p) => ({
		id: rowId("CPR", `guest:${p.probe}`),
		owner: OWNER,
		evidence: "executed",
		subject: `guest:${p.probe}`,
		side: "guest",
		compared: p.compared,
		results: p.results,
		causes: p.causes,
		result: p.causes.length === 0 ? "equal" : "explained",
		record: p.record,
		references: p.references,
	}));
}

export interface ParityResult {
	outputs: [string, string][];
	findings: string[];
	summary: string;
}

/**
 * The outputs a run may write, or compare with `check`. A judgment with a
 * finding writes nothing: its record would omit the unexplained differences
 * and its rows would read `equal`, so a reader could take it as proven.
 */
export function parityWrites(
	result: ParityResult,
	check: boolean,
): [string, string][] {
	return check || result.findings.length === 0 ? result.outputs : [];
}

/** Each later build under the first build's own rules and the equality rule; only a build with no finding is admitted. */
export function laterJudgment(
	root: string,
	first: CandidateBuild,
	judged: Pick<BundleInput, "current" | "snapshot">,
): { admitted: AdmittedBuild[]; findings: string[] } {
	const admitted: AdmittedBuild[] = [];
	const findings: string[] = [];
	for (const b of readLaterBuilds(root)) {
		const found = [
			...bundleJudgment({ ...judged, receipt: b.receipt, bundle: b.bundle })
				.findings,
			...sameBuildFindings(first, b),
		];
		if (found.length === 0) admitted.push(identityOf(b));
		findings.push(...found.map((f) => `build ${b.build}: ${f}`));
	}
	return { admitted, findings };
}

/** Read the committed records, judge them, and build parity.json and the rows. */
export function evaluateParity(
	root: string,
	forbid: string[],
	current: HostInputs = hostInputs(root),
): ParityResult {
	const first = readFirstBuild(root);
	const { receipt, bundle } = first;
	const snapshot = readJson<Snapshot>(root, SNAPSHOT_FILE);
	const b = bundleJudgment({ receipt, current, bundle, snapshot });
	const later = laterJudgment(root, first, { current, snapshot });
	const builds = [identityOf(first), ...later.admitted];
	const copy = copyOfBuilds(root, [
		first,
		...readLaterBuilds(root).filter((b) =>
			later.admitted.some((a) => a.tar_sha256 === b.bundle.tar_sha256),
		),
	]);
	const g = guestJudgment({
		builds: [copy],
		records: readProbeRecords(root),
		forbid,
	});
	const rows = [...kindRows(b), ...guestRows(g)];
	const record = canonicalJson({
		bundle: {
			causes: Object.fromEntries(
				PARITY_CAUSES.map((c) => [c.id, c.explanation]),
			),
			counts: b.counts,
			differences: b.assigned,
			paths: b.paths,
			snapshot_built_at: snapshot.built_at.host,
		},
		candidate: {
			commit: bundle.commit,
			host_inputs: bundle.host_inputs.sha256,
			manifest_sha256: bundle.manifest_sha256,
			signature: bundle.facts.signatures["."] ?? null,
			signed_copy_tar_sha256: copy.tar_sha256,
			tar_sha256: bundle.tar_sha256,
		},
		evidence: "executed",
		guest: g.record,
	});
	const findings = [...b.findings, ...later.findings, ...g.findings];
	for (const f of privateTokenFindings(record, {
		privacy: machinePrivacyContext(),
		forbid,
	}))
		findings.push(`${PARITY_RECORD}: ${f.problem}`);
	return {
		outputs: [
			[PARITY_RECORD, record],
			[PARITY_ROWS, canonicalJsonl(rows)],
		],
		findings,
		summary: `builds=${builds.length} paths=${b.paths} differences=${b.assigned.length} probes=${g.probes.length} rows=${rows.length}`,
	};
}
