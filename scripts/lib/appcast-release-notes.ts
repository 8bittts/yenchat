// Prints the plain-text release notes the appcast carries for one version:
// the customer line in RELEASE_COPY, else the version.json `notes` given as the
// second argument. Exits 1 when both are empty, so the feed never ships without
// notes. Usage: bun scripts/lib/appcast-release-notes.ts <version> <notes>
import { RELEASE_COPY } from "../../lib/release-notes/release-notes-copy";

export function appcastReleaseNotes(
	version: string,
	fallbackNotes: string,
	copy: Record<string, string> = RELEASE_COPY,
): string | null {
	const text = (copy[version] ?? "").trim() || fallbackNotes.trim();
	return text === "" ? null : text;
}

if (import.meta.main) {
	const [version = "", fallback = ""] = process.argv.slice(2);
	if (version.trim() === "") {
		console.error("appcast-release-notes: missing version argument");
		process.exit(1);
	}
	const text = appcastReleaseNotes(version, fallback);
	if (text === null) {
		console.error(
			`appcast-release-notes: no RELEASE_COPY entry and no version.json notes for ${version}`,
		);
		process.exit(1);
	}
	process.stdout.write(`${text}\n`);
}
