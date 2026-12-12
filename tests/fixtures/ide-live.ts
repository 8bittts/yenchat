import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { plain } from "./cli-bundle";
import { IdeProject } from "./ide-project";

export type Json = Record<string, unknown>;

/** What a command printed, without its colors. */
export const out = (r: { stdout: string; stderr: string }): string =>
	plain(`${r.stdout}${r.stderr}`);

/**
 * Why a call that had to succeed did not: its output, exit status, signal and
 * spawn error, so a failure names its cause even when nothing was printed.
 */
export function failureText(
	args: string[],
	r: Pick<SpawnSyncReturns<string>, "status" | "signal" | "error"> & {
		stdout?: string | null;
		stderr?: string | null;
	},
): string {
	const text = plain(`${r.stdout ?? ""}${r.stderr ?? ""}`);
	const error = r.error
		? ` error=${(r.error as NodeJS.ErrnoException).code ?? r.error.name}: ${r.error.message}`
		: "";
	return `${args.join(" ")}: status=${r.status} signal=${r.signal}${error}\n${text}`;
}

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
		if (r.status !== 0) throw new Error(failureText(args, r));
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
