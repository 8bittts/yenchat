// The apps a guest run may install, by their digests: the pinned release and the
// signed copy of the candidate that the receipt names (`signed-candidate.ts`).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CandidateIdentity } from "./candidate-builds";
import type { AppKind } from "./guest-survival";
import { signedCandidate } from "./signed-candidate";

export const OWNER = "_docs/16-rebuild.md";
/** The longest pause the counter may have across a transition. */
export const COUNTER_GAP_SECONDS = 5;

/** The candidate that a guest run installs, by the digests a record states. */
export type CandidatePin = Pick<
	CandidateIdentity,
	"tar_sha256" | "manifest_sha256" | "commit" | "executable_sha256"
>;

export interface Pins {
	release: { dmg_sha256: string; version: string; executable_sha256: string };
	/** The one build a guest run may install: the signed copy (`signed-candidate.ts`). */
	candidate: CandidatePin;
}

function readJson<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

/** The pinned release: `rebuild/reference.json` and its captured bundle. */
export function releasePins(root: string): Pins["release"] {
	const ref = readJson<{ release: { sha256: string; version: string } }>(
		root,
		"rebuild/reference.json",
	);
	const files = readFileSync(
		join(root, "rebuild/captures/reference-artifact-files.jsonl"),
		"utf8",
	)
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as { path: string; sha256?: string });
	const releaseExe = files.find((f) => f.path === "Contents/MacOS/yen")?.sha256;
	if (!releaseExe) throw new Error("a pinned executable digest is missing");
	return {
		dmg_sha256: ref.release.sha256,
		version: ref.release.version,
		executable_sha256: releaseExe,
	};
}

/** The pinned release and the candidate of the guest runs, which is the signed copy that the receipt names (`signed-candidate.ts`). */
export function readPins(root: string): Pins {
	const b = signedCandidate(root);
	const candidate: CandidatePin = {
		tar_sha256: b.tar_sha256,
		manifest_sha256: b.manifest_sha256,
		commit: b.commit,
		executable_sha256: b.executable_sha256,
	};
	return { release: releasePins(root), candidate };
}

export function expectedExe(pins: Pins, kind: AppKind): string {
	return kind === "release"
		? pins.release.executable_sha256
		: pins.candidate.executable_sha256;
}
