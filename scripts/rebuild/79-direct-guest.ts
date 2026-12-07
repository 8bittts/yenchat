// Run the direct pane app in a disposable clone of the guest baseline
// (`_docs/16-rebuild.md` → Direct pane app). One clone of the stopped
// baseline, both bundles of 78-direct-app.ts installed from the archives it
// packed, the negative control run directly and through `open` (it must
// refuse with its message and exit status, and leave no window), the app's
// self-test launched through `open` in the logged-in session, its report and
// the window list (owner and count only) collected, and the clone deleted.
// The record names no guest user, host or path; `--forbid` refuses the guest
// host's user and host names, and the guest's own are refused too.
//
// Usage: bun scripts/rebuild/79-direct-guest.ts --ssh <target> --work <scratch dir>
//            --keep <78 keep dir> --forbid <ssh-user>,<host> [--baseline yen-ref-base]
//        bun scripts/rebuild/79-direct-guest.ts --check [--forbid <ssh-user>,<host>]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import {
	APP_ARCHIVE,
	BUILD_RECEIPT,
	type BuildReceipt,
	claimRows,
	GUEST_RECORD,
	type GuestRecord,
	guestFindings,
	NEGATIVE_ARCHIVE,
	ROWS_FILE,
	type SelfTestReport,
} from "./lib/direct-app";
import {
	installScript,
	mismatchScript,
	REPORT,
	SELF_TEST_LIMIT_SECONDS,
	selfTestScript,
} from "./lib/direct-app-guest";
import { writeOrCheck } from "./lib/exit-data";
import { bootGuest, instanceStatus, stopGuest } from "./lib/guest-boot";
import {
	HOST_DISK_FLOOR_GIB,
	hostMeasure,
	inGuest,
	keyValues,
	LIMACTL,
	PRESSURE_CRITICAL,
	requireSafe,
	ssh,
	sshBytes,
} from "./lib/guest-remote";
import { identifyScript, RUN_DIR, toolsScript } from "./lib/guest-run";
import { uiFactsOf } from "./lib/guest-ui";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";
import { readInputs } from "./lib/vt-pane-run";

const DEFAULT_BASELINE = "yen-ref-base";
const CLONE = "yen-direct-run";
/** Markers that name the guest; never copied into the record. */
const PRIVATE_KEYS = ["home", "user", "host", "hostname", "darwin_user"];

interface Step {
	name: string;
	markers: Record<string, string>;
}

function step(
	steps: Step[],
	target: string,
	name: string,
	script: string,
	timeout = 900,
): Map<string, string> {
	const kv = keyValues(inGuest(target, CLONE, script, timeout));
	if (kv.get("marker") !== name)
		throw new Error(`step ${name} printed no marker`);
	steps.push({
		name,
		markers: Object.fromEntries(
			[...kv].filter(([k]) => !PRIVATE_KEYS.includes(k)),
		),
	});
	return kv;
}

/** Copy local bytes to a file in the clone's RUN_DIR; the next step checks the digest. */
function push(target: string, data: Buffer, name: string): void {
	if (!/^[a-z.]+$/.test(name)) throw new Error("unsafe push name");
	const result = sshBytes(
		target,
		`${LIMACTL} shell --workdir / ${CLONE} /bin/dd of=${RUN_DIR}/${name} bs=1048576`,
		data,
		600,
	);
	if (result.status !== 0)
		throw new Error(`push of ${name} exited ${result.status}`);
}

/** One guest at a time on the guest host: wait while any instance runs. */
function waitForIdleHost(target: string): void {
	for (let waited = 0; ; waited += 30) {
		const list = ssh(
			target,
			`${LIMACTL} list --format '{{.Name}} {{.Status}}'`,
		);
		if (list.status !== 0)
			throw new Error(`limactl list exited ${list.status}`);
		const running = list.stdout
			.split("\n")
			.filter((l) => l.trim().endsWith(" Running"));
		if (running.length === 0) return;
		if (waited >= 4 * 3600)
			throw new Error("another guest ran for four hours; giving up");
		if (waited % 300 === 0)
			console.log(`WAIT|direct-guest|instances_running=${running.length}`);
		Bun.sleepSync(30_000);
	}
}

function preflight(target: string, baseline: string): void {
	const host = hostMeasure(target);
	if (host.disk_free_gib < HOST_DISK_FLOOR_GIB + 5)
		throw new Error(`host disk ${host.disk_free_gib} GiB is near the floor`);
	if (host.pressure_level >= PRESSURE_CRITICAL)
		throw new Error("host memory pressure is critical");
	if (instanceStatus(target, baseline) !== "Stopped")
		throw new Error(`baseline ${baseline} is not a stopped instance`);
	if (instanceStatus(target, CLONE) !== null)
		throw new Error(`clone ${CLONE} already exists`);
}

function cleanup(target: string): { deleted: boolean; stop_error?: string } {
	let stopError: string | undefined;
	try {
		stopGuest(target, CLONE);
	} catch (error) {
		stopError = String(error);
	}
	const del = ssh(
		target,
		`${LIMACTL} delete --tty=false --force ${CLONE}`,
		undefined,
		180,
	);
	const deleted = del.status === 0 && instanceStatus(target, CLONE) === null;
	return stopError ? { deleted, stop_error: stopError } : { deleted };
}

function archives(keep: string, receipt: BuildReceipt): [Buffer, Buffer] {
	const app = readFileSync(join(keep, APP_ARCHIVE));
	const mismatch = readFileSync(join(keep, NEGATIVE_ARCHIVE));
	if (sha256(app) !== receipt.app.archive.sha256)
		throw new Error(`${APP_ARCHIVE} is not the archive of the build receipt`);
	if (sha256(mismatch) !== receipt.negative.archive.sha256)
		throw new Error(
			`${NEGATIVE_ARCHIVE} is not the archive of the build receipt`,
		);
	return [app, mismatch];
}

interface GuestPart {
	user: string;
	host: string;
	identify: Map<string, string>;
	installed: Map<string, string>;
	mismatch: Map<string, string>;
	selfTest: Map<string, string>;
	report: string | null;
}

function guestPart(
	target: string,
	steps: Step[],
	receipt: BuildReceipt,
	[app, mismatch]: [Buffer, Buffer],
	work: string,
): GuestPart {
	const identify = step(steps, target, "identify", identifyScript());
	step(steps, target, "tools", toolsScript());
	push(target, app, "app.tgz");
	push(target, mismatch, "mismatch.tgz");
	const installed = step(
		steps,
		target,
		"install",
		installScript(receipt.app.archive.sha256, receipt.negative.archive.sha256),
	);
	const mismatchRun = step(steps, target, "mismatch", mismatchScript(), 300);
	const selfTest = step(
		steps,
		target,
		"self-test",
		selfTestScript(),
		SELF_TEST_LIMIT_SECONDS * 3,
	);
	const pulled = ssh(
		target,
		`${LIMACTL} shell --workdir / ${CLONE} /bin/cat ${REPORT}`,
	);
	const report = pulled.status === 0 ? pulled.stdout : null;
	if (report !== null) writeFileSync(join(work, "report.json"), report);
	return {
		user: identify.get("user") ?? "",
		host: identify.get("host") ?? "",
		identify,
		installed,
		mismatch: mismatchRun,
		selfTest,
		report,
	};
}

const num = (kv: Map<string, string>, key: string): number => {
	const v = kv.get(key) ?? "";
	return /^\d+$/.test(v) ? Number(v) : -1;
};

function parseReport(text: string | null): SelfTestReport | null {
	if (text === null) return null;
	const report = JSON.parse(text) as SelfTestReport;
	if (report.app !== "yen-direct")
		throw new Error("the report is not the app's");
	return report;
}

function recordOf(
	part: GuestPart,
	steps: Step[],
	boot: { kickstart: boolean; session: Record<string, string> },
	cleaned: { deleted: boolean; stop_error?: string },
	receipt: BuildReceipt,
): GuestRecord & Record<string, unknown> {
	const { installed: i, mismatch: m, selfTest: s } = part;
	return {
		app: {
			archive_sha256: receipt.app.archive.sha256,
			executable_sha256: i.get("app_executable_sha256") ?? "",
			installed: {
				bundle_id: i.get("bundle_id") ?? "",
				codesign: i.get("codesign") ?? "",
				gatekeeper: i.get("gatekeeper") ?? "",
				quarantine: i.get("app_quarantine") ?? "",
				signature: i.get("signature") ?? "",
			},
		},
		boot: { kickstart: boot.kickstart, session: boot.session },
		cleanup: cleaned,
		evidence: "executed",
		generator: "scripts/rebuild/79-direct-guest.ts",
		guest: {
			build: part.identify.get("build") ?? "",
			macos: part.identify.get("macos") ?? "",
		},
		negative: {
			archive_sha256: receipt.negative.archive.sha256,
			executable_sha256: i.get("mismatch_executable_sha256") ?? "",
			exit: num(m, "direct_exit"),
			header: m.get("direct_header") ?? "",
			linked: m.get("direct_linked") ?? "",
			open_exit: m.get("open_exit") ?? "",
			open_header: m.get("open_header") ?? "",
			open_linked: m.get("open_linked") ?? "",
			open_returned: m.get("open_returned") === "yes",
			processes_after: num(m, "mismatch_processes"),
			report_written: m.get("mismatch_report") === "yes",
			windows: num(m, "mismatch_windows"),
			windows_listed: num(m, "windows_listed"),
		},
		self_test: {
			app_ended: s.get("app_ended") === "yes",
			app_pid_recorded: s.get("app_pid_recorded") === "yes",
			app_processes_after: num(s, "app_processes_after"),
			app_window_owner: s.get("app_window_owner") ?? "",
			app_windows_at_sample: num(s, "app_windows"),
			crash_reports: num(s, "crash_reports"),
			report: parseReport(part.report),
			window_marker: s.get("window_marker") === "yes",
			windows_listed: num(s, "windows_listed"),
			zshrc_present_before: s.get("zshrc_present") === "yes",
		},
		steps,
		timing_claims: "none",
		ui: uiFactsOf(s),
	};
}

function refusePrivate(text: string, forbid: string[], work: string): void {
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	});
	if (findings.length > 0) {
		writeFileSync(join(work, "guest-run.rejected.json"), text);
		throw new Error(
			`guest record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
}

function readReceipt(): BuildReceipt {
	return JSON.parse(
		readFileSync(join(REPO_ROOT, BUILD_RECEIPT), "utf8"),
	) as BuildReceipt;
}

function rowsText(receipt: BuildReceipt, record: GuestRecord): string {
	return canonicalJsonl(claimRows(receipt, record));
}

function runGuest(forbid: string[]): void {
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	requireSafe(target, baseline);
	requireSafe(target, CLONE);
	const work = checkWorkDir(argValue("--work"));
	const keep = argValue("--keep");
	if (!keep || !existsSync(keep))
		throw new Error("--keep <78 keep dir> is required");
	const receipt = readReceipt();
	const bundles = archives(keep, receipt);
	waitForIdleHost(target);
	preflight(target, baseline);
	const cloned = ssh(
		target,
		`${LIMACTL} clone --tty=false ${baseline} ${CLONE}`,
		undefined,
		300,
	);
	if (cloned.status !== 0)
		throw new Error(`limactl clone exited ${cloned.status}`);
	const steps: Step[] = [];
	let part: GuestPart | null = null;
	let boot: ReturnType<typeof bootGuest> | null = null;
	let failure: string | null = null;
	try {
		boot = bootGuest(target, CLONE);
		part = guestPart(target, steps, receipt, bundles, work);
	} catch (error) {
		failure = error instanceof Error ? error.message : String(error);
	}
	const cleaned = cleanup(target);
	if (failure || !part || !boot) {
		console.error(
			`FAIL|direct-guest|step=${steps.at(-1)?.name ?? "boot"} deleted=${cleaned.deleted} ${failure}`,
		);
		process.exit(1);
	}
	mkdirSync(work, { recursive: true });
	const record = recordOf(part, steps, boot, cleaned, receipt);
	const text = canonicalJson(record);
	refusePrivate(text, [...forbid, part.user, part.host].filter(Boolean), work);
	const findings = guestFindings(record, receipt, readInputs());
	writeOrCheck(
		REPO_ROOT,
		[
			[GUEST_RECORD, text],
			[ROWS_FILE, rowsText(receipt, record)],
		],
		false,
	);
	for (const f of findings) console.error(`FAIL ${f}`);
	const passed =
		record.self_test.report?.steps.filter((s) => s.pass).length ?? 0;
	const receiptLine = `steps_passed=${passed} negative_exit=${record.negative.exit} negative_windows=${record.negative.windows} app_windows=${record.self_test.app_windows_at_sample} deleted=${cleaned.deleted} findings=${findings.length}`;
	if (findings.length > 0) {
		console.error(`FAIL|direct-guest|${receiptLine}`);
		process.exit(1);
	}
	console.log(`RAN|direct-guest|${receiptLine}`);
}

/** Judge the committed records offline and compare the rows. */
function check(forbid: string[]): void {
	const text = readFileSync(join(REPO_ROOT, GUEST_RECORD), "utf8");
	const record = JSON.parse(text) as GuestRecord;
	const receipt = readReceipt();
	const findings = [
		...guestFindings(record, receipt, readInputs()),
		...privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		}).map((f) => `private token: ${f.problem}`),
	];
	const stale = writeOrCheck(
		REPO_ROOT,
		[[ROWS_FILE, rowsText(receipt, record)]],
		true,
	);
	for (const f of findings) console.error(`FAIL ${f}`);
	if (findings.length > 0 || stale > 0) {
		console.error(
			`FAIL|direct-guest|findings=${findings.length} stale=${stale}`,
		);
		process.exit(1);
	}
	const steps = record.self_test.report?.steps.length ?? 0;
	console.log(
		`RAN|direct-guest|check steps=${steps} negative_exit=${record.negative.exit} findings=0 stale=0`,
	);
}

function main(): void {
	const forbid = forbidFromArgs();
	if (process.argv.includes("--check")) check(forbid);
	else runGuest(forbid);
}

if (import.meta.main) main();
