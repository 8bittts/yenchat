// The header-against-library version check of the build audit
// (`_docs/16-rebuild.md` → Clean-root builds and maps): compile a probe
// against the headers a root builds with, link it with the library it links,
// run it, and fail when GHOSTTY_VT_VERSION differs from ghostty_version().

import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import {
	parseOutput,
	probeSource,
	runProbe,
	versionDifference,
} from "../32-vt-build-info";

export interface VersionCheck {
	header_version: string | null;
	library_version: string | null;
	/** The difference as a sentence, or null when the two agree. */
	finding: string | null;
}

/** Compile and run the probe in a new folder under `scratch`. */
export function headerLibraryVersion(
	scratch: string,
	headers: string,
	library: string,
): VersionCheck {
	const dir = mkdtempSync(join(scratch, "version-probe-"));
	const values = parseOutput(runProbe(dir, headers, library, probeSource([])));
	return {
		header_version: values.HEADER_GHOSTTY_VT_VERSION?.value ?? null,
		library_version: values.ghostty_version?.value ?? null,
		finding: versionDifference(values),
	};
}
