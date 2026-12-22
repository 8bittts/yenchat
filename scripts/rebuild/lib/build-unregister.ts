// The build seam of each rebuild script that builds the app outside the
// tracked build (27-offline-rebuild, 82-budget-build, 86-candidate-root): the
// LaunchServices records under the script's own folder are removed after the
// build on every exit path (`app-registration.ts` says why), and a record that
// stays fails the run.

import { unregisterUnder } from "./app-registration";

export type Unregister = (dir: string) => string[];

/**
 * Run `steps`, then remove the records under `dir` whether the steps returned
 * or threw. Returns the steps' value and the receipt field. A record that
 * stays throws with its path; when the steps threw too, both messages are kept.
 */
export function unregisterAfter<T>(
	dir: string,
	steps: () => T,
	unregister: Unregister = unregisterUnder,
): { value: T; field: string } {
	let value: T | undefined;
	let failure: Error | null = null;
	try {
		value = steps();
	} catch (error) {
		failure = error as Error;
	}
	let removed: string[];
	try {
		removed = unregister(dir);
	} catch (error) {
		const left = (error as Error).message;
		throw new Error(failure ? `${failure.message}; ${left}` : left);
	}
	if (failure) throw failure;
	return {
		value: value as T,
		field: `unregistered=${removed.length} remaining=0`,
	};
}
