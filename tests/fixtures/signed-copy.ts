import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../../scripts/lib/rebuild-data";
import {
	type CandidateIdentity,
	identityOf,
	readBuild,
} from "../../scripts/rebuild/lib/candidate-builds";
import {
	type StrippedFile,
	type StripRecord,
	stripList,
} from "../../scripts/rebuild/lib/candidate-gates-strip";
import { codeItems } from "../../scripts/rebuild/lib/code-signatures";
import {
	type CandidatePin,
	type Pins,
	releasePins,
} from "../../scripts/rebuild/lib/guest-survival-check";
import {
	type ChangedFile,
	copyOf,
	SIGNED_RECEIPT,
	type SignedReceipt,
	signedManifest,
} from "../../scripts/rebuild/lib/signed-candidate";
import { releaseItems } from "../../scripts/rebuild/lib/signed-candidate-check";

const read = <T>(path: string): T =>
	JSON.parse(readFileSync(path, "utf8")) as T;

/** The files a release strips: as the candidate gates recorded each, or with invented digests. */
function strips(
	root: string,
	digest: (path: string) => string,
): StrippedFile[] {
	const gates = join(root, "rebuild/build/gates/candidate-gates.json");
	const judged = existsSync(gates)
		? read<{ strip: StripRecord }>(gates).strip.files
		: [];
	const facts = { uuid: "U", spare_names: 9 };
	return stripList(root).map(
		(path) =>
			judged.find((f) => f.path === path) ?? {
				path,
				before: { ...facts, sha256: digest(path), paths: 3 },
				after: {
					uuid: "U",
					spare_names: 0,
					sha256: sha256(`stripped ${path}`),
					paths: 0,
				},
			},
	);
}

/**
 * A receipt that proves an invented signed copy of the candidate's build under
 * `root`: every digest of a signed file is made up, and everything else is what
 * the build's records and 1.313's signatures require.
 */
export function standIn(root: string): SignedReceipt {
	const build = readBuild(root);
	const list = build.receipt.bundle_manifest;
	const strip = strips(
		root,
		(p) => list.find((e) => e.path === p)?.sha256 ?? "",
	).map((s) => ({
		...s,
		unsigned_masked_sha256: sha256(`unsigned ${s.path}`),
	}));
	const changed = list
		.filter(
			(e) =>
				build.machos.includes(e.path) ||
				e.path === "Contents/_CodeSignature/CodeResources",
		)
		.map((e): ChangedFile => {
			const signed = {
				path: e.path,
				size: 7,
				sha256: sha256(`signed ${e.path}`),
			};
			if (!build.machos.includes(e.path))
				return { ...signed, kind: "signature" };
			const built = sha256(`built ${e.path}`);
			return {
				...signed,
				kind: "macho",
				built_unsigned_masked_sha256: built,
				unsigned_masked_sha256:
					strip.find((s) => s.path === e.path)?.unsigned_masked_sha256 ?? built,
			};
		});
	const items = codeItems(build.machos);
	const modes = sha256("modes");
	return {
		evidence: "executed",
		source: {
			tar_sha256: build.pack.tar_sha256,
			manifest_sha256: build.receipt.bundle.manifest_sha256,
			commit: build.receipt.commit,
			host_inputs: build.receipt.host_inputs,
		},
		archive: {
			tar_sha256: sha256(`signed ${build.pack.tar_sha256}`),
			manifest_sha256: sha256(canonicalJson(signedManifest(list, changed))),
		},
		signature: { kind: "Developer ID", secure_timestamps: 0 },
		changed,
		strip,
		modes: { source: modes, archive: modes },
		items: releaseItems(root)
			.filter((i) => items.includes(i.path))
			.map((i) => ({ ...i, team: "release", requirement: "release" })),
		order: [...items]
			.sort(
				(a, b) => b.split("/").length - a.split("/").length || (a < b ? -1 : 1),
			)
			.filter((p) => p !== "")
			.concat(""),
		codesign: { calls: 45, signatures: items.length, limit_seconds: 60 },
		verified: { unpacked: true, hfs_image: true, copied_from_image: true },
		sandbox: {
			network_refused: true,
			apple_tools_refused: true,
			write_refused: true,
		},
		launch_services: { unregistered: 0, remaining: 0 },
	};
}

/** The digests of the stand-in copy of the candidate's build under `root`. */
export const standInCopy = (root: string) =>
	copyOf(standIn(root), identityOf(readBuild(root)));

export const pinOf = (b: CandidateIdentity): CandidatePin => ({
	tar_sha256: b.tar_sha256,
	manifest_sha256: b.manifest_sha256,
	commit: b.commit,
	executable_sha256: b.executable_sha256,
});

/** The tree's pinned release with the stand-in signed copy of its candidate. */
export const copyPins = (root: string): Pins => ({
	release: releasePins(root),
	candidate: pinOf(standInCopy(root)),
});

/** The files a guest reader takes its pins from, copied from `root` to `tree`, with the stand-in's receipt. */
export function putPins(root: string, tree: string): void {
	for (const path of [
		"rebuild/reference.json",
		"rebuild/captures/reference-artifact-files.jsonl",
		"rebuild/build/candidate/root.json",
		"rebuild/build/candidate/pack.json",
		"rebuild/build/candidate/audit.json",
	]) {
		mkdirSync(dirname(join(tree, path)), { recursive: true });
		copyFileSync(join(root, path), join(tree, path));
	}
	writeFileSync(join(tree, SIGNED_RECEIPT), canonicalJson(standIn(root)));
}
