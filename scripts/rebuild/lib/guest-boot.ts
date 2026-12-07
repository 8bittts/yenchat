// Start, wait for and stop a Lima macOS guest (`_docs/16-rebuild.md` →
// Disposable macOS guest). With auto-login on, `limactl start` often times out
// on Lima's boot scripts while the VM is fine; the documented recovery re-runs
// Lima's boot daemon inside the guest (`18-guest-setup.ts --kickstart`).

import { kickstartScript } from "../18-guest-setup";
import {
	inGuest,
	keyValues,
	LIMACTL,
	limactlCommand,
	ssh,
	validInstanceName,
} from "./guest-remote";

/** Inside the guest: is the guest user's GUI session up and unlocked? */
export const SESSION_PROBE = `u=$(id -un)
c=$(stat -f %Su /dev/console 2>/dev/null)
if [ "$c" = "$u" ]; then echo console_user=self; else echo console_user=other; fi
if launchctl print "gui/$(id -u)" > /dev/null 2>&1; then echo gui_session=yes; else echo gui_session=no; fi
if pgrep -x Finder > /dev/null; then echo finder=yes; else echo finder=no; fi
if ioreg -n Root -d1 | grep -q '"CGSSessionScreenIsLocked"=Yes'; then echo locked=yes; else echo locked=no; fi
if pgrep -x caffeinate > /dev/null; then echo caffeinate=yes; else echo caffeinate=no; fi
`;

export interface SessionState {
	ready: boolean;
	locked: boolean;
	fields: Record<string, string>;
}

/** Parse the session probe; a missing field throws, so a cut-off probe never reads as ready. */
export function parseSession(text: string): SessionState {
	const kv = keyValues(text);
	const fields: Record<string, string> = {};
	for (const name of [
		"console_user",
		"gui_session",
		"finder",
		"locked",
		"caffeinate",
	]) {
		const value = kv.get(name);
		if (value === undefined) throw new Error(`session probe: ${name} missing`);
		fields[name] = value;
	}
	return {
		ready: fields.console_user === "self" && fields.gui_session === "yes",
		locked: fields.locked === "yes",
		fields,
	};
}

function sleepSeconds(seconds: number): void {
	Bun.sleepSync(seconds * 1000);
}

function shellWorks(target: string, instance: string): boolean {
	const result = ssh(
		target,
		`${LIMACTL} shell --workdir / ${instance} true`,
		undefined,
		60,
	);
	return result.status === 0;
}

export interface BootReceipt {
	start_exit: number | null;
	start_seconds: number;
	kickstart: boolean;
	ready_seconds: number;
	session: Record<string, string>;
}

/** The documented recovery: wait for the guest shell, then kickstart Lima's boot daemon. */
function recoverBoot(target: string, instance: string): void {
	let tries = 0;
	while (!shellWorks(target, instance)) {
		tries += 1;
		if (tries > 30) throw new Error("guest shell never answered after start");
		sleepSeconds(10);
	}
	inGuest(target, instance, kickstartScript(), 120);
}

/** Poll the session probe until the session is up and unlocked, or throw at the deadline. */
function waitForSession(
	target: string,
	instance: string,
	deadline: number,
): SessionState {
	let session: SessionState | null = null;
	while (Date.now() < deadline) {
		const probe = ssh(
			target,
			`${LIMACTL} shell --workdir / ${instance} /bin/sh -s`,
			SESSION_PROBE,
			60,
		);
		if (probe.status === 0) {
			session = parseSession(probe.stdout);
			if (session.ready && !session.locked) return session;
		}
		sleepSeconds(5);
	}
	if (!session?.ready) throw new Error("guest GUI session never came up");
	throw new Error("guest GUI session is locked");
}

/**
 * Start the instance and wait until the guest user's GUI session is up and
 * unlocked; throws when it never is.
 */
export function bootGuest(
	target: string,
	instance: string,
	waitSeconds = 240,
): BootReceipt {
	if (!validInstanceName(instance)) throw new Error("unsafe instance name");
	const begin = Date.now();
	const start = ssh(
		target,
		limactlCommand("start", instance, ["--tty=false", "--timeout", "2m"]),
		undefined,
		300,
	);
	const kickstart = start.status !== 0;
	if (kickstart) recoverBoot(target, instance);
	const session = waitForSession(
		target,
		instance,
		begin + (waitSeconds + start.seconds) * 1000,
	);
	return {
		start_exit: start.status,
		start_seconds: start.seconds,
		kickstart,
		ready_seconds: Math.round((Date.now() - begin) / 1000),
		session: session.fields,
	};
}

/** Stop an instance; throws when `limactl stop` fails. */
export function stopGuest(target: string, instance: string): number {
	const result = ssh(
		target,
		limactlCommand("stop", instance, ["--tty=false"]),
		undefined,
		180,
	);
	if (result.status !== 0)
		throw new Error(`limactl stop exited ${result.status}`);
	return result.seconds;
}

/** The names of every Lima instance on the guest host. */
export function instanceNames(target: string): string[] {
	const result = ssh(target, `${LIMACTL} list --format '{{.Name}}'`);
	if (result.status !== 0)
		throw new Error(`limactl list exited ${result.status}`);
	return result.stdout
		.split("\n")
		.map((s) => s.trim())
		.filter(Boolean);
}

/** The status (Running, Stopped) of one instance, or null when it does not exist. */
export function instanceStatus(
	target: string,
	instance: string,
): string | null {
	if (!validInstanceName(instance)) throw new Error("unsafe instance name");
	const result = ssh(
		target,
		`${LIMACTL} list --format '{{.Name}} {{.Status}}'`,
	);
	if (result.status !== 0)
		throw new Error(`limactl list exited ${result.status}`);
	for (const line of result.stdout.split("\n")) {
		const [name, status] = line.trim().split(" ");
		if (name === instance) return status ?? null;
	}
	return null;
}
