import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../scripts/lib/rebuild-data";
import {
	identityOf,
	readFirstBuild,
} from "../../scripts/rebuild/lib/candidate-builds";
import type {
	StrippedFile,
	StripRecord,
} from "../../scripts/rebuild/lib/candidate-gates-strip";
import type { GuestRecord } from "../../scripts/rebuild/lib/candidate-parity-guest";
import type { CodeItem } from "../../scripts/rebuild/lib/host-exit-sign";
import { codeItems } from "../../scripts/rebuild/lib/host-exit-sign";
import {
	type ChangedFile,
	copyOf,
	type SignedReceipt,
	STRIPPED,
	signedManifest,
} from "../../scripts/rebuild/lib/signed-candidate";

const REPO = join(import.meta.dir, "../..");
const read = <T>(path: string): T =>
	JSON.parse(readFileSync(path, "utf8")) as T;

/** The strip the candidate gates recorded for this build, or one with invented digests. */
function strips(
	root: string,
	digest: (path: string) => string,
): StrippedFile[] {
	const gates = join(root, "rebuild/build/gates/candidate-gates.json");
	if (existsSync(gates)) return read<{ strip: StripRecord }>(gates).strip.files;
	const facts = { uuid: "U", functions: 9 };
	return STRIPPED.map((path) => ({
		path,
		before: { ...facts, sha256: digest(path), paths: 3 },
		after: { ...facts, sha256: sha256(`stripped ${path}`), paths: 0 },
	}));
}

/**
 * A receipt that proves an invented signed copy of the first build under
 * `root`: every digest of a signed file is made up, and everything else is what
 * the build's records and 1.313's signatures require.
 */
export function standIn(root: string): SignedReceipt {
	const build = readFirstBuild(root);
	const { entries } = build.bundle;
	const list = build.receipt.bundle_manifest;
	const machos = entries.filter((e) => e.type === "macho").map((e) => e.path);
	const strip = strips(
		root,
		(p) => list.find((e) => e.path === p)?.sha256 ?? "",
	).map((s) => ({
		...s,
		unsigned_masked_sha256: sha256(`unsigned ${s.path}`),
	}));
	const changed = entries
		.filter(
			(e) =>
				e.type === "macho" ||
				e.path === "Contents/_CodeSignature/CodeResources",
		)
		.map(
			(e): ChangedFile => ({
				path: e.path,
				kind: e.type === "macho" ? "macho" : "signature",
				size: 7,
				sha256: sha256(`signed ${e.path}`),
				...(e.type === "macho" && {
					unsigned_masked_sha256:
						strip.find((s) => s.path === e.path)?.unsigned_masked_sha256 ??
						e.unsigned_masked_sha256,
				}),
			}),
		);
	const { signatures } = read<{ signatures: { reference: CodeItem[] } }>(
		join(REPO, "rebuild/tracked/host-exit-runs.json"),
	);
	const items = codeItems(machos);
	const modes = sha256("modes");
	return {
		evidence: "executed",
		source: {
			tar_sha256: build.bundle.tar_sha256,
			manifest_sha256: build.receipt.bundle.manifest_sha256,
			commit: build.receipt.commit,
			host_inputs: build.receipt.host_inputs,
		},
		archive: {
			tar_sha256: sha256(`signed ${build.bundle.tar_sha256}`),
			manifest_sha256: sha256(canonicalJson(signedManifest(list, changed))),
		},
		signature: { kind: "Developer ID", secure_timestamps: 0 },
		changed,
		strip,
		modes: { source: modes, archive: modes },
		items: signatures.reference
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

/** The digests of the stand-in copy of the first build under `root`. */
export const standInCopy = (root: string) =>
	copyOf(standIn(root), identityOf(readFirstBuild(root)));

/** A committed probe of the candidate as a run of the stand-in copy would have written it. */
export function probeOfCopy(g: GuestRecord, root: string): GuestRecord {
	if (!g.name.startsWith("cp-")) return g;
	const copy = standInCopy(root);
	const record = JSON.parse(g.text) as {
		built: { candidate: object; host_inputs: object; commit: string };
		steps: { name: string; markers: Record<string, string> }[];
	} & Record<string, unknown>;
	record.built.commit = copy.info_commit;
	record.built.host_inputs = copy.host_inputs;
	record.built.candidate = {
		commit: copy.commit,
		manifest_sha256: copy.manifest_sha256,
		tar_sha256: copy.tar_sha256,
	};
	for (const s of record.steps)
		if (s.name === "install") s.markers.commit = copy.info_commit;
	return { ...g, record, text: JSON.stringify(record) };
}
