// Ends a measuring session (`147-quiet-session.ts`) when the screen locks, the
// Mac sleeps, or a person uses it after the session said that they can leave,
// so no window comes to the front of somebody's work.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { mustRun, REPO_ROOT } from "./host";
import { keyValues } from "./runtime-workload";

/** The time a person has to step away from the Mac. */
export const LEAVE_S = 30;
/** `quiet-watch.swift` prints twice a second, so a longer silence is no watch. */
const SILENCE_MS = 10_000;

export interface Glance {
	/** Milliseconds since 1970. */
	at: number;
	locked: boolean;
	/** The display is off. */
	asleep: boolean;
	/** Seconds the Mac has slept since its start. */
	slept: number;
	/** Seconds since a person used a key, a button or the pointer. */
	input: number;
}

export function glanceOf(line: string): Glance {
	const read = keyValues(line.replaceAll(" ", "\n"));
	const n = (name: string) => {
		const value = Number(read[name] || Number.NaN);
		if (!(value >= 0)) throw new Error(`the watch gave no ${name}: ${line}`);
		return value;
	};
	return {
		at: n("at"),
		locked: n("locked") !== 0,
		asleep: n("asleep") !== 0,
		slept: n("slept"),
		input: n("input"),
	};
}

/** Why the session cannot go on; `left` is when it said that the person can leave. */
export function disturbance(first: Glance, now: Glance, left?: number): string {
	if (now.slept - first.slept > 1) return "the Mac slept";
	if (now.asleep) return "the display went to sleep";
	if (now.locked) return "the screen was locked";
	const used = now.at - now.input * 1000;
	if (left !== undefined && used > left + LEAVE_S * 1000)
		return "somebody used the Mac";
	return "";
}

/** Watches one step: `left` gives the time of the message, and `stop` is called once. */
export type Watch = (
	left: () => number | undefined,
	stop: (why: string) => void,
) => (() => void) & { confirm?: () => Promise<void> };

export function compileWatch(work: string): string {
	const out = join(work, "quiet-watch");
	mustRun("/usr/bin/swiftc", [
		...["-O", "-o", out],
		join(REPO_ROOT, "scripts/rebuild/lib/quiet-watch.swift"),
	]);
	return out;
}

/** The watch of a program that prints glances. One that ends or falls silent sees nothing, so it stops the step too. */
export function watchWith(command: string[], silence = SILENCE_MS): Watch {
	return (left, stop) => {
		const [program, ...args] = command as [string, ...string[]];
		const child = spawn(program, args, { stdio: ["ignore", "pipe", "ignore"] });
		let first: Glance | undefined;
		let timer: ReturnType<typeof setTimeout>;
		let pending: { after: number; resolve: () => void } | undefined;
		const confirm = () =>
			new Promise<void>((resolve) => {
				pending = { after: Date.now(), resolve };
			});
		const end = () => {
			clearTimeout(timer);
			lines.removeAllListeners("line");
			pending?.resolve();
			child.removeAllListeners("close");
			child.kill("SIGTERM");
		};
		const say = (why: string) => {
			end();
			stop(why);
		};
		const wait = () => {
			clearTimeout(timer);
			timer = setTimeout(
				() => say("the watch of the screen gave no answer"),
				silence,
			);
		};
		const lines = createInterface({ input: child.stdout });
		lines.on("line", (line) => {
			try {
				const now = glanceOf(line);
				first ??= now;
				const why = disturbance(first, now, left());
				if (why) return say(why);
				// The pipe may hold glances from before the host check finished.
				// Old ones still report a lock, but cannot clear the check or extend its timeout.
				if (pending && now.at <= pending.after) return;
				pending?.resolve();
				pending = undefined;
				wait();
			} catch (error) {
				say((error as Error).message);
			}
		});
		child.on("error", (error) => say(error.message));
		child.on("close", () => say("the watch of the screen ended"));
		wait();
		return Object.assign(end, { confirm });
	};
}
