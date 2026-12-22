// The app in the notarized image against the app that was tested
// (`_docs/16-rebuild.md` → From a commit to a candidate ready for signing).
// The release signs the candidate archive a second time, because a guest copy
// has no secure timestamp and Apple refuses one without. The signed copy's
// receipt proves what the gates judged and the guest ran, so the app that ships
// must equal it in everything but the signatures.

import { canonicalJson } from "../../lib/rebuild-data";
import type { CandidateBuild } from "./candidate-builds";
import type { BundleEntry } from "./candidate-root-build";
import {
	type SignedItem,
	type SignedReceipt,
	signedManifest,
} from "./signed-candidate";

/** What `09-signed-candidate.ts --shipped` reads from the app. */
export interface ShippedFacts {
	manifest: BundleEntry[];
	modes_sha256: string;
	/** Each Mach-O file's digest without its signature (`unsignedMaskedDigest`). */
	unsigned: Record<string, string>;
	items: SignedItem[];
	secure_timestamps: number;
	/** Whether `codesign --verify --deep --strict` accepts the app. */
	verified: boolean;
}

const same = (a: unknown, b: unknown): boolean =>
	canonicalJson(a) === canonicalJson(b);

function fileFindings(
	f: ShippedFacts,
	r: SignedReceipt,
	build: CandidateBuild,
): string[] {
	const changed = new Map(r.changed.map((c) => [c.path, c]));
	const tested = signedManifest(build.receipt.bundle_manifest, r.changed);
	const shipped = new Map(f.manifest.map((e) => [e.path, e]));
	const out: string[] = [];
	for (const want of tested) {
		const got = shipped.get(want.path);
		shipped.delete(want.path);
		const c = changed.get(want.path);
		if (!got) out.push(`${want.path}: missing`);
		else if (c ? got.type !== "file" : !same(got, want))
			out.push(`${want.path}: not the file that was tested`);
		else if (
			c?.kind === "macho" &&
			(!c.unsigned_masked_sha256 ||
				f.unsigned[c.path] !== c.unsigned_masked_sha256)
		)
			out.push(`${c.path}: other code than was tested`);
	}
	for (const path of shipped.keys()) out.push(`${path}: not in the tested app`);
	return out;
}

function signatureFindings(f: ShippedFacts, r: SignedReceipt): string[] {
	const got = new Map(f.items.map((i) => [i.path, i]));
	const out = r.items
		.filter((i) => !same(got.get(i.path) ?? null, i))
		.map(
			(i) =>
				`${i.path || "the app"}: other signature facts than the tested app`,
		);
	if (f.secure_timestamps !== r.items.length)
		out.push(
			`${f.secure_timestamps} of ${r.items.length} signatures have a secure timestamp`,
		);
	if (!f.verified) out.push("codesign refuses the app");
	return out;
}

/** Why the app is not the tested one with new signatures, or an empty list. */
export function shippedFindings(
	f: ShippedFacts,
	r: SignedReceipt,
	build: CandidateBuild,
): string[] {
	return [
		...fileFindings(f, r, build),
		...(f.modes_sha256 === r.modes.archive
			? []
			: ["a file mode differs from the tested app"]),
		...signatureFindings(f, r),
	];
}
