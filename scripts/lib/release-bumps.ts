/** A build as the commit that set its version names it. */
export interface Bump {
	version: string;
	/** The day of that commit, `YYYY-MM-DD`. */
	day: string;
	summary: string;
}

// Subject shape: "v1.136: Ghostty terminal-search fingerprint fix [deploy]"
const BUMP = /^v(\d+\.\d+(?:\.\d+)?):\s*(.+?)\s*(?:\[deploy\])?\s*$/;

/**
 * The builds of a `git log --format=%ad%x09%s`, newest commit first, and how
 * many other commits it holds. The first commit with `[deploy]` shipped a
 * build; one without it only set the version, and counts until such a one exists.
 */
export function readBumps(log: string): { bumps: Bump[]; skipped: number } {
	const lines = log.split("\n").filter(Boolean).reverse();
	const shipped = (line: string) => Number(line.endsWith("[deploy]"));
	lines.sort((a, b) => shipped(b) - shipped(a));
	const first = new Map<string, Bump>();
	let skipped = 0;
	for (const line of lines) {
		const [day = "", subject = ""] = line.split("\t");
		const [, version, summary] = BUMP.exec(subject) ?? [];
		if (!version || !summary) skipped++;
		else if (!first.has(version)) first.set(version, { version, day, summary });
	}
	return { bumps: [...first.values()], skipped };
}
