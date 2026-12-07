// Create the clean baseline instance every reference and candidate run clones
// (`_docs/16-rebuild.md` → Reference runs in the guest), or check its record.
//
// On the guest host it creates a new Lima `macos-27` instance from the cached
// restore image, applies the login setup of `18-guest-setup.ts` before the
// first login, restarts into the auto-login session, proves that no YEN file,
// preference domain or keychain item exists in the guest, stops it and writes
// `rebuild/guest/baseline.json`. YEN is never installed in the baseline.
// The SSH target and the guest's own names are never stored.
//
// Usage:
//   bun scripts/rebuild/19-guest-baseline.ts --ssh <target> [--instance yen-ref-base] --forbid <user>,<host>
//   bun scripts/rebuild/19-guest-baseline.ts --check [--forbid <user>,<host>]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { setupScript } from "./18-guest-setup";
import { writeChecked } from "./lib/checked-write";
import { bootGuest, instanceNames, stopGuest } from "./lib/guest-boot";
import {
	HOST_DISK_FLOOR_GIB,
	hostMeasure,
	inGuest,
	keyValues,
	LIMACTL,
	requireSafe,
	ssh,
} from "./lib/guest-remote";
import { argValue, REPO_ROOT } from "./lib/host";

export const BASELINE_RECORD = "rebuild/guest/baseline.json";
export const DEFAULT_BASELINE = "yen-ref-base";
/** Host disk one baseline needs beyond the floor: the evaluated instance used 28.5 GiB. */
const BASELINE_GIB = 30;

/** Inside the guest: what proves no YEN state exists. Counts only, never content. */
export const BASELINE_PROBE = `set -e
echo "macos=$(sw_vers -productVersion)"
echo "build=$(sw_vers -buildVersion)"
echo "app_bundles=$(ls -d /Applications/*.app 2>/dev/null | grep -ci yen || true)"
echo "home_yen_paths=$(find "$HOME" \\( -iname '*yenchat*' -o -name yen -o -iname 'YEN.app' \\) 2>/dev/null | wc -l | tr -d ' ')"
echo "home_broad_yen_names=$(find "$HOME" -iname '*yen*' 2>/dev/null | sed 's#.*/##' | sort -u | tr '\\n' ',')"
echo "library_yen_paths=$(find /Library /Applications -maxdepth 4 \\( -iname '*yenchat*' -o -iname 'YEN.app' \\) 2>/dev/null | wc -l | tr -d ' ')"
echo "library_broad_yen_names=$(find /Library /Applications -maxdepth 4 -iname '*yen*' 2>/dev/null | sed 's#.*/##' | sort -u | tr '\\n' ',')"
echo "trash_entries=$(ls -A "$HOME/.Trash" 2>/dev/null | wc -l | tr -d ' ')"
echo "pref_domains_yen=$(defaults domains | tr ',' '\\n' | grep -ci yenchat || true)"
echo "pref_files_yen=$(ls "$HOME/Library/Preferences" | grep -ci yenchat || true)"
echo "keychain_items_yen=$(security dump-keychain 2>/dev/null | grep -ci yenchat || true)"
echo "launch_services_yen=$(/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -dump 2>/dev/null | grep -ci com.yenchat || true)"
echo "xcode_select=$(xcode-select -p > /dev/null 2>&1 && echo present || echo absent)"
echo "clt_receipt=$(pkgutil --pkgs 2>/dev/null | grep -c CLTools || true)"
echo "setup_assistant_running=$(pgrep -x 'Setup Assistant' > /dev/null && echo yes || echo no)"
echo "guest_disk_used_gib=$(df -g / | awk 'NR==2{print $3}')"
echo "guest_disk_free_gib=$(df -g / | awk 'NR==2{print $4}')"
`;

/** The baseline facts the record holds; a missing probe field throws. */
export function parseBaselineProbe(text: string): Record<string, string> {
	const kv = keyValues(text);
	const names = [
		"macos",
		"build",
		"app_bundles",
		"home_yen_paths",
		"home_broad_yen_names",
		"library_yen_paths",
		"library_broad_yen_names",
		"trash_entries",
		"pref_domains_yen",
		"pref_files_yen",
		"keychain_items_yen",
		"launch_services_yen",
		"xcode_select",
		"clt_receipt",
		"setup_assistant_running",
		"guest_disk_used_gib",
		"guest_disk_free_gib",
	];
	const out: Record<string, string> = {};
	for (const name of names) {
		const value = kv.get(name);
		if (value === undefined || (value === "" && !name.includes("broad"))) {
			throw new Error(`baseline probe: ${name} missing`);
		}
		out[name] = value;
	}
	return out;
}

/** The YEN counts that must all be zero in a clean baseline. */
export const CLEAN_FIELDS = [
	"app_bundles",
	"home_yen_paths",
	"library_yen_paths",
	"pref_domains_yen",
	"pref_files_yen",
	"keychain_items_yen",
	"launch_services_yen",
] as const;

/** Findings for a baseline record: a non-zero YEN count, a missing field, a private token. */
export function baselineFindings(text: string, forbid: string[]): string[] {
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	}).map((f) => `${BASELINE_RECORD}: ${f.problem}`);
	const record = JSON.parse(text) as Record<string, unknown>;
	if (canonicalJson(record) !== text)
		findings.push("record is not canonical JSON");
	const proof = record.proof as Record<string, string> | undefined;
	if (!proof) return [...findings, "proof missing"];
	for (const field of CLEAN_FIELDS) {
		if (proof[field] !== "0")
			findings.push(`proof.${field} is ${proof[field] ?? "missing"}, not 0`);
	}
	if (record.yen_installed !== false)
		findings.push("yen_installed must be false");
	if (record.state !== "stopped") findings.push("state must be stopped");
	return findings;
}

function cacheKib(target: string): number {
	const result = ssh(target, `du -sk "$HOME/Library/Caches/lima" | cut -f1`);
	if (result.status !== 0) throw new Error("cannot measure Lima's cache");
	return Number(result.stdout.trim());
}

function instanceKib(target: string, instance: string): number {
	const result = ssh(target, `du -sk "$HOME/.lima/${instance}" | cut -f1`);
	if (result.status !== 0) throw new Error("cannot measure the instance");
	return Number(result.stdout.trim());
}

function create(target: string, instance: string): Record<string, unknown> {
	const before = hostMeasure(target);
	if (before.disk_free_gib < HOST_DISK_FLOOR_GIB + BASELINE_GIB) {
		throw new Error(
			`host disk ${before.disk_free_gib} GiB is below ${HOST_DISK_FLOOR_GIB + BASELINE_GIB} GiB`,
		);
	}
	if (instanceNames(target).includes(instance)) {
		throw new Error(`instance ${instance} already exists`);
	}
	const cacheBefore = cacheKib(target);
	const made = ssh(
		target,
		`${LIMACTL} create --name ${instance} --cpus 3 --memory 4 --disk 64 --mount-none --tty=false template:macos-27`,
		undefined,
		3600,
	);
	if (made.status !== 0)
		throw new Error(
			`limactl create exited ${made.status}: ${made.stderr.slice(-800)}`,
		);
	const cacheAfter = cacheKib(target);
	// First boot: no auto-login yet, so Lima's boot scripts finish.
	const first = ssh(
		target,
		`${LIMACTL} start --tty=false --timeout 10m ${instance}`,
		undefined,
		900,
	);
	if (first.status !== 0)
		throw new Error(`first limactl start exited ${first.status}`);
	const setup = keyValues(inGuest(target, instance, setupScript(), 300));
	if (
		Number(setup.get("setup_keys") ?? 0) < 16 ||
		setup.get("agent_ok") !== "1"
	) {
		throw new Error("login setup did not write its keys and agent");
	}
	if (
		setup.get("auto_login_user_set") !== "yes" ||
		Number(setup.get("kcpassword_bytes") ?? 0) === 0
	) {
		throw new Error("login setup did not turn on auto-login");
	}
	const firstStop = stopGuest(target, instance);
	const boot = bootGuest(target, instance);
	const proof = parseBaselineProbe(
		inGuest(target, instance, BASELINE_PROBE, 300),
	);
	const stop = stopGuest(target, instance);
	const after = hostMeasure(target);
	return {
		boot,
		cache_grew_kib: cacheAfter - cacheBefore,
		create_seconds: made.seconds,
		first_start_seconds: first.seconds,
		first_stop_seconds: firstStop,
		host_after: after,
		host_before: before,
		instance_disk_mib: Math.round(instanceKib(target, instance) / 1024),
		proof,
		setup: Object.fromEntries(setup),
		stop_seconds: stop,
	};
}

function main(): void {
	const forbid = forbidFromArgs();
	if (process.argv.includes("--check")) {
		const path = join(REPO_ROOT, BASELINE_RECORD);
		if (!existsSync(path)) {
			console.error(`FAIL|guest-baseline|${BASELINE_RECORD} missing`);
			process.exit(1);
		}
		const findings = baselineFindings(readFileSync(path, "utf8"), forbid);
		for (const f of findings) console.error(`FAIL ${f}`);
		if (findings.length > 0) {
			console.error(`FAIL|guest-baseline|findings=${findings.length}`);
			process.exit(1);
		}
		console.log(`RAN|guest-baseline|findings=0 stale=0`);
		return;
	}
	const target = argValue("--ssh") ?? "";
	const instance = argValue("--instance") ?? DEFAULT_BASELINE;
	requireSafe(target, instance);
	if (forbid.length === 0) {
		throw new Error("--forbid <guest-host user>,<guest-host name> is required");
	}
	const facts = create(target, instance);
	const record = canonicalJson({
		created_with: `limactl create --name ${instance} --cpus 3 --memory 4 --disk 64 --mount-none --tty=false template:macos-27`,
		generator: "scripts/rebuild/19-guest-baseline.ts",
		hosts: { guest_host: "second-mac" },
		instance: instance,
		login_setup:
			"scripts/rebuild/18-guest-setup.ts setup script, run inside the guest before the first login",
		state: "stopped",
		yen_installed: false,
		...facts,
	});
	const findings = baselineFindings(record, forbid);
	if (findings.length > 0) {
		for (const f of findings) console.error(`FAIL ${f}`);
		console.error(`FAIL|guest-baseline|findings=${findings.length}`);
		process.exit(1);
	}
	writeChecked(BASELINE_RECORD, record);
	console.log(`RAN|guest-baseline|instance=${instance} findings=0 written=1`);
}

if (import.meta.main) main();
