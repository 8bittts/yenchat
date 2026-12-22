// Disposable macOS guest evaluation (`_docs/16-rebuild.md` → Disposable macOS
// guest): validates the hand-written measurement record
// `rebuild/guest/evaluation.json` and derives one `guest-capabilities` row
// (GST) per capability the disposable system must provide.
//
// The record is measured by hand on the guest's host and written with neutral
// names: "second-mac" and "main-mac", never a host name, user name, home
// path, IP address or password. The check fails closed on a missing field, a
// capability outside the required list or missing from it, a result that
// contradicts its evidence label, a non-canonical file and any private token.
// Pass the SSH user and host names that must not appear with `--forbid`,
// which is never stored.
//
// Usage: bun scripts/rebuild/17-guest-evaluation.ts [--check] [--forbid a,b]

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	machinePrivacyContext,
	type PrivacyContext,
	privacyFindings,
	type Row,
} from "../lib/rebuild-data";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, REPO_ROOT } from "./lib/host";

export const GUEST_RECORD = "rebuild/guest/evaluation.json";
export const GST_ROWS = "rebuild/rows/guest-capabilities.jsonl";
export const GUEST_OWNER = "_docs/16-rebuild.md";

export const RESULTS = ["worked", "partly", "failed", "not-tried"] as const;
export const VERDICTS = ["can", "can-partly", "cannot"] as const;
export const HOST_LABELS = ["second-mac", "main-mac"] as const;

/** Every capability the record must report, in the order the plan asks. */
export const REQUIRED_CAPABILITIES = [
	"shell-access",
	"macos-version",
	"isolated-from-host",
	"guest-disk",
	"guest-network",
	"lima-ready-with-login",
	"gui-session",
	"session-stays-unlocked",
	"first-login-setup-cleared",
	"app-window",
	"host-screen-capture",
	"guest-screen-capture",
	"headless-host",
	"yen-download-verified",
	"yen-gatekeeper",
	"yen-install",
	"yen-launch-window",
	"yen-state-written",
	"first-launch-dialogs",
	"reset-to-baseline",
] as const;

/** Without these the guest is no disposable system at all. */
export const CORE_CAPABILITIES = [
	"shell-access",
	"macos-version",
	"yen-install",
] as const;

/** What the isolation plan asks of a guest; each says met, not-met or not-tested. */
export const BASELINE_ITEMS = [
	"fresh-macos-install",
	"no-yen-preinstalled",
	"no-apple-account",
	"no-host-folder-in-home-tmp-applications",
	"clipboard-sharing-off",
	"reset-after-each-capture",
	"identity-own-copy-path-pid",
] as const;
export const BASELINE_STATUSES = ["met", "not-met", "not-tested"] as const;

const TOP_FIELDS = [
	"capabilities",
	"hosts",
	"image",
	"instance",
	"baseline",
	"lima",
	"measurements",
	"operator_facts",
	"runs",
	"stages",
	"verdict",
	"verdict_reason",
] as const;

/** Host snapshots: before the guest, while it boots, while it idles logged in, after it stops. */
export const SNAPSHOT_PHASES = ["before", "during", "idle", "after"] as const;

const SNAPSHOT_FIELDS = [
	"disk_free_gib",
	"load_1m",
	"memory_free_percent",
	"swap_used_mib",
] as const;

export interface Capability {
	id: string;
	result: (typeof RESULTS)[number];
	evidence: "executed" | "unverified";
	observed: string;
	needs_person: boolean;
}

export type GuestRecord = Record<string, unknown> & {
	capabilities: Capability[];
};

export interface GuestContext {
	privacy: PrivacyContext;
	/** Extra names that must not appear, such as the SSH user and host. */
	forbid: string[];
}

const IPV4 = /(^|[^0-9.])(?:\d{1,3}\.){3}\d{1,3}(?![0-9.])/;
const IPV6 = /(^|[^0-9A-Fa-f:])(?:[0-9A-Fa-f]{1,4}:){3,7}[0-9A-Fa-f]{1,4}/;
/** An address shortened with `::`; it needs a digit, so `a::b` is no address. */
const IPV6_SHORT =
	/(^|[^0-9A-Za-z:])(?=[A-Fa-f:]*[0-9])(?:[0-9A-Fa-f]{1,4}:)+:[0-9A-Fa-f]{1,4}(?![0-9A-Za-z])/;
const HOST_SUFFIX = /[A-Za-z0-9-]+\.(?:local|lan|home\.arpa|ts\.net)\b/i;
const USER_AT_HOST = /\b[a-z_][a-z0-9_-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\b/;
const PRIVATE_TOKENS: [RegExp, string][] = [
	[IPV4, "IP address"],
	[IPV6, "IP address"],
	[IPV6_SHORT, "IP address"],
	[HOST_SUFFIX, "host name"],
	[USER_AT_HOST, "user at host"],
	[/\bpassword\s*[:=]\s*\S/i, "password value"],
];

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Private tokens in the record text, as findings that never quote the token. */
export function privateTokenFindings(
	text: string,
	ctx: GuestContext,
): Finding[] {
	const where = GUEST_RECORD;
	const findings = privacyFindings(text, where, ctx.privacy);
	for (const [pattern, label] of PRIVATE_TOKENS) {
		if (pattern.test(text)) findings.push({ where, problem: label });
	}
	for (const name of ctx.forbid.filter((n) => n.length > 0)) {
		const re = new RegExp(
			`(^|[^A-Za-z0-9])${escapeRegExp(name)}($|[^A-Za-z0-9])`,
			"i",
		);
		if (re.test(text)) findings.push({ where, problem: "forbidden name" });
	}
	return findings;
}

/**
 * Stop before a record that holds a private token is written into the
 * repository, and keep its text in the scratch file `kept` for the operator.
 */
export function refusePrivate(
	text: string,
	forbid: string[],
	kept: string,
): void {
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	});
	if (findings.length === 0) return;
	writeFileSync(kept, text);
	throw new Error(
		`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
	);
}

/** What takes the place of each private token: whole names and addresses, so nothing of one is left. */
const STAND_INS: [RegExp, string][] = [
	[
		/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/g,
		"<user>@<host>",
	],
	[/(?:[A-Za-z0-9-]+\.)+(?:local|lan|home\.arpa|ts\.net)\b/gi, "<host>"],
	[/(?<![0-9.])(?:\d{1,3}\.){3}\d{1,3}(?![0-9.])/g, "<address>"],
	[/(?<![0-9A-Fa-f:])(?:[0-9A-Fa-f]{1,4}:){3,}[0-9A-Fa-f:]*/g, "<address>"],
	[
		/(?<![0-9A-Za-z:])(?=[A-Fa-f:]*[0-9])(?:[0-9A-Fa-f]{1,4}:)+:[0-9A-Fa-f:]+/g,
		"<address>",
	],
];

/** Captured text without the addresses, hosts and accounts `privateTokenFindings` refuses, nor the given names. */
export function withoutPrivateTokens(text: string, names: string[]): string {
	const named = names
		.filter((n) => n.length > 0)
		.reduce(
			(t, name) =>
				t.replace(
					new RegExp(
						`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`,
						"gi",
					),
					"<name>",
				),
			text,
		);
	return STAND_INS.reduce((t, [token, by]) => t.replace(token, by), named);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snapshotFindings(record: GuestRecord): Finding[] {
	const measurements = record.measurements;
	if (!isObject(measurements))
		return [{ where: "measurements", problem: "missing" }];
	const findings: Finding[] = [];
	for (const phase of SNAPSHOT_PHASES) {
		const snap = measurements[phase];
		if (!isObject(snap)) {
			findings.push({ where: `measurements.${phase}`, problem: "missing" });
			continue;
		}
		for (const field of SNAPSHOT_FIELDS) {
			if (typeof snap[field] !== "number")
				findings.push({
					where: `measurements.${phase}.${field}`,
					problem: "not a number",
				});
		}
	}
	return findings;
}

/**
 * The verdict the results imply: `cannot` when a core capability did not
 * work, `can` when every capability worked, `can-partly` otherwise.
 */
export function derivedVerdict(caps: Capability[]): (typeof VERDICTS)[number] {
	const result = new Map(caps.map((cap) => [cap.id, cap.result]));
	if (CORE_CAPABILITIES.some((id) => result.get(id) !== "worked"))
		return "cannot";
	return caps.every((cap) => cap.result === "worked") ? "can" : "can-partly";
}

function baselineFindings(record: GuestRecord): Finding[] {
	const baseline = record.baseline;
	if (!isObject(baseline)) return [{ where: "baseline", problem: "missing" }];
	const findings: Finding[] = [];
	for (const item of BASELINE_ITEMS) {
		const entry = baseline[item];
		const where = `baseline.${item}`;
		if (!isObject(entry)) {
			findings.push({ where, problem: "missing" });
			continue;
		}
		if (
			!(BASELINE_STATUSES as readonly string[]).includes(String(entry.status))
		)
			findings.push({
				where,
				problem: "status must be met, not-met or not-tested",
			});
		if (typeof entry.observed !== "string" || entry.observed.trim().length < 10)
			findings.push({ where, problem: "no observation" });
	}
	return findings;
}

function runFindings(record: GuestRecord): Finding[] {
	const runs = record.runs;
	if (
		!isObject(runs) ||
		!Number.isInteger(runs.evaluations) ||
		Number(runs.evaluations) < 1
	)
		return [
			{
				where: "runs",
				problem: "evaluations must be a whole number of at least 1",
			},
		];
	return [];
}

function operatorFactFindings(record: GuestRecord): Finding[] {
	const facts = record.operator_facts;
	if (
		!Array.isArray(facts) ||
		facts.length === 0 ||
		facts.some((fact) => typeof fact !== "string" || fact.trim().length < 20)
	)
		return [
			{ where: "operator_facts", problem: "needs at least one sentence" },
		];
	return [];
}

function stageFindings(record: GuestRecord): Finding[] {
	const stages = record.stages;
	if (!Array.isArray(stages) || stages.length === 0)
		return [{ where: "stages", problem: "no stage times" }];
	return stages
		.filter(
			(stage) =>
				!isObject(stage) ||
				typeof stage.name !== "string" ||
				typeof stage.seconds !== "number" ||
				stage.seconds < 0 ||
				!Number.isInteger(stage.runs) ||
				Number(stage.runs) < 1,
		)
		.map(() => ({
			where: "stages",
			problem: "a stage needs a name, seconds and a run count",
		}));
}

function capabilityProblems(cap: Capability): string[] {
	const problems: string[] = [];
	if (!RESULTS.includes(cap.result)) problems.push("unknown result");
	if (cap.evidence !== "executed" && cap.evidence !== "unverified")
		problems.push("evidence must be executed or unverified");
	if (cap.result === "not-tried" && cap.evidence !== "unverified")
		problems.push("a capability not tried is unverified");
	if (cap.result !== "not-tried" && cap.evidence !== "executed")
		problems.push("a tried capability needs executed evidence");
	if (typeof cap.observed !== "string" || cap.observed.trim().length < 10)
		problems.push("no observed output");
	if (typeof cap.needs_person !== "boolean")
		problems.push("needs_person is not a boolean");
	return problems;
}

function capabilityFindings(record: GuestRecord): Finding[] {
	const caps = Array.isArray(record.capabilities) ? record.capabilities : [];
	const findings: Finding[] = [];
	const seen = new Set<string>();
	for (const cap of caps) {
		const where = `capability ${String(cap?.id)}`;
		if (!(REQUIRED_CAPABILITIES as readonly string[]).includes(cap?.id))
			findings.push({ where, problem: "not a required capability" });
		if (seen.has(cap?.id)) findings.push({ where, problem: "duplicate" });
		seen.add(cap?.id);
		for (const problem of capabilityProblems(cap))
			findings.push({ where, problem });
	}
	for (const id of REQUIRED_CAPABILITIES) {
		if (!seen.has(id))
			findings.push({ where: `capability ${id}`, problem: "missing" });
	}
	return findings;
}

function shapeFindings(record: GuestRecord): Finding[] {
	const findings: Finding[] = TOP_FIELDS.filter(
		(field) => record[field] === undefined,
	).map((field) => ({ where: field, problem: "missing field" }));
	if (!(VERDICTS as readonly string[]).includes(String(record.verdict)))
		findings.push({ where: "verdict", problem: "unknown verdict" });
	else if (
		Array.isArray(record.capabilities) &&
		record.verdict !== derivedVerdict(record.capabilities)
	)
		findings.push({
			where: "verdict",
			problem: `differs from the results, which give ${derivedVerdict(record.capabilities)}`,
		});
	const hosts = record.hosts;
	const labels = isObject(hosts) ? Object.values(hosts) : [];
	if (
		labels.some(
			(label) => !(HOST_LABELS as readonly string[]).includes(String(label)),
		)
	)
		findings.push({ where: "hosts", problem: "a host is not a neutral label" });
	return findings;
}

/** Every way the record can be wrong; empty means it passes. */
export function evaluationFindings(text: string, ctx: GuestContext): Finding[] {
	let record: GuestRecord;
	try {
		record = JSON.parse(text) as GuestRecord;
	} catch {
		return [{ where: GUEST_RECORD, problem: "not JSON" }];
	}
	const findings = [
		...shapeFindings(record),
		...snapshotFindings(record),
		...stageFindings(record),
		...runFindings(record),
		...operatorFactFindings(record),
		...baselineFindings(record),
		...capabilityFindings(record),
		...privateTokenFindings(text, ctx),
	];
	if (canonicalJson(record) !== text)
		findings.push({ where: GUEST_RECORD, problem: "not canonical JSON" });
	return findings;
}

/** One GST row per required capability, from the record. */
export function guestRows(record: GuestRecord): Row[] {
	return record.capabilities.map((cap) => ({
		capability: cap.id,
		evidence: cap.evidence,
		id: `GST-${cap.id}`,
		needs_person: cap.needs_person,
		observed: cap.observed,
		owner: GUEST_OWNER,
		provider: "macos-guest",
		result: cap.result,
	}));
}

export function forbidFromArgs(): string[] {
	return (argValue("--forbid") ?? "")
		.split(",")
		.map((name) => name.trim())
		.filter((name) => name.length > 0);
}

function main(): void {
	const check = process.argv.includes("--check");
	const text = readFileSync(join(REPO_ROOT, GUEST_RECORD), "utf8");
	const ctx = { privacy: machinePrivacyContext(), forbid: forbidFromArgs() };
	const findings = evaluationFindings(text, ctx);
	for (const finding of findings)
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	if (findings.length > 0) {
		console.error(`FAIL|guest-evaluation|findings=${findings.length}`);
		process.exit(1);
	}
	const record = JSON.parse(text) as GuestRecord;
	const rows = guestRows(record);
	const stale = writeOrCheck(
		REPO_ROOT,
		[[GST_ROWS, canonicalJsonl(rows)]],
		check,
	);
	const count = (result: string) =>
		rows.filter((row) => row.result === result).length;
	const receipt = `verdict=${String(record.verdict)} capabilities=${rows.length} worked=${count("worked")} partly=${count("partly")} failed=${count("failed")} not_tried=${count("not-tried")} findings=0`;
	if (check && stale > 0) {
		console.error(`FAIL|guest-evaluation|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|guest-evaluation|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
