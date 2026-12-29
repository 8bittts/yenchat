import assert from "node:assert/strict";
import { closeSync, constants, openSync } from "node:fs";

/** Run `work` while this process holds the lock of an existing folder. */
export async function withFolderLock<T>(
	dir: string,
	seconds: number,
	work: () => Promise<T>,
): Promise<T> {
	// lockf shares the open directory description with this process. Closing it releases the lock even after a crash.
	const fd = openSync(
		dir,
		constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
	);
	try {
		const status = await Bun.spawn(
			["/usr/bin/lockf", "-s", "-t", `${seconds}`, "0"],
			{ stdin: fd, stdout: "ignore", stderr: "inherit" },
		).exited;
		assert.equal(status, 0, `Could not lock ${dir}`);
		return await work();
	} finally {
		closeSync(fd);
	}
}
