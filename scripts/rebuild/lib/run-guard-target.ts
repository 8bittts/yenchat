// The target guard every automation step of a harness run passes
// (`_docs/16-rebuild.md` → Run guards). A step names the bundle it means and
// the pid the harness launched; the guard resolves what that pid runs now and
// refuses unless it is the recorded process of the intended bundle.
//
// It refuses the installed `/Applications/YEN.app` before it looks at any
// process, the release identifier on a shared Mac, a pid whose running image
// is not the main executable of the intended bundle, and a pid whose image,
// start time, bundle identifier or signature changed since it was recorded.

import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { run } from "./host";
import { procInfo } from "./run-guard-proc";

export const RELEASE_IDENTIFIER = "com.yenchat.yen";

/** The installed app's locations; no harness step may aim at them. */
export function installedApps(home: string = homedir()): string[] {
	return ["/Applications/YEN.app", join(home, "Applications/YEN.app")];
}

export interface Signing {
	identifier: string;
	team: string | null;
}

export interface TargetIdentity {
	pid: number;
	bundle: string;
	executable: string;
	executable_inode: number;
	bundle_identifier: string;
	signing: Signing | null;
	start: string;
}

export interface TargetOptions {
	sharedMac: boolean;
	home?: string | undefined;
}

export class TargetRefused extends Error {}

function plistValue(plist: string, key: string): string | null {
	const result = run("plutil", ["-extract", key, "raw", "-o", "-", plist]);
	return result.status === 0 ? result.stdout.trim() : null;
}

/** The code signature's identifier and team, or null when the bundle is unsigned. */
export function signingOf(bundle: string): Signing | null {
	const result = run("codesign", ["-dv", "--verbose=2", bundle]);
	const text = result.stderr + result.stdout;
	if (result.status !== 0) {
		if (/not signed at all/.test(text)) return null;
		throw new TargetRefused(
			`codesign could not read ${bundle}: ${text.trim()}`,
		);
	}
	const identifier = /^Identifier=(.+)$/m.exec(text)?.[1];
	if (!identifier)
		throw new TargetRefused(`codesign names no identifier for ${bundle}`);
	const team = /^TeamIdentifier=(.+)$/m.exec(text)?.[1] ?? null;
	return { identifier, team: team === "not set" ? null : team };
}

/** The nearest folder ending in `.app` that holds the path, or null. */
export function enclosingBundle(path: string): string | null {
	let at = dirname(path);
	while (at !== "/" && at !== ".") {
		if (at.endsWith(".app")) return at;
		at = dirname(at);
	}
	return null;
}

interface BundleFacts {
	bundle: string;
	identifier: string;
	executable: string;
}

function bundleFacts(bundle: string): BundleFacts {
	const plist = join(bundle, "Contents/Info.plist");
	if (!existsSync(plist))
		throw new TargetRefused(`${bundle} has no Contents/Info.plist`);
	const identifier = plistValue(plist, "CFBundleIdentifier");
	const name = plistValue(plist, "CFBundleExecutable");
	if (!identifier || !name)
		throw new TargetRefused(`${bundle} names no identifier or executable`);
	return {
		bundle,
		identifier,
		executable: join(bundle, "Contents/MacOS", name),
	};
}

/** Refusals that need no process: the installed app and, on a shared Mac, the release identifier. */
function intendedBundle(intended: string, options: TargetOptions): BundleFacts {
	const given = resolve(intended);
	const installed = installedApps(options.home);
	if (installed.includes(given))
		throw new TargetRefused(`refusing the installed app ${given}`);
	if (!existsSync(given))
		throw new TargetRefused(`the intended bundle ${given} does not exist`);
	const real = realpathSync(given);
	if (installed.some((path) => existsSync(path) && realpathSync(path) === real))
		throw new TargetRefused(`refusing the installed app ${given}`);
	const facts = bundleFacts(real);
	if (options.sharedMac && facts.identifier === RELEASE_IDENTIFIER)
		throw new TargetRefused(
			`refusing ${given}: it carries the release identifier ${RELEASE_IDENTIFIER} on a shared Mac`,
		);
	return facts;
}

/** What the pid runs now, required to be the main executable of the intended bundle. */
function resolveTarget(pid: number, facts: BundleFacts): TargetIdentity {
	const info = procInfo(pid);
	if (!info) throw new TargetRefused(`pid ${pid} is not running`);
	if (!info.executable)
		throw new TargetRefused(`pid ${pid}: the kernel gives no executable path`);
	const executable = realpathSync(info.executable);
	const bundle = enclosingBundle(executable);
	if (bundle !== facts.bundle || executable !== facts.executable)
		throw new TargetRefused(
			`pid ${pid} runs ${executable}, not the main executable of ${facts.bundle}`,
		);
	return {
		pid,
		bundle,
		executable,
		executable_inode: statSync(executable).ino,
		bundle_identifier: facts.identifier,
		signing: signingOf(bundle),
		start: info.start,
	};
}

/** Record the identity of a pid the harness launched, or refuse it. */
export function recordTarget(
	pid: number,
	intended: string,
	options: TargetOptions,
): TargetIdentity {
	return resolveTarget(pid, intendedBundle(intended, options));
}

const COMPARED: (keyof TargetIdentity)[] = [
	"start",
	"executable",
	"executable_inode",
	"bundle_identifier",
	"signing",
];

/**
 * Pass before every automation step: refuses unless the pid still runs the
 * recorded image of the intended bundle. Returns the fresh identity.
 */
export function guardTarget(
	recorded: TargetIdentity,
	intended: string,
	options: TargetOptions,
): TargetIdentity {
	const facts = intendedBundle(intended, options);
	if (facts.bundle !== recorded.bundle)
		throw new TargetRefused(
			`the step names ${facts.bundle}, but the harness recorded ${recorded.bundle}`,
		);
	const now = resolveTarget(recorded.pid, facts);
	const changed = COMPARED.filter(
		(field) => JSON.stringify(now[field]) !== JSON.stringify(recorded[field]),
	);
	if (changed.length > 0)
		throw new TargetRefused(
			`pid ${recorded.pid} changed since it was recorded: ${changed.join(", ")}`,
		);
	return now;
}
