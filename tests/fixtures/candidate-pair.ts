import { join } from "node:path";
import {
	type AdmittedBuild,
	admittedBuilds,
} from "../../scripts/rebuild/lib/candidate-builds";
import {
	type CandidatePin,
	type Pins,
	releasePins,
} from "../../scripts/rebuild/lib/guest-survival-check";
import { standInCopy } from "./signed-copy";

/**
 * Two real builds of one commit, for the rules about a later build of the
 * candidate (`lib/candidate-builds.ts`): the receipts, the bundle records, the
 * signature records and the host list of an earlier candidate. The tree's own
 * candidate has one build. Its `signed.json` is the receipt `standIn` gives for
 * the first build, so a tree made of these files has a guest candidate.
 */
export const PAIR_ROOT = join(import.meta.dir, "candidate-pair");

export const pinOf = (b: AdmittedBuild): CandidatePin => ({
	tar_sha256: b.tar_sha256,
	manifest_sha256: b.manifest_sha256,
	commit: b.commit,
	executable_sha256: b.executable_sha256,
});

/** The tree's pinned release with the stand-in signed copy of the pair's first build, and the second build beside it. */
export function pairPins(root: string): Pins {
	const second = admittedBuilds(PAIR_ROOT)[1];
	if (!second) throw new Error("no pair of builds");
	const candidate = pinOf(standInCopy(PAIR_ROOT));
	return {
		release: releasePins(root),
		candidate,
		builds: [candidate, pinOf(second)],
	};
}

/** The tree's pinned release with the stand-in signed copy of its own candidate. */
export function copyPins(root: string): Pins {
	const candidate = pinOf(standInCopy(root));
	return { release: releasePins(root), candidate, builds: [candidate] };
}
