// The signature facts of a signed bundle that `57-host-bundle.ts` does not
// record (`_docs/16-rebuild.md` → Phase 3 exit check): for the app and each
// nested code item, the signing identifier, the signature kind, the team, the
// code-directory flags, the designated requirement and one digest per
// entitlement key. A bundle is only read, with `codesign -d`; no file inside
// it is executed.
//
// Nothing private is recorded: a team identifier becomes a digest, the
// designated requirement keeps its form with each cdhash and team value
// replaced, and an entitlement keeps its key and the digest of its value.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";

/** One signed code item of a bundle. */
export interface CodeItem {
	/** Path inside the bundle; "" is the bundle itself. */
	path: string;
	identifier: string;
	/** `adhoc`, `developer-id` or `other`. */
	signature: string;
	/** `none`, or the digest of the team identifier. */
	team: string;
	/** The code-directory flag names, such as `adhoc,runtime`. */
	flags: string;
	/** The designated requirement with each cdhash and team value replaced. */
	requirement: string;
	/** One `sha256:` digest per entitlement key. */
	entitlements: Record<string, string>;
}

/** Bundle extensions whose root is a code item; their main executable is not listed again. */
const BUNDLE_EXT = /\.(app|xpc|framework|plugin|appex)$/;

/** A bundle's main executable: `Contents/MacOS/<name>`, or a framework's `Versions/<v>/<name>`. */
export function isMainExecutable(path: string): boolean {
	if (/(^|\/)Contents\/MacOS\/[^/]+$/.test(path)) return true;
	const m = /([^/]+)\.framework\/Versions\/[^/]+\/([^/]+)$/.exec(path);
	return m !== null && m[1] === m[2];
}

/**
 * The code items of a bundle, from the Mach-O paths of its recorded snapshot:
 * the bundle itself, each nested bundle that holds a Mach-O file, and each
 * Mach-O file that is not a bundle's main executable.
 */
export function codeItems(machoPaths: string[]): string[] {
	const out = new Set<string>([""]);
	for (const path of machoPaths) {
		const parts = path.split("/");
		let owner: string | null = null;
		for (let i = parts.length - 2; i >= 0; i--) {
			if (BUNDLE_EXT.test(parts[i] as string)) {
				owner = parts.slice(0, i + 1).join("/");
				break;
			}
		}
		if (owner) out.add(owner);
		if (!isMainExecutable(path)) out.add(path);
	}
	return [...out].sort();
}

/** Replace each cdhash and team value of a requirement, so the text names its form only. */
export function requirementForm(text: string): string {
	return text
		.replace(/cdhash H"[0-9a-f]+"/g, 'cdhash H"<cdhash>"')
		.replace(/(subject\.OU\]?\s*=\s*)"?[A-Z0-9]+"?/g, "$1<team>")
		.trim();
}

/** Parse the `codesign -d -r- -vv` text of one item. */
export function parseDisplay(
	text: string,
): Omit<CodeItem, "path" | "entitlements"> {
	const line = (name: string): string | undefined =>
		new RegExp(`^${name}=(.*)$`, "m").exec(text)?.[1]?.trim();
	const flags = /flags=0x[0-9a-f]+\(([^)]*)\)/.exec(text)?.[1] ?? "none";
	const authority = line("Authority") ?? "";
	let signature = "other";
	if (line("Signature") === "adhoc") signature = "adhoc";
	else if (authority.startsWith("Developer ID Application:"))
		signature = "developer-id";
	const team = line("TeamIdentifier");
	const dr = /designated => (.*)$/m.exec(text)?.[1] ?? "";
	return {
		identifier: line("Identifier") ?? "",
		signature,
		team: !team || team === "not set" ? "none" : `sha256:${sha256(team)}`,
		flags,
		requirement: requirementForm(dr),
	};
}

/** One digest per entitlement key; the `sha256:` prefix keeps a digest from reading as a secret. */
export function entitlementDigests(
	ents: Record<string, unknown>,
): Record<string, string> {
	return Object.fromEntries(
		Object.keys(ents)
			.sort()
			.map((k) => [k, `sha256:${sha256(canonicalJson(ents[k]))}`]),
	);
}

function codesign(args: string[]): { status: number; out: string } {
	const r = spawnSync("/usr/bin/codesign", args, {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
}

function entitlementsOf(full: string): Record<string, unknown> {
	const r = spawnSync(
		"/usr/bin/codesign",
		["-d", "--entitlements", "-", "--xml", full],
		{ maxBuffer: 64 * 1024 * 1024 },
	);
	if (r.status !== 0)
		throw new Error(`codesign --entitlements ${full}: exit ${r.status}`);
	if (r.stdout.length === 0) return {};
	const j = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], {
		input: r.stdout,
		encoding: "utf8",
	});
	if (j.status !== 0) throw new Error(`plutil: ${full}: ${j.stderr}`);
	return JSON.parse(j.stdout) as Record<string, unknown>;
}

/** Read one code item; a missing path or an unreadable signature throws. */
export function readItem(bundle: string, path: string): CodeItem {
	const full = path === "" ? bundle : join(bundle, path);
	if (!existsSync(full)) throw new Error(`${full}: missing`);
	const r = codesign(["-d", "-r-", "-vv", full]);
	if (r.status !== 0 || !/^Identifier=/m.test(r.out))
		throw new Error(`codesign -d ${full}: exit ${r.status}`);
	return {
		path,
		...parseDisplay(r.out),
		entitlements: entitlementDigests(entitlementsOf(full)),
	};
}

export function readBundle(bundle: string, items: string[]): CodeItem[] {
	return items.map((p) => readItem(bundle, p));
}

/** The fields compared per item, in key order. */
export const SIGN_FIELDS = [
	"identifier",
	"signature",
	"team",
	"flags",
	"requirement",
] as const;

/** A signature difference: `sig:<path>#<field>`, `ent:<path>#<key>` or `item:<path>`. */
export interface SignDifference {
	key: string;
	host: string | null;
	reference: string | null;
}

function itemDifferences(h: CodeItem, r: CodeItem): SignDifference[] {
	const out: SignDifference[] = [];
	for (const f of SIGN_FIELDS)
		if (h[f] !== r[f])
			out.push({ key: `sig:${h.path}#${f}`, host: h[f], reference: r[f] });
	const keys = new Set([
		...Object.keys(h.entitlements),
		...Object.keys(r.entitlements),
	]);
	for (const k of [...keys].sort()) {
		const a = h.entitlements[k] ?? null;
		const b = r.entitlements[k] ?? null;
		if (a !== b)
			out.push({
				key: `ent:${h.path}#${k}`,
				host: a === null ? "absent" : "present",
				reference: b === null ? "absent" : "present",
			});
	}
	return out;
}

/** Compare the two bundles' code items path by path. */
export function signDifferences(
	host: CodeItem[],
	reference: CodeItem[],
): SignDifference[] {
	const byRef = new Map(reference.map((i) => [i.path, i]));
	const byHost = new Map(host.map((i) => [i.path, i]));
	const paths = [...new Set([...byHost.keys(), ...byRef.keys()])].sort();
	return paths.flatMap((p): SignDifference[] => {
		const h = byHost.get(p);
		const r = byRef.get(p);
		if (!h || !r)
			return [
				{
					key: `item:${p}`,
					host: h ? "present" : null,
					reference: r ? "present" : null,
				},
			];
		return itemDifferences(h, r);
	});
}

/**
 * A recorded cause: `key` is exact, or a glob whose `*` matches any text
 * without `#`; `host` and `reference`, when set, must equal the difference's
 * values, so a cause for an ad-hoc host never covers another kind of change.
 */
export interface SignCause {
	key: string;
	host?: string | undefined;
	reference?: string | undefined;
	cause: string;
}

function keyMatches(pattern: string, key: string): boolean {
	if (!pattern.includes("*")) return pattern === key;
	const re = new RegExp(
		`^${pattern
			.split("*")
			.map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
			.join("[^#]*")}$`,
	);
	return re.test(key);
}

export function causeMatches(c: SignCause, d: SignDifference): boolean {
	if (!keyMatches(c.key, d.key)) return false;
	if (c.host !== undefined && c.host !== d.host) return false;
	return c.reference === undefined || c.reference === d.reference;
}

/** A difference no cause covers, an entitlement cause given by glob, an empty cause, and a cause that covers nothing. */
export function signFindings(
	diffs: SignDifference[],
	causes: SignCause[],
): string[] {
	const out: string[] = [];
	for (const c of causes) {
		if (!c.cause.trim()) out.push(`cause for ${c.key} is empty`);
		if (c.key.startsWith("ent:") && c.key.includes("*"))
			out.push(`cause for ${c.key}: an entitlement cause names one key`);
		if (!diffs.some((d) => causeMatches(c, d)))
			out.push(`stale signature cause ${c.key}`);
	}
	for (const d of diffs)
		if (!causes.some((c) => causeMatches(c, d)))
			out.push(
				`unexplained signature difference ${d.key} (host ${d.host}, reference ${d.reference})`,
			);
	return out;
}
