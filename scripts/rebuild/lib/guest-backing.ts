// Which facts of the Phase 1 runtime capture (`rebuild/captures/reference-runtime.json`,
// provisional) the guest runs now back (`_docs/16-rebuild.md` → Reference
// runs in the guest). A fact is backed only when every run it needs shows it;
// the rest stay provisional with what they still need.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";

export const PROBES_DIR = "rebuild/guest/probes";

export interface BackingRun {
	id: string;
	sessions: boolean;
	fixture: string;
	config: string[];
	version: unknown;
	endedBy: unknown;
	windows: string[];
	atEnd: string[];
	afterEnd: string[];
	sockets: string[];
}

export interface ProbeRecord {
	path: string;
	sha256: string;
	probe: string;
	installer_seen: boolean;
	installer_seen_seconds: number | null;
	probe_exit: number;
}

/** The committed probe records; an absent folder means no probe ran. */
export function readProbes(root: string): ProbeRecord[] {
	const dir = join(root, PROBES_DIR);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((name) => {
			const text = readFileSync(join(dir, name), "utf8");
			const r = JSON.parse(text) as Record<string, unknown>;
			if (typeof r.installer_seen !== "boolean" || typeof r.probe !== "string")
				throw new Error(`${name}: probe record without a result`);
			return {
				path: `${PROBES_DIR}/${name}`,
				sha256: sha256(text),
				probe: r.probe,
				installer_seen: r.installer_seen,
				installer_seen_seconds:
					(r.installer_seen_seconds as number | null) ?? null,
				probe_exit: Number(r.probe_exit),
			};
		});
}

interface Fact {
	fact: string;
	backed: boolean;
	runs: string[];
	basis: string;
	still_needs: string | null;
}

const ids = (runs: BackingRun[]) => runs.map((r) => r.id).sort();

function backedWhen(
	fact: string,
	runs: BackingRun[],
	ok: (r: BackingRun) => boolean,
	basis: string,
): Fact {
	const backed = runs.length > 0 && runs.every(ok);
	return {
		fact,
		backed,
		runs: ids(runs),
		basis,
		still_needs: backed ? null : "a guest run that shows it",
	};
}

/** The per-fact backing of the Phase 1 runtime capture. */
export function runtimeBacking(
	runs: BackingRun[],
	reconciled: boolean,
): Record<string, unknown> {
	const plain = runs.filter((r) => r.config.length === 0);
	const off = plain.filter((r) => !r.sessions);
	const on = plain.filter((r) => r.sessions);
	const facts: Fact[] = [
		backedWhen(
			"launch.launched",
			plain,
			(r) => r.version === "1.313" && r.endedBy === "term",
			"each run read the pid, bundle path and version 1.313 back and ended the app by SIGTERM to that pid",
		),
		backedWhen(
			"launch.window_created",
			plain,
			(r) => r.windows.includes("YEN"),
			"the guest window list showed an on-screen YEN window at the end sample",
		),
		backedWhen(
			"process.descendants (sessions off)",
			off,
			(r) => r.atEnd.includes("yen>login") && r.atEnd.includes("login>zsh"),
			"the app's process tree was yen > login > zsh",
		),
		backedWhen(
			"process.descendants (sessions on)",
			on,
			(r) =>
				r.atEnd.includes("yen>login") &&
				r.atEnd.some((p) => /^login>zmx-/.test(p)),
			"the app's process tree was yen > login > zmx client > zmx daemon > zsh",
		),
		backedWhen(
			"sockets (sessions on)",
			on,
			(r) => r.sockets.some((s) => s.startsWith("$HOME/.local/state/yen/zmx/")),
			"lsof showed the zmx daemon's socket under $HOME/.local/state/yen/zmx",
		),
		backedWhen(
			"sockets (sessions off)",
			off,
			(r) => r.sockets.length === 0,
			"lsof showed no Unix socket path held by the app's processes",
		),
		backedWhen(
			"cleanup.descendants_left (sessions off)",
			off,
			(r) => r.afterEnd.length === 0,
			"no process of the app's tree was left after it ended",
		),
		{
			fact: "state written (files, preference keys, keychain items)",
			backed: reconciled && plain.length > 0,
			runs: ids(plain),
			basis:
				"every written item matched an upgrade-state row, a guest-written-state row or an exemption",
			still_needs: reconciled ? null : "a reconciliation with no finding",
		},
	];
	const unbacked = [
		[
			"launch.front_app_before and front_app_after",
			"the guest's front app was not sampled; Setup Assistant covers the screen at every login, so it needs a person to clear it",
		],
		[
			"shell.environment_names and shell.identity",
			"the guest runs have no probe shell; they need a shell probe in a pane, which does not need pixels",
		],
		[
			"window contents and the Accessibility prompt answer",
			"the guest cannot capture its own screen and no script answers a dialog, so these need pixels or a person",
		],
	].map(([fact, still]) => ({
		fact,
		backed: false,
		runs: [],
		basis: "not shown by a guest run",
		still_needs: still,
	}));
	return {
		capture: "rebuild/captures/reference-runtime.json",
		capture_provisional_flag:
			"stays true: the record is 04-capture-runtime.ts output from the operator's Mac, and only its facts listed backed here are confirmed by guest runs",
		facts: [...facts, ...unbacked],
	};
}
