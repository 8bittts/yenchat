// The whole offline judgment of the signed copy's receipt
// (`09-signed-candidate.ts --check`): the proof that every guest reader
// requires (`signed-candidate.ts`), and what needs other records of the tree:
// the signatures of the published release, the strip that the candidate gates
// judged, the tree's host inputs, and no private value.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	privacyFindings,
} from "../../lib/rebuild-data";
import { RECORD_PATH } from "./candidate-gates";
import { type StripRecord, stripList } from "./candidate-gates-strip";
import { type CodeItem, codeItems } from "./code-signatures";
import { type HostInputs, hostInputs } from "./host-inputs";
import {
	buildOfTar,
	derivationFindings,
	identityFindings,
	releaseDifferences,
	releaseFindings,
	SIGNED_RECEIPT,
	type SignedReceipt,
} from "./signed-candidate";
import { releaseIdentity } from "./signed-candidate-run";

/** The signature facts of the published 1.313, read from the release itself. */
export const RELEASE_SIGNATURES = "rebuild/captures/release-signatures.json";

function readJson<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

/** The code items of the published 1.313. */
export function releaseItems(root: string): CodeItem[] {
	const { items } = readJson<{ items: CodeItem[] }>(root, RELEASE_SIGNATURES);
	if (
		items.length === 0 ||
		!items.every((i) => i.signature === "developer-id" && i.team !== "none")
	)
		throw new Error(`${RELEASE_SIGNATURES} holds no signatures of the release`);
	return items;
}

export function signingPolicy(root: string): CodeItem[] {
	const items = releaseItems(root);
	const template = items.find(
		(i) => i.path === "Contents/Resources/bin/yen-svgthumb",
	);
	if (
		template?.identifier !== "yen-svgthumb" ||
		!template.requirement.startsWith('identifier "yen-svgthumb" and ') ||
		template.flags !== "runtime" ||
		Object.keys(template.entitlements).length !== 0
	)
		throw new Error("Missing release helper signing policy");
	return [
		...items,
		{
			...template,
			path: "Contents/Resources/bin/yen-zstd",
			identifier: "yen-zstd",
			requirement: template.requirement.replace('"yen-svgthumb"', '"yen-zstd"'),
		},
	];
}

/** The strip must be the release's list and give the files the candidate gates judged. */
function stripFindings(root: string, r: SignedReceipt): string[] {
	const out: string[] = [];
	const list = stripList(root).sort();
	if (canonicalJson(list) !== canonicalJson(r.strip.map((s) => s.path).sort()))
		out.push("a release strips other files than the receipt names");
	const gates = readJson<{ strip: StripRecord }>(root, RECORD_PATH).strip.files;
	const judgedByPath = new Map(gates.map((file) => [file.path, file]));
	if (judgedByPath.size !== gates.length)
		out.push("the candidate gates list a stripped file more than once");
	for (const s of r.strip) {
		const judged = judgedByPath.get(s.path);
		if (!judged || judged.after.sha256 !== s.after.sha256)
			out.push(`${s.path}: not the stripped file the candidate gates judged`);
	}
	return out;
}

/** Only compare signatures for code the candidate contains. */
function comparedItems(root: string, r: SignedReceipt): CodeItem[] {
	const kept = codeItems(buildOfTar(root, r.source.tar_sha256).machos);
	return signingPolicy(root).filter((i) => kept.includes(i.path));
}

/** A value of the signing certificate, or a path or name of this Mac, in the receipt. */
export function privateFindings(root: string, text: string): string[] {
	const { identity, team } = releaseIdentity(root);
	const owner = /: (.+) \(/.exec(identity)?.[1] ?? identity;
	const values: [string, string][] = [
		[identity, "the certificate's name"],
		[owner, "the certificate's owner"],
		[team, "the team identifier"],
		...releaseItems(root).map((i): [string, string] => [
			i.team.replace("sha256:", ""),
			"the team identifier's digest",
		]),
	];
	const named = values.filter(([v]) => text.includes(v)).map(([, n]) => n);
	const lines = /\b(Authority|TeamIdentifier|Signature)=/.test(text)
		? ["a line of codesign output"]
		: [];
	return [
		...[...new Set(named), ...lines].map((n) => `the receipt holds ${n}`),
		...privacyFindings(text, SIGNED_RECEIPT, machinePrivacyContext()).map(
			(f) => f.problem,
		),
	];
}

/** What holds for a copy whoever signed it. */
function copyFindings(
	root: string,
	r: SignedReceipt,
	now: HostInputs,
): string[] {
	return [
		...derivationFindings(r, buildOfTar(root, r.source.tar_sha256)),
		...stripFindings(root, r),
		...(r.source.host_inputs.sha256 === now.sha256
			? []
			: ["the copy is of other host inputs than this tree holds"]),
	];
}

/** Every reason the receipt is not that of the release-signed copy of this tree's candidate. */
export function checkFindings(
	root: string,
	text: string | null,
	now?: HostInputs,
): string[] {
	if (text === null) return [`${SIGNED_RECEIPT} is missing`];
	const r = JSON.parse(text) as SignedReceipt;
	return [
		...(canonicalJson(r) === text ? [] : ["the receipt is not canonical JSON"]),
		...copyFindings(root, r, now ?? hostInputs(root)),
		...identityFindings(r),
		...releaseFindings(r, comparedItems(root, r)),
		...privateFindings(root, text),
	];
}

/** The only ways in which a copy with no certificate may differ from the release's signatures. */
function adHocDifference(d: {
	key: string;
	host: string | null;
	reference: string | null;
}): boolean {
	const field = d.key.slice(d.key.indexOf("#") + 1);
	const pair = `${d.host}|${d.reference}`;
	if (!d.key.startsWith("sig:")) return false;
	if (field === "identifier")
		// codesign adds the file's hash to a bare file's name when no certificate signs.
		return new RegExp(`^${d.reference}-[0-9a-f]{40}$`).test(d.host ?? "");
	return [
		"signature adhoc|developer-id",
		"flags adhoc,runtime|runtime",
		"team none|release",
		"requirement other|release",
	].includes(`${field} ${pair}`);
}

/** Why a rehearsal does not show that the same run with the release identity would pass. */
export function rehearsalFindings(
	root: string,
	r: SignedReceipt,
	now?: HostInputs,
): string[] {
	const out = copyFindings(root, r, now ?? hostInputs(root));
	if (r.signature.kind !== "ad hoc")
		out.push(`the rehearsal's signature is ${r.signature.kind}, not ad hoc`);
	for (const d of releaseDifferences(r, comparedItems(root, r)))
		if (!adHocDifference(d))
			out.push(
				`unexpected signature difference ${d.key} (${d.host}, release ${d.reference})`,
			);
	if (identityFindings(r).length === 0)
		out.push("the identity rule accepts a copy with no certificate");
	return out;
}
