import stable from "@/public/stable/version.json";
import { assertValidReleaseVersion } from "./version-format";

/** The current release, from the one version source. */
export function getVersion(): string {
	assertValidReleaseVersion(stable.version);
	return stable.version;
}
