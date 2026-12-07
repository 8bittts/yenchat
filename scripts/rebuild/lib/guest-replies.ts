// The reply probes of the guest harness (`_docs/16-rebuild.md` → VT core
// replay → App query replies): at its first prompt the pane shell of the
// release sends each query of `lib/app-replies.ts` to its tty and records
// the reply. The watch prints only counts; the harness copies `replies.txt`
// to local scratch and keeps a reply in the record only when its bytes match
// the query's grammar, so no reply byte reaches a step marker.

import {
	fragmentDigest,
	type Outcome,
	QUERIES,
	queriesDigest,
	READER_WAITS,
	readReplyLines,
} from "./app-replies";
import type { AppProbe } from "./guest-run";

/** The lines of the app watch that report whether the fragment ran to the end. */
export function repliesMarkersScript(dir: string): string {
	return `echo "replies_started=$(test -e "${dir}/replies-started" && echo yes || echo no)"
echo "replies_complete=$(test -e "${dir}/replies-complete" && echo yes || echo no)"
echo "replies_lines=$(if [ -f "${dir}/replies.txt" ]; then grep -c . "${dir}/replies.txt" | tr -d ' '; else echo 0; fi)"
`;
}

export interface RepliesFacts {
	sessions: { probe: "on" | "off"; value: string };
	replies: {
		queries_sha256: string;
		fragment_sha256: string;
		reader_waits: { first: number; quiet: number };
		outcomes: Record<string, Outcome>;
	};
}

/**
 * The reply facts of a reply probe: the sessions preference read back as the
 * probe wrote it, the fragment complete with one line per query, and each
 * reply judged by its grammar. Throws when the watch cannot back them.
 */
export function repliesFactsOf(
	watched: Map<string, string>,
	home: Map<string, string>,
	spec: AppProbe,
	text: string | null,
): RepliesFacts {
	const want = spec.sessions ? "1" : "0";
	if (
		home.get("sessions_type") !== "boolean" ||
		home.get("sessions_value") !== want
	)
		throw new Error(
			`the sessions preference read back ${home.get("sessions_type")}:${home.get("sessions_value")}, not boolean:${want}`,
		);
	if (watched.get("replies_started") !== "yes")
		throw new Error("the pane shell never ran the reply fragment");
	if (watched.get("replies_complete") !== "yes")
		throw new Error("the reply fragment did not finish within the watch");
	if (watched.get("replies_lines") !== String(QUERIES.length))
		throw new Error(
			`the reply file has ${watched.get("replies_lines")} lines, not ${QUERIES.length}`,
		);
	if (text === null) throw new Error("the reply file was not copied");
	return {
		sessions: { probe: spec.sessions ? "on" : "off", value: want },
		replies: {
			fragment_sha256: fragmentDigest(),
			queries_sha256: queriesDigest(),
			reader_waits: { ...READER_WAITS },
			outcomes: readReplyLines(text),
		},
	};
}
