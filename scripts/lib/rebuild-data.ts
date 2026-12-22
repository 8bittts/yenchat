// Rebuild acceptance data: canonical JSON, the row-set registry and the
// fail-closed validator. `_docs/16-rebuild.md` owns the layout and schema;
// `tests/190-rebuild-acceptance-data.test.ts` proves each failure.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join, relative } from "node:path";
import {
	type Decision,
	decisionTableFindings,
	readDecisions,
	retirementFindings,
} from "./rebuild-decisions";

export const REBUILD_DIR = "rebuild";
export const REGISTRY_PATH = "rebuild/sets.json";

export const EVIDENCE = ["executed", "source-inspected", "unverified"] as const;
export const DISPOSITIONS = ["keep", "replace", "retire"] as const;
export const CHECKS = ["automated", "signed-app", "hardware", "human"] as const;
export const STATUSES = [
	"pending",
	"pass",
	"fail",
	"blocked",
	"not-applicable",
] as const;
export const KINDS = ["acceptance", "inventory", "record"] as const;

const COMMON_FIELDS = ["id", "owner", "evidence"];
const ACCEPTANCE_FIELDS = [
	"fixture",
	"expected",
	"reference_evidence",
	"candidate_evidence",
	"status",
	"check",
];
const OWNER_PATTERN = /^_docs\/[0-9]{2}-[a-z0-9-]+\.md$/;
const ID_PATTERN = /^[A-Z][A-Z0-9]*-[A-Za-z0-9][A-Za-z0-9.-]*$/;

export type Row = Record<string, unknown>;

export interface RowSetSpec {
	name: string;
	file: string;
	kind: string;
	id_prefix: string;
	fields: string[];
	enums?: Record<string, string[]>;
}

export interface Registry {
	sets: RowSetSpec[];
}

export interface PrivacyContext {
	userNames: string[];
	hostNames: string[];
}

export interface Finding {
	where: string;
	problem: string;
}

/** Sort object keys recursively, so equal data always serializes to equal bytes. */
export function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) {
			out[key] = sortKeys((value as Record<string, unknown>)[key]);
		}
		return out;
	}
	return value;
}

/** A single record: sorted keys, tab indent, trailing newline. */
export function canonicalJson(value: unknown): string {
	return `${JSON.stringify(sortKeys(value), null, "\t")}\n`;
}

/** One JSON Lines line: sorted keys, no whitespace. */
export function canonicalLine(value: unknown): string {
	return JSON.stringify(sortKeys(value));
}

/** A row set: one canonical line per row, sorted by a stable key (`id` by default). */
export function canonicalJsonl(rows: Row[], key = "id"): string {
	const sorted = [...rows].sort((a, b) =>
		String(a[key]) < String(b[key]) ? -1 : 1,
	);
	return `${sorted.map(canonicalLine).join("\n")}\n`;
}

export function sha256(data: string | Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

/** A stable row ID: the set prefix and the first 12 hex digits of the key's SHA-256. */
export function rowId(prefix: string, key: string): string {
	return `${prefix}-${sha256(key).slice(0, 12)}`;
}

/** What a machine reports about itself. */
export interface MachineFacts {
	username: string;
	envUser?: string | undefined;
	envLogname?: string | undefined;
	home: string;
	host: string;
}

// Bun reports this login when no login variable is set; it names no one, and
// it is also a file name in the engine source.
const NO_LOGIN = "unknown";

/**
 * The names a machine must not leave in a committed rebuild file. The home
 * folder's name counts, so a generator started from an empty environment still
 * checks the real login.
 */
export function privacyContextFrom(facts: MachineFacts): PrivacyContext {
	const users = new Set<string>();
	const home = /^\/(?:Users|home)\/([^/]+)/.exec(facts.home)?.[1];
	for (const name of [facts.username, facts.envUser, facts.envLogname, home]) {
		if (name && name !== NO_LOGIN && name !== "Shared") users.add(name);
	}
	const hosts = new Set<string>();
	if (facts.host) {
		hosts.add(facts.host);
		const label = facts.host.split(".")[0];
		if (label && label.length >= 4) hosts.add(label);
	}
	return { userNames: [...users], hostNames: [...hosts] };
}

/** The machine's own names, which no committed rebuild file may contain. */
export function machinePrivacyContext(): PrivacyContext {
	return privacyContextFrom({
		username: userInfo().username,
		envUser: process.env.USER,
		envLogname: process.env.LOGNAME,
		home: homedir(),
		host: hostname(),
	});
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PRIVATE_PATTERNS: [RegExp, string][] = [
	[/\/Users\/(?!Shared\b|dev\b)[^/\s"']+/, "home path"],
	[/\/home\/[^/\s"']+/, "home path"],
	[/\/(?:private\/)?var\/folders\//, "machine temporary path"],
	// An image scale suffix (`icon_16@2x.png`) and a gettext catalog
	// (`po/sr@latin.po`) are file names, not mailboxes. Only an image
	// extension after the scale is exempt, so `name@2x.com` still fails.
	[
		/[A-Za-z0-9._%+-]+@(?![0-9]+x\.(?:png|jpe?g|gif|tiff?|pdf|icns|heic|webp|svg)\b)[A-Za-z0-9-]+\.(?!po\b)[A-Za-z]{2,}/,
		"email address",
	],
];

/** Home paths, temporary paths and email addresses: the same on every machine. */
function patternFindings(text: string, where: string): Finding[] {
	const findings: Finding[] = [];
	for (const [pattern, label] of PRIVATE_PATTERNS) {
		if (pattern.test(text)) findings.push({ where, problem: label });
	}
	return findings;
}

/** The machine's own user and host names as whole words. */
function nameFindings(
	text: string,
	where: string,
	ctx: PrivacyContext,
): Finding[] {
	const findings: Finding[] = [];
	for (const name of ctx.userNames) {
		const re = new RegExp(
			`(^|[^A-Za-z0-9])${escapeRegExp(name)}($|[^A-Za-z0-9])`,
		);
		if (re.test(text)) findings.push({ where, problem: "user name" });
	}
	for (const name of ctx.hostNames) {
		const re = new RegExp(
			`(^|[^A-Za-z0-9])${escapeRegExp(name)}($|[^A-Za-z0-9])`,
			"i",
		);
		if (re.test(text)) findings.push({ where, problem: "host name" });
	}
	return findings;
}

/**
 * Home paths, user names, host names and email addresses in one text.
 * A generator calls this on its whole output before it writes a file.
 */
export function privacyFindings(
	text: string,
	where: string,
	ctx: PrivacyContext,
): Finding[] {
	return [...patternFindings(text, where), ...nameFindings(text, where, ctx)];
}

/** A file as it is on the default branch, or null when it is not there. */
export type BaseReader = (path: string) => string | null;

function gitBytes(repoRoot: string, args: string[], input = ""): Buffer | null {
	const result = spawnSync("git", ["-C", repoRoot, ...args], {
		input,
		maxBuffer: 512 * 1024 * 1024,
	});
	return result.status === 0 ? result.stdout : null;
}

function gitOutput(repoRoot: string, args: string[]): string | null {
	return gitBytes(repoRoot, args)?.toString("utf8") ?? null;
}

/** Every file under rebuild/ at `commit`, read by one `git cat-file`, so the cost does not grow by a process per file. */
function rebuildFilesAt(repoRoot: string, commit: string): Map<string, string> {
	const tree = gitOutput(repoRoot, [
		"ls-tree",
		"-r",
		"-z",
		commit,
		"--",
		REBUILD_DIR,
	]);
	const entries = (tree ?? "")
		.split("\0")
		.map((line) => /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line))
		.flatMap((m) => (m ? [{ id: m[1] as string, path: m[2] as string }] : []));
	const out = gitBytes(
		repoRoot,
		["cat-file", "--batch"],
		entries.map((e) => `${e.id}\n`).join(""),
	);
	const files = new Map<string, string>();
	if (!out) return files;
	let at = 0;
	for (const { id, path } of entries) {
		const end = out.indexOf("\n", at);
		const [got, type, size] = out.toString("utf8", at, end).split(" ");
		if (end < 0 || got !== id || type !== "blob")
			throw new Error(`git cat-file gave no blob for ${path}`);
		const stop = end + 1 + Number(size);
		files.set(path, out.toString("utf8", end + 1, stop));
		at = stop + 1;
	}
	return files;
}

/**
 * Reads each file under rebuild/ as it was where this checkout left `origin/main`.
 * When `repoRoot` is not the top of a git checkout, or has no `origin/main`,
 * every file reads as absent, so every line counts as added.
 */
export function gitBaseReader(repoRoot: string): BaseReader {
	const top = gitOutput(repoRoot, ["rev-parse", "--show-toplevel"])?.trim();
	const base =
		top && realpathSync(top) === realpathSync(repoRoot)
			? gitOutput(repoRoot, ["merge-base", "HEAD", "origin/main"])?.trim()
			: undefined;
	if (!base) return () => null;
	const files = rebuildFilesAt(repoRoot, base);
	return (path) => files.get(path) ?? null;
}

/** The lines of `text` that `base` does not already hold. */
function addedLines(text: string, base: string | null): string {
	if (base === null) return text;
	const known = new Set(base.split("\n"));
	return text
		.split("\n")
		.filter((line) => !known.has(line))
		.join("\n");
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function checkEnum(
	row: Row,
	field: string,
	allowed: readonly string[],
	where: string,
): Finding[] {
	const value = row[field];
	if (typeof value === "string" && allowed.includes(value)) return [];
	return [{ where, problem: `unknown ${field} ${JSON.stringify(value)}` }];
}

function missingFields(row: Row, fields: string[], where: string): Finding[] {
	return fields
		.filter((field) => !(field in row) || row[field] === undefined)
		.map((field) => ({ where, problem: `missing field ${field}` }));
}

function checkCommon(
	row: Row,
	spec: RowSetSpec,
	where: string,
	repoRoot: string,
): Finding[] {
	const findings = missingFields(row, COMMON_FIELDS, where);
	const id = row.id;
	if (
		typeof id !== "string" ||
		!ID_PATTERN.test(id) ||
		!id.startsWith(`${spec.id_prefix}-`)
	) {
		findings.push({ where, problem: `bad id ${JSON.stringify(id)}` });
	}
	const owner = row.owner;
	if (
		typeof owner !== "string" ||
		!OWNER_PATTERN.test(owner) ||
		!existsSync(join(repoRoot, owner))
	) {
		findings.push({ where, problem: `bad owner ${JSON.stringify(owner)}` });
	}
	if ("evidence" in row) {
		findings.push(...checkEnum(row, "evidence", EVIDENCE, where));
	}
	if ("disposition" in row || spec.kind === "inventory") {
		findings.push(...checkEnum(row, "disposition", DISPOSITIONS, where));
	}
	return findings;
}

function checkAcceptance(row: Row, where: string): Finding[] {
	const findings = missingFields(row, ACCEPTANCE_FIELDS, where);
	if (findings.length > 0) return findings;
	findings.push(...checkEnum(row, "status", STATUSES, where));
	const caseFields = ["fixture", "expected", "check"];
	if (row.status === "not-applicable") {
		if (!isNonEmptyString(row.reason)) {
			findings.push({ where, problem: "not-applicable without a reason" });
		}
		for (const field of caseFields) {
			if (row[field] !== null) {
				findings.push({ where, problem: `not-applicable with a ${field}` });
			}
		}
		return findings;
	}
	for (const field of ["fixture", "expected"]) {
		if (!isNonEmptyString(row[field])) {
			findings.push({ where, problem: `empty ${field}` });
		}
	}
	findings.push(...checkEnum(row, "check", CHECKS, where));
	if (
		(row.status === "pass" || row.status === "fail") &&
		!isNonEmptyString(row.candidate_evidence)
	) {
		findings.push({
			where,
			problem: `${row.status} without candidate evidence`,
		});
	}
	return findings;
}

function checkDeclared(row: Row, spec: RowSetSpec, where: string): Finding[] {
	const findings = missingFields(row, spec.fields, where);
	for (const [field, allowed] of Object.entries(spec.enums ?? {})) {
		if (field in row) findings.push(...checkEnum(row, field, allowed, where));
	}
	return findings;
}

/** Validate one parsed row against its set's schema. */
export function validateRow(
	row: Row,
	spec: RowSetSpec,
	where: string,
	repoRoot: string,
	decisions: Decision[] = [],
): Finding[] {
	const findings = checkCommon(row, spec, where, repoRoot);
	if (spec.kind === "acceptance") findings.push(...checkAcceptance(row, where));
	findings.push(...checkDeclared(row, spec, where));
	findings.push(...retirementFindings(row, spec, where, decisions));
	return findings;
}

function parseLines(
	text: string,
	where: string,
): { rows: Row[]; findings: Finding[] } {
	const findings: Finding[] = [];
	const rows: Row[] = [];
	if (!text.endsWith("\n")) {
		findings.push({ where, problem: "no trailing newline" });
	}
	const lines = text.split("\n").filter((line) => line.length > 0);
	lines.forEach((line, index) => {
		const at = `${where}:${index + 1}`;
		try {
			const row = JSON.parse(line) as Row;
			if (line !== canonicalLine(row)) {
				findings.push({ where: at, problem: "line is not canonical" });
			}
			rows.push(row);
		} catch {
			findings.push({ where: at, problem: "line is not JSON" });
		}
	});
	return { rows, findings };
}

function checkOrder(rows: Row[], where: string): Finding[] {
	const findings: Finding[] = [];
	const seen = new Set<string>();
	let previous = "";
	for (const row of rows) {
		const id = String(row.id);
		if (seen.has(id)) {
			findings.push({ where, problem: `duplicate id ${id}` });
		} else if (id < previous) {
			findings.push({ where, problem: `id ${id} out of order` });
		}
		seen.add(id);
		previous = id;
	}
	return findings;
}

/** Read and validate one row set file; an empty or missing set fails. */
export function validateRowSetFile(
	repoRoot: string,
	spec: RowSetSpec,
	decisions: Decision[] = readDecisions(repoRoot),
): { rows: Row[]; findings: Finding[] } {
	const path = join(repoRoot, REBUILD_DIR, spec.file);
	const where = `${REBUILD_DIR}/${spec.file}`;
	if (!existsSync(path)) {
		return { rows: [], findings: [{ where, problem: "missing row set" }] };
	}
	const { rows, findings } = parseLines(readFileSync(path, "utf8"), where);
	if (rows.length === 0) findings.push({ where, problem: "empty row set" });
	findings.push(...checkOrder(rows, where));
	rows.forEach((row, index) => {
		findings.push(
			...validateRow(row, spec, `${where}:${index + 1}`, repoRoot, decisions),
		);
	});
	return { rows, findings };
}

function checkSpec(spec: RowSetSpec, where: string): Finding[] {
	const findings: Finding[] = [];
	if (!isNonEmptyString(spec.name) || !isNonEmptyString(spec.file)) {
		findings.push({ where, problem: "set without a name or file" });
	}
	if (!(KINDS as readonly string[]).includes(spec.kind)) {
		findings.push({
			where,
			problem: `unknown kind ${JSON.stringify(spec.kind)}`,
		});
	}
	if (!/^[A-Z][A-Z0-9]*$/.test(String(spec.id_prefix))) {
		findings.push({ where, problem: "bad id_prefix" });
	}
	if (!Array.isArray(spec.fields)) {
		findings.push({ where, problem: "fields is not a list" });
	}
	return findings;
}

export function readRegistry(repoRoot: string): Registry {
	return JSON.parse(
		readFileSync(join(repoRoot, REGISTRY_PATH), "utf8"),
	) as Registry;
}

function listFiles(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...listFiles(path));
		else out.push(path);
	}
	return out.sort();
}

function checkRegistry(repoRoot: string, registry: Registry): Finding[] {
	const findings: Finding[] = [];
	if (!Array.isArray(registry.sets) || registry.sets.length === 0) {
		return [{ where: REGISTRY_PATH, problem: "no row sets registered" }];
	}
	const names = new Set<string>();
	const prefixes = new Set<string>();
	for (const spec of registry.sets) {
		findings.push(...checkSpec(spec, `${REGISTRY_PATH}:${spec.name}`));
		if (names.has(spec.name) || prefixes.has(spec.id_prefix)) {
			findings.push({
				where: REGISTRY_PATH,
				problem: `duplicate set ${spec.name}`,
			});
		}
		names.add(spec.name);
		prefixes.add(spec.id_prefix);
	}
	const registered = new Set(registry.sets.map((spec) => spec.file));
	for (const path of listFiles(join(repoRoot, REBUILD_DIR, "rows"))) {
		const file = relative(join(repoRoot, REBUILD_DIR), path);
		if (!registered.has(file)) {
			findings.push({
				where: `${REBUILD_DIR}/${file}`,
				problem: "unregistered row set",
			});
		}
	}
	return findings;
}

/**
 * The fixed patterns apply to every line. The machine's names apply only to
 * lines the checkout adds to the default branch: a word that is already
 * public there is not this machine's leak, and a suite that failed on it
 * would depend on who runs it.
 */
function checkPrivacy(
	repoRoot: string,
	ctx: PrivacyContext,
	readBase: BaseReader,
): Finding[] {
	const findings: Finding[] = [];
	const files = listFiles(join(repoRoot, REBUILD_DIR));
	for (const path of files) {
		const where = relative(repoRoot, path);
		const text = readFileSync(path, "utf8");
		findings.push(...patternFindings(text, where));
		findings.push(
			...nameFindings(addedLines(text, readBase(where)), where, ctx),
		);
	}
	return findings;
}

/** Validate every registered row set and every file under rebuild/. */
export function validateRebuildData(
	repoRoot: string,
	ctx: PrivacyContext = machinePrivacyContext(),
	readBase: BaseReader = gitBaseReader(repoRoot),
): { sets: Map<string, Row[]>; findings: Finding[] } {
	const sets = new Map<string, Row[]>();
	if (!existsSync(join(repoRoot, REGISTRY_PATH))) {
		return {
			sets,
			findings: [{ where: REGISTRY_PATH, problem: "missing registry" }],
		};
	}
	const registry = readRegistry(repoRoot);
	const findings = checkRegistry(repoRoot, registry);
	const decisions = readDecisions(repoRoot);
	findings.push(
		...decisionTableFindings(repoRoot, decisions, registry.sets ?? []),
	);
	for (const spec of registry.sets ?? []) {
		const result = validateRowSetFile(repoRoot, spec, decisions);
		sets.set(spec.name, result.rows);
		findings.push(...result.findings);
	}
	findings.push(...checkPrivacy(repoRoot, ctx, readBase));
	return { sets, findings };
}
