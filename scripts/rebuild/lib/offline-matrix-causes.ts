// Why an offline matrix test fails on 1.313's files
// (`_docs/16-rebuild.md` → Offline rows on both builds): each entry names one
// test and the change after 1.313 that the test covers. A failure with no
// entry, and an entry whose test does not fail, each fail the check.

import type { ReleaseCause } from "./offline-matrix";

const NOTICES = "tests/171-third-party-notices.test.ts";
const NOTICES_CAUSE =
	"1.313's notice file has no section for bash-preexec, which the shell integration bundles; the section came after 1.313, and the test requires it.";

export const RELEASE_CAUSES: ReleaseCause[] = [
	{
		cause: NOTICES_CAUSE,
		file: NOTICES,
		test: "engine and framework components > every third-party file in the engine's resource tree has a license, pinned to its digest",
	},
	{
		cause: NOTICES_CAUSE,
		file: NOTICES,
		test: "engine and framework components > the notice carries every shipped component at its current pin",
	},
];
