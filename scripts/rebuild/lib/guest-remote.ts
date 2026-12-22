// Remote control of a Lima macOS guest on the guest host (`_docs/16-rebuild.md`
// → Reference runs in the guest). Every command reaches the guest host through
// `ssh -o BatchMode=yes <target>`, and the instance name and the target both
// land on a remote command line, so each is checked before any command is
// built. The SSH target is an argument and is never stored.

import { spawnSync } from "node:child_process";
import { forbidFromArgs, withoutPrivateTokens } from "../17-guest-evaluation";
import { REPO_ROOT } from "./host";

export const LIMACTL = "/opt/homebrew/bin/limactl";

/**
 * A plain Lima name: a space, `;`, `$` or a quote would run as shell on the
 * guest host, and a leading `-` would read as an option.
 */
export function validInstanceName(name: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(name);
}

/**
 * An SSH target is `host` or `user@host` made of name characters only; a
 * leading `-` would be an ssh option such as `-oProxyCommand=...`.
 */
export function validSshTarget(target: string): boolean {
	return /^(?:[A-Za-z0-9_][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*$/.test(
		target,
	);
}

/** Throws unless both values are safe to place on a remote command line. */
export function requireSafe(target: string, instance: string): void {
	if (!validSshTarget(target)) {
		throw new Error("--ssh must be host or user@host and not start with -");
	}
	if (!validInstanceName(instance)) {
		throw new Error(
			"instance name must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$",
		);
	}
}

/** The ssh argument vector for one remote command. */
export function sshArgv(target: string, remote: string): string[] {
	if (!validSshTarget(target)) throw new Error("unsafe ssh target");
	return ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", target, remote];
}

/** The remote command line of one `limactl` call on the guest host. */
export function limactlCommand(
	sub: string,
	instance: string,
	extra: string[] = [],
): string {
	if (!validInstanceName(instance)) throw new Error("unsafe instance name");
	for (const arg of extra) {
		if (!/^[A-Za-z0-9=:./_-]+$/.test(arg))
			throw new Error(`unsafe limactl argument ${arg}`);
	}
	return [LIMACTL, sub, ...extra, instance].join(" ");
}

/** The remote command line that runs one command inside the guest: a script from standard input unless `command` names another. */
export function guestShellCommand(
	instance: string,
	command = "/bin/sh -s",
): string {
	return `${limactlCommand("shell", instance, ["--workdir", "/"])} ${command}`;
}

export interface RemoteResult {
	status: number | null;
	stdout: string;
	stderr: string;
	seconds: number;
}

/** Run one remote command; never throws on a non-zero exit, the caller decides. */
export function ssh(
	target: string,
	remote: string,
	input?: string,
	timeoutSeconds = 900,
): RemoteResult {
	const raw = sshBytes(target, remote, input, timeoutSeconds);
	return {
		status: raw.status,
		stdout: raw.stdout.toString("utf8"),
		stderr: raw.stderr,
		seconds: raw.seconds,
	};
}

/**
 * True when ssh failed before the remote command started: only then is a
 * retry safe, because the command never ran.
 */
export function connectFailed(status: number | null, stderr: string): boolean {
	return (
		status === 255 &&
		/connect to host|Could not resolve hostname|Connection (?:refused|reset|closed by remote host)$/m.test(
			stderr,
		)
	);
}

interface RemoteBytes {
	status: number | null;
	stdout: Buffer;
	stderr: string;
}

/**
 * One ssh call. A command that outlives its limit gives status null, as a
 * failed one gives its code, so a wait that asks again still can. An ssh that a
 * signal ended throws: the operator stopped the run.
 */
function sshOnce(
	target: string,
	remote: string,
	input: string | Buffer | undefined,
	timeoutSeconds: number,
): RemoteBytes {
	const result = spawnSync("ssh", sshArgv(target, remote), {
		cwd: REPO_ROOT,
		input,
		maxBuffer: 1024 * 1024 * 1024,
		timeout: timeoutSeconds * 1000,
	});
	const stdout = result.stdout ?? Buffer.alloc(0);
	// The error itself carries the ssh arguments, so only its code is passed on.
	const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
	if (code === "ETIMEDOUT")
		return { status: null, stdout, stderr: `no answer in ${timeoutSeconds} s` };
	if (result.error)
		throw new Error(`ssh did not run: ${code ?? "unknown error"}`);
	if (result.signal) throw new Error(`ssh was ended by ${result.signal}`);
	return {
		status: result.status,
		stdout,
		stderr: withoutNames(target, result.stderr?.toString("utf8") ?? ""),
	};
}

/** Run one remote command with byte input and output; retries a failed connect up to four times. */
export function sshBytes(
	target: string,
	remote: string,
	input: string | Buffer | undefined,
	timeoutSeconds = 900,
): RemoteBytes & { seconds: number } {
	const start = Date.now();
	for (let attempt = 1; ; attempt += 1) {
		const result = sshOnce(target, remote, input, timeoutSeconds);
		if (attempt < 5 && connectFailed(result.status, result.stderr)) {
			Bun.sleepSync(5000);
			continue;
		}
		return { ...result, seconds: Math.round((Date.now() - start) / 1000) };
	}
}

/** Text for an error or a log, without the guest host's names: the target's own and those of `--forbid`. */
function withoutNames(target: string, text: string): string {
	return withoutPrivateTokens(text, [
		...forbidFromArgs(),
		...target.split("@"),
	]);
}

/** Run a script inside the guest; throws on a non-zero exit. */
export function inGuest(
	target: string,
	instance: string,
	script: string,
	timeoutSeconds = 900,
): string {
	const result = ssh(
		target,
		guestShellCommand(instance),
		script,
		timeoutSeconds,
	);
	if (result.status !== 0)
		throw new Error(
			withoutNames(
				target,
				guestExitMessage(result.status, result.stderr, result.stdout),
			),
		);
	return result.stdout;
}

/** `key=value` lines from a step's output; a line without `=` is ignored. */
export function keyValues(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of text.split("\n")) {
		const index = line.indexOf("=");
		if (index > 0)
			out.set(line.slice(0, index).trim(), line.slice(index + 1).trim());
	}
	return out;
}

/** The guest host's free disk (GiB) and memory pressure level, from one script. */
export const HOST_MEASURE = `printf 'disk_free_gib=%s\\n' "$(df -g "$HOME" | awk 'NR==2{print $4}')"; printf 'pressure_level=%s\\n' "$(sysctl -n kern.memorystatus_vm_pressure_level)"; printf 'memory_free_percent=%s\\n' "$(memory_pressure | awk -F': ' '/free percentage/{gsub("%","",$2); print $2}')"`;

export interface HostMeasure {
	disk_free_gib: number;
	pressure_level: number;
	memory_free_percent: number;
}

/** Parse the host measure; a missing or non-numeric field throws. */
export function parseHostMeasure(text: string): HostMeasure {
	const kv = keyValues(text);
	const field = (name: string): number => {
		const raw = kv.get(name);
		if (raw === undefined || !/^\d+$/.test(raw)) {
			throw new Error(`host measure: ${name} missing or not a number`);
		}
		return Number(raw);
	};
	return {
		disk_free_gib: field("disk_free_gib"),
		pressure_level: field("pressure_level"),
		memory_free_percent: field("memory_free_percent"),
	};
}

export function hostMeasure(target: string): HostMeasure {
	const result = ssh(target, HOST_MEASURE);
	if (result.status !== 0)
		throw new Error(`host measure exited ${result.status}`);
	return parseHostMeasure(result.stdout);
}

/** The disk floor on the guest host and the critical memory-pressure level. */
export const HOST_DISK_FLOOR_GIB = 20;
export const PRESSURE_CRITICAL = 4;

/** The error text of a failed guest script: its error stream, then the end of its output. */
export function guestExitMessage(
	status: number | null,
	stderr: string,
	stdout: string,
): string {
	const out = stdout.trim().slice(-600);
	return `guest script exited ${status}: ${stderr.trim().slice(-2000)}${out ? ` | output: ${out}` : ""}`;
}
