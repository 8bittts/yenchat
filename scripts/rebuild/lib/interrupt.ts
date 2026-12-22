// Waits that a signal can end. A runner that starts an app must stop it and
// put its preferences back when the operator presses Control-C, so a signal
// makes the next wait throw, and the cleanup then runs as after any failure.

let received: NodeJS.Signals | null = null;
let cleaning = false;

const NUMBERS: Partial<Record<NodeJS.Signals, number>> = {
	SIGHUP: 1,
	SIGINT: 2,
	SIGTERM: 15,
};

export function watchSignals(): void {
	for (const name of Object.keys(NUMBERS) as NodeJS.Signals[])
		process.on(name, () => {
			received ??= name;
		});
}

/** The exit code after a failure: 128 and the signal's number, else 1. */
export function failureExitCode(): number {
	return received ? 128 + (NUMBERS[received] ?? 0) : 1;
}

export function throwIfInterrupted(): void {
	if (received && !cleaning) throw new Error(`stopped by ${received}`);
}

export async function pause(ms: number): Promise<void> {
	const end = Date.now() + ms;
	do {
		throwIfInterrupted();
		await Bun.sleep(Math.max(0, Math.min(50, end - Date.now())));
	} while (Date.now() < end);
	throwIfInterrupted();
}

export async function waitFor(
	check: () => boolean,
	ms: number,
	every = 50,
): Promise<boolean> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (check()) return true;
		await pause(every);
	}
	return check();
}

/** Run cleanup steps to their end, also after a signal. */
export async function uninterrupted<T>(steps: () => Promise<T>): Promise<T> {
	cleaning = true;
	try {
		return await steps();
	} finally {
		cleaning = false;
	}
}
