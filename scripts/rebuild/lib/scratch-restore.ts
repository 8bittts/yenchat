// Restore a tracked file that a run changed for its own duration, when a
// signal ends the run (`_docs/16-rebuild.md` → Phase 3 exit check →
// Controls). A person stops a run with SIGINT, a tool's timeout sends SIGTERM
// and a closed terminal sends SIGHUP; without a handler each one ends the
// process before its `finally` block runs.
//
// A handler runs when the event loop turns, so a signal that arrives while a
// synchronous child (`spawnSync`) runs is handled after that child returns:
// the file is restored then, and the process exits with the signal's status.

const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/**
 * When one of the signals arrives, call `restore` and exit with the signal's
 * status. Returns a function to call after the normal path restored the
 * file: from then on a signal only ends the process, still with its status.
 */
export function restoreOnSignal(restore: () => void): () => void {
	let pending = true;
	for (const [signal, status] of Object.entries(SIGNALS))
		process.once(signal, () => {
			if (pending) restore();
			process.exit(status);
		});
	return () => {
		pending = false;
	};
}
