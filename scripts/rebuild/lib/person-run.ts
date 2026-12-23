// One group of person checks from its first look at the Mac to its last
// (`_docs/16-rebuild.md` → Person checks). The order is the safety rule: refuse
// before anything starts, then whatever ends the steps, quit the copy, put its
// preferences back, and compare the operator's state. `Host` is the Mac, so a
// test can stand in for it.

import { throwIfInterrupted, uninterrupted } from "./interrupt";
import { GROUPS, IDLE_SECONDS, type PersonRun } from "./person-checks";

/** Ends the whole group: the operator is back, macOS asks something, or the pid is another process. */
export class Stop extends Error {}

export interface Here {
	/** Seconds since somebody touched the keyboard or the pointer. */
	idle: number;
	locked: boolean;
	/** The process whose question macOS shows, or "". */
	prompt: string;
	/** Whether this process may use Accessibility. */
	trusted: boolean;
	/** How often the clipboard changed since login; its content is never read. */
	clipboard: number;
	/** Whether this is a virtual Mac, which holds nothing of the operator. */
	virtual: boolean;
}

export interface Host {
	here(): Here;
	/** The app that would run; throws when it is not the candidate. */
	identify(): { commit: string; code: string };
	/** The pids that already run an app of the same name. */
	running(): number[];
	/** Wait until a run of `seconds` meets no session check of the operator's YEN; keep the copy's preferences, then empty them. */
	savePrefs(seconds: number): void;
	restorePrefs(): boolean;
	/** The names of the copy's preferences now. */
	keys(): string[];
	/** Make the fixture and take the guards' snapshots. */
	begin(): void;
	quit(): Promise<string>;
	/** End what the run left, compare the operator's state, remove the fixture. */
	end(): string[];
}

/** Why a group may not start now, or "". */
export function startRefusal(
	here: Here,
	running: number[],
	guest = false,
): string {
	if (guest && !here.virtual)
		return "it uses the clipboard, so it starts only in a virtual Mac";
	if (here.locked) return "the screen is locked, so no window would open";
	if (here.idle < IDLE_SECONDS)
		return `somebody used the Mac ${here.idle} s ago; it must be idle for ${IDLE_SECONDS} s`;
	if (here.prompt)
		return `a prompt of ${here.prompt} shows; only a person may answer it`;
	if (!here.trusted)
		return "the app that runs this script has no Accessibility permission";
	if (running.length > 0)
		return `a verify copy already runs (pid ${running.join(", ")}); wait for its session`;
	return "";
}

/**
 * Whether nobody touched the Mac: idle for the whole limit, or since the last
 * event that the group itself sent, because a posted click may reset the clock.
 */
export function stillIdle(here: Here, ownEvent: number, now: number): boolean {
	const limit =
		ownEvent > 0 ? Math.min(IDLE_SECONDS, now - ownEvent - 1) : IDLE_SECONDS;
	return here.idle >= limit;
}

/** What the steps of a group write down. */
export class Notes {
	readonly values: Record<string, string> = {};
	readonly faults: Record<string, string> = {};

	see(key: string, value: string | number): void {
		this.values[key] = String(value).replace(/\s+/g, " ").trim();
	}

	/** One row's steps: a failure is the row's, and the next row still runs. */
	async row(id: string, steps: () => Promise<void>): Promise<void> {
		try {
			await steps();
		} catch (error) {
			if (error instanceof Stop) throw error;
			throwIfInterrupted();
			this.faults[id] = (error as Error).message.split("\n")[0] ?? "failed";
		}
	}
}

export type Steps = (notes: Notes) => Promise<void>;

/** Run one group; whatever ends it, the copy ends and its preferences return. */
export async function runGroup(
	id: string,
	host: Host,
	steps: Steps,
): Promise<PersonRun> {
	const group = GROUPS[id];
	if (!group) throw new Error(`no group ${id}`);
	const { commit, code } = host.identify();
	const here = host.here();
	const refusal = startRefusal(here, host.running(), group.guest);
	if (refusal) throw new Error(refusal);
	const notes = new Notes();
	const problems: string[] = [];
	let began = Date.now();
	let keys: string[] = [];
	let stopped_by = "not started";
	let clipboard: PersonRun["end"]["clipboard"] = "not read";
	let prefs: PersonRun["end"]["prefs"] = "not restored";
	const attempt = async (step: () => unknown) => {
		try {
			await step();
		} catch (error) {
			problems.push((error as Error).message);
		}
	};
	await attempt(async () => {
		host.savePrefs(group.seconds);
		// The wait in there is not the group's own time.
		began = Date.now();
		host.begin();
		await steps(notes);
	});
	await uninterrupted(async () => {
		await attempt(async () => {
			stopped_by = await host.quit();
		});
		await attempt(() => {
			keys = host.keys();
		});
		await attempt(() => {
			if (host.restorePrefs()) prefs = "restored";
		});
		await attempt(() => {
			const { clipboard: now } = host.here();
			clipboard = now === here.clipboard ? "unchanged" : "changed";
		});
		await attempt(() => {
			problems.push(...host.end());
		});
	});
	return {
		commit,
		code,
		values: notes.values,
		faults: notes.faults,
		keys: keys.sort(),
		end: {
			idle_at_start: here.idle,
			seconds: Math.round((Date.now() - began) / 1000),
			stopped_by,
			prefs,
			clipboard,
			problems,
		},
	};
}
