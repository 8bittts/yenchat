// Checks the runtime capture harness makes before it acts on anything outside
// its own process (`_docs/16-rebuild.md` → Captures): the work folder, the
// copy's preference domain, which process a path tell reaches, whether a
// recorded pid is still the process it recorded, and whether a process
// belongs to this run.

import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Why `--work` is refused, or null. The harness unregisters and removes what
 * it made under the work folder, so an operator folder or one with other
 * content is refused before anything else runs.
 */
export function captureWorkRefusal(
	work: string,
	home: string,
	entries: string[],
): string | null {
	const denied = new Set([
		"/",
		"/Applications",
		"/Users",
		"/System",
		"/Library",
		"/tmp",
		"/private/tmp",
		"/var/tmp",
		"/private/var/tmp",
		home,
		realpathSync(tmpdir()),
	]);
	if (denied.has(work))
		return `WORK-REFUSAL: --work ${work} is an operator or shared folder; give an empty scratch folder`;
	if (entries.length > 0)
		return `WORK-REFUSAL: --work holds ${entries.length} entries from before this run; give an empty scratch folder`;
	return null;
}

/** The folders this run made under the work folder, the only ones it unregisters. */
export class MadeDirs {
	private dirs: string[] = [];

	fresh(work: string, label: string): string {
		const dir = mkdtempSync(join(work, `${label}-`));
		this.dirs.push(dir);
		return dir;
	}

	list(): string[] {
		return [...this.dirs];
	}
}

/**
 * What a `defaults export` of the copy's domain shows: the domain is absent
 * only when the export exits 0 with an empty dictionary.
 */
export function domainExportState(
	status: number | null,
	xml: string,
): "present" | "absent" | "failed" {
	if (status !== 0) return "failed";
	if (/<dict\s*\/>/.test(xml)) return "absent";
	if (xml.includes("<dict>")) return "present";
	return "failed";
}

/** Why a path tell is refused: it needs exactly one yenverify, the recorded pid. */
export function onlyCopyRefusal(
	recordedPid: number,
	verifyPids: number[],
): string | null {
	if (
		recordedPid > 0 &&
		verifyPids.length === 1 &&
		verifyPids[0] === recordedPid
	)
		return null;
	return `PATH-TELL: ${verifyPids.length} yenverify processes run (${verifyPids.join(", ") || "none"}), not only the recorded pid ${recordedPid}; no Apple Event sent`;
}

/** A process as recorded: its start time and executable. */
export interface Identity {
	start: string;
	comm: string;
}

/** The pid's start time and executable now; null when gone or a zombie. */
export function procIdentity(pid: number): Identity | null {
	const r = spawnSync("ps", ["-o", "stat=,lstart=,comm=", "-p", String(pid)], {
		encoding: "utf8",
	});
	const line = r.status === 0 ? r.stdout.trim() : "";
	// lstart is a fixed five-field date, such as "Sun Dec 13 09:45:49 2026".
	const m = /^(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.+)$/.exec(line);
	if (!m || String(m[1]).startsWith("Z")) return null;
	return { start: String(m[2]), comm: String(m[3]) };
}

/** Whether a pid still runs the process that was recorded. */
export function sameProcess(
	recorded: Identity | null,
	now: Identity | null,
): boolean {
	return (
		recorded !== null &&
		now !== null &&
		recorded.start === now.start &&
		recorded.comm === now.comm
	);
}

/** SIGTERM each recorded process that still runs as recorded; skip the rest. */
export function stopRecorded(
	entries: ({ pid: number } & Identity)[],
	deps: {
		identity: (pid: number) => Identity | null;
		term: (pid: number) => void;
	},
): number[] {
	const signaled: number[] = [];
	for (const entry of entries) {
		if (!sameProcess(entry, deps.identity(entry.pid))) continue;
		try {
			deps.term(entry.pid);
			signaled.push(entry.pid);
		} catch {
			// ESRCH: it exited between the check and the signal.
		}
	}
	return signaled;
}

/**
 * The pid's arguments and environment as `ps` shows them, or null when it
 * does not run. macOS shows no environment for a platform binary, so such a
 * process never proves anything.
 */
export function readEnvironment(pid: number): string | null {
	const r = spawnSync("ps", ["eww", "-o", "command=", "-p", String(pid)], {
		encoding: "utf8",
	});
	const text = r.status === 0 ? r.stdout.trim() : "";
	return text.length > 0 ? text : null;
}

/**
 * Whether a process belongs to this run: its environment holds this run's
 * fixture home as CFFIXED_USER_HOME. An unreadable environment is not proof.
 */
export function ownedByEnvironment(
	environment: string | null,
	homes: string[],
): boolean {
	if (!environment) return false;
	const tokens = new Set(environment.split(/\s+/));
	return homes.some((home) => tokens.has(`CFFIXED_USER_HOME=${home}`));
}

/** The verify copy's preference domain, the only one the capture writes. */
export const VERIFY_DOMAIN = "com.yenchat.yenverify";

/** Export the verify domain to `path` and say what the export shows. */
export function exportDomainState(
	path: string,
): "present" | "absent" | "failed" {
	const exported = spawnSync("defaults", ["export", VERIFY_DOMAIN, path], {
		encoding: "utf8",
	});
	if (exported.status !== 0) return "failed";
	const xml = spawnSync("plutil", ["-convert", "xml1", "-o", "-", path], {
		encoding: "utf8",
	});
	return domainExportState(xml.status, xml.stdout);
}

/**
 * Put the verify domain back as the export before the run found it, and say
 * whether a new export now matches: absent again, or equal to the backup.
 */
export function restoreVerifyDomain(
	backup: string,
	existed: "present" | "absent",
): boolean {
	spawnSync("defaults", ["delete", VERIFY_DOMAIN]);
	if (existed === "present") {
		const imported = spawnSync("defaults", ["import", VERIFY_DOMAIN, backup]);
		if (imported.status !== 0)
			throw new Error(`defaults import exited ${String(imported.status)}`);
	}
	const check = `${backup}.after`;
	const now = exportDomainState(check);
	if (existed === "absent") return now === "absent";
	const xml = (p: string) =>
		spawnSync("plutil", ["-convert", "xml1", "-o", "-", p], {
			encoding: "utf8",
		});
	const a = xml(backup);
	const b = xml(check);
	return (
		now === "present" &&
		a.status === 0 &&
		b.status === 0 &&
		a.stdout === b.stdout
	);
}
