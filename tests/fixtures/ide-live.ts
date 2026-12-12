import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { plain } from "./cli-bundle";
import { IdeProject } from "./ide-project";

export type Json = Record<string, unknown>;

/** What a command printed, without its colors. */
export const out = (r: { stdout: string; stderr: string }): string =>
	plain(`${r.stdout}${r.stderr}`);

export async function until(ready: () => boolean, ms = 10_000) {
	const end = Date.now() + ms;
	while (!ready() && Date.now() < end) await Bun.sleep(100);
	return ready();
}

/** A project for the commands that keep a process alive behind a socket. */
export class LiveIde extends IdeProject {
	/** A socket path has to fit in 103 bytes, so its folder has a short name. */
	readonly sockets = realpathSync(mkdtempSync("/tmp/yen-"));

	call(
		args: string[],
		env: Record<string, string> = {},
	): SpawnSyncReturns<string> {
		return this.ide(args, { env: { TMPDIR: this.sockets, ...env } });
	}

	/** A call that has to succeed. */
	ok(args: string[], env: Record<string, string> = {}) {
		const r = this.call(args, env);
		if (r.status !== 0) throw new Error(`${args.join(" ")}: ${out(r)}`);
		return r;
	}

	json(args: string[], env: Record<string, string> = {}) {
		return JSON.parse(this.ok([...args, "--format", "json"], env).stdout);
	}

	override remove(): void {
		super.remove();
		rmSync(this.sockets, { force: true, recursive: true });
	}
}
