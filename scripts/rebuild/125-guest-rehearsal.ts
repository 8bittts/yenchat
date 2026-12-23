// The update rehearsal in a disposable clone of the guest baseline
// (`_docs/16-rebuild.md` → Update rehearsal): a released YEN, installed from
// its public image, takes the archive that ships through its own updater. The
// feed and the archive come from a server inside the clone, which alone
// resolves `yen.chat` to itself and trusts the server's certificate. The
// steps and what each must print are `lib/guest-rehearsal.ts`; the record is
// `rebuild/guest/rehearsal/<run>.json`, written only when every step held.
//
// Usage:
//   bun scripts/rebuild/125-guest-rehearsal.ts --release <dir>
//   bun scripts/rebuild/125-guest-rehearsal.ts --run <ur-run> --release <dir>
//     --ssh <target> --work <scratch dir> --forbid <user>,<host> [--baseline yen-ref-base]
//   bun scripts/rebuild/125-guest-rehearsal.ts --check [--release <dir>]
//
// `--release` alone judges the release folder offline: `yen-<build>.dmg`,
// `appcast.xml` and the deltas, as the release step wrote them, against the
// public key of the app. It never needs the private key.

import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	cloneName,
	executeIn,
	install,
	parseParams,
	preflight,
	push,
	pushFixture,
	screenshot,
	step,
	waitIdle,
} from "./28-guest-run";
import { writeChecked } from "./lib/checked-write";
import { bootGuest, instanceStatus, stopGuest } from "./lib/guest-boot";
import { guestNames, requiredForbid } from "./lib/guest-record";
import {
	cloneFindings,
	EARLIER_VERSION,
	homeScripts,
	type Inputs,
	logsScript,
	OLD_RELEASE,
	play,
	REHEARSAL_KIND,
	REHEARSALS,
	type RehearsalRecord,
	rehearsalFindings,
	rehearsalSteps,
	updateLine,
} from "./lib/guest-rehearsal";
import {
	guestShellCommand,
	LIMACTL,
	requireSafe,
	ssh,
	sshBytes,
} from "./lib/guest-remote";
import { identifyScript, sessionsScript, toolsScript } from "./lib/guest-run";
import { survivalToolsScript } from "./lib/guest-survival";
import { argValue, checkWorkDir, mustRun, REPO_ROOT } from "./lib/host";
import { watchSignals } from "./lib/interrupt";
import {
	baseCheckScript,
	baseScript,
	desktopScript,
	REHEARSAL_BASE,
} from "./lib/rehearsal-base";
import {
	buildOf,
	FEEDS,
	type Release,
	readRelease,
	releaseUrl,
} from "./lib/rehearsal-release";

const recordPath = (run: string) => `rebuild/guest/rehearsal/${run}.json`;

const plistKey = () =>
	mustRun("/usr/bin/plutil", [
		"-extract",
		"SUPublicEDKey",
		"raw",
		join(REPO_ROOT, "yen-app/inherited/macos/YEN-Info.plist"),
	]).trim();

/** The version, minimum system and archive digest the site is to publish. */
function published(): { version: string; minOS: string; sha256: string } {
	return JSON.parse(
		readFileSync(join(REPO_ROOT, "public/stable/version.json"), "utf8"),
	);
}

function releaseFrom(folder: string): Release {
	const { version, minOS, sha256: named } = published();
	return readRelease(folder, version, plistKey(), minOS, named);
}

const deltaDigests = (release: Release): Record<string, string> =>
	Object.fromEntries(release.deltas.map((d) => [d.from, sha256(d.data)]));

/** The server, its `bun`, the feeds and the files of the release, as one archive. */
export function toolsArchive(work: string, release: Release): Buffer {
	const dir = mkdtempSync(join(work, "tools-"));
	for (const d of ["feeds", "files"])
		mkdirSync(join(dir, d), { recursive: true });
	copyFileSync(process.execPath, join(dir, "bun"));
	copyFileSync(
		join(REPO_ROOT, "scripts/rebuild/lib/rehearsal-server.ts"),
		join(dir, "server.ts"),
	);
	writeFileSync(join(dir, "mode"), "shipped\n");
	for (const feed of FEEDS)
		writeFileSync(join(dir, "feeds", `${feed}.xml`), release.feeds[feed]);
	for (const { name, data } of [release.archive, ...release.deltas])
		writeFileSync(join(dir, "files", name), data);
	const tar = `${dir}.tgz`;
	mustRun("/usr/bin/tar", [
		"--no-mac-metadata",
		"--no-xattrs",
		"-czf",
		tar,
		"-C",
		dir,
		".",
	]);
	return readFileSync(tar);
}

/** The app the run installs from an image: a released one, the one that ships, or that one under an earlier version. */
function appArgs(
	run: string,
	release: Release,
	folder: string,
	scratch: string,
) {
	const from = REHEARSALS[run]?.from;
	const image = join(folder, release.archive.name);
	if (from === EARLIER_VERSION) {
		const earlier = join(mkdtempSync(join(scratch, "earlier-")), "yen.dmg");
		mustRun("/bin/bash", [
			join(REPO_ROOT, "scripts/rebuild/lib/earlier-copy.sh"),
			image,
			earlier,
			from,
		]);
		return {
			"--app": `file:${earlier}`,
			"--sha256": sha256(readFileSync(earlier)),
			"--version": from,
		};
	}
	if (from === OLD_RELEASE.version)
		return {
			"--app": `url:${releaseUrl(from)}`,
			"--sha256": OLD_RELEASE.sha256,
			"--version": from,
		};
	if (from) return {};
	return {
		"--app": `file:${image}`,
		"--sha256": release.archive.sha256,
		"--version": release.version,
	};
}

/** Copy the raw logs of the clone to the scratch folder. */
function keepLogs({ target, clone }: Context, scratch: string): void {
	const logs = sshBytes(target, guestShellCommand(clone), logsScript(), 300);
	if (logs.status !== 0)
		throw new Error(`exit ${logs.status} ${logs.stderr.trim().slice(-300)}`);
	writeFileSync(join(scratch, "logs.tgz"), logs.stdout);
	console.log(`KEPT|guest-rehearsal|logs=${logs.stdout.length} dir=${scratch}`);
}

/** Take one picture of the clone's screen from the guest's host, for a person to read. */
function keepPicture(ctx: Context, scratch: string, name: string): void {
	const shot = screenshot(ctx.target, ctx.clone);
	if (shot) writeFileSync(join(scratch, `${name}.png`), shot);
	console.log(`KEPT|guest-rehearsal|picture=${shot ? `${name}.png` : "none"}`);
}

function guestPart(
	ctx: Context,
	run: string,
	inputs: Inputs,
	tools: Buffer | null,
	scratch: string,
) {
	const { target, clone, steps } = ctx;
	const go = (name: string, script: string, seconds = 900) => {
		const markers = step(steps, target, clone, name, script, seconds);
		writeFileSync(join(scratch, "steps.json"), canonicalJson(steps));
		return markers;
	};
	const names = guestNames(go("identify", identifyScript()));
	go("tools", toolsScript());
	go("sv-tools", survivalToolsScript());
	pushFixture(ctx);
	for (const [name, script] of homeScripts()) go(name, script);
	install(ctx);
	if (REHEARSALS[run]?.from) go("sessions", sessionsScript(true));
	if (tools) push(target, clone, tools, "tools.tgz");
	const findings = play(rehearsalSteps(run, inputs), {
		run: (name, script, seconds) =>
			Object.fromEntries(go(name, script, seconds)),
		keep: () => keepLogs(ctx, scratch),
		picture: (name) => keepPicture(ctx, scratch, name),
		say: (line) => console.log(line),
	});
	return { names, findings };
}

function runRehearsal(run: string, folder: string): void {
	const spec = REHEARSALS[run];
	if (!spec) throw new Error(`--run ${Object.keys(REHEARSALS).join("|")}`);
	const forbid = requiredForbid();
	if (published().sha256 === "")
		console.log(
			"SKIP|guest-rehearsal|version.json names no sha256, so the archive is not compared with it",
		);
	const target = argValue("--ssh") ?? "";
	const baseline =
		argValue("--baseline") ?? (spec.from ? REHEARSAL_BASE : DEFAULT_BASELINE);
	const clone = cloneName(run);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const work = checkWorkDir(argValue("--work"));
	const scratch = join(work, run);
	mkdirSync(scratch, { recursive: true });
	const release = releaseFrom(folder);
	const tools = spec.from ? toolsArchive(scratch, release) : null;
	const inputs: Inputs = {
		version: release.version,
		appcast_sha256: release.appcastSha256,
		archive: { name: release.archive.name, sha256: release.archive.sha256 },
		deltas: deltaDigests(release),
		tools: {
			sha256: sha256(tools ?? ""),
			feed_bytes: Buffer.byteLength(release.feeds.shipped),
		},
	};
	const app: Record<string, string> = appArgs(run, release, folder, scratch);
	const params = parseParams(
		(flag) =>
			({
				"--run-id": run,
				"--fixture": spec.fixture,
				"--sessions": spec.from ? "on" : "off",
				...app,
			})[flag],
		updateLine(spec),
	);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		run,
		(s) =>
			guestPart(
				{ target, clone, params, work, steps: s },
				run,
				inputs,
				tools,
				scratch,
			),
	);
	const record = canonicalJson({
		kind: REHEARSAL_KIND,
		run,
		baseline,
		feed_served_by: spec.from ? "the clone, as https://yen.chat" : "none",
		inputs,
		steps,
		boot,
		cleanup: after,
		evidence: "executed",
		generator: "scripts/rebuild/125-guest-rehearsal.ts --run",
		host_before: hostBefore,
		idle_wait_seconds: waited,
	});
	const problems = [
		...result.findings,
		...cloneFindings(after),
		...privateTokenFindings(record, {
			privacy: machinePrivacyContext(),
			forbid: [...forbid, ...result.names],
		}).map((f) => `record privacy: ${f.problem}`),
	];
	if (problems.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), record);
		console.error(
			`FAIL|guest-rehearsal|run=${run} findings=${problems.length}`,
		);
		for (const p of problems) console.error(`FINDING|${p}`);
		process.exit(1);
	}
	writeChecked(recordPath(run), record);
	console.log(
		`RAN|guest-rehearsal|run=${run} steps=${steps.length} deleted=${after.deleted}`,
	);
}

/**
 * A finding for each run with no record, a record that does not stand, or one of
 * another archive or, when a release folder gives them, of another appcast or other deltas.
 */
export function checkFindings(
	root: string,
	archiveSha256: string,
	...[deltas, appcastSha256]: [] | [Record<string, string>, string]
): string[] {
	if (!/^[0-9a-f]{64}$/.test(archiveSha256))
		return ["public/stable/version.json names no archive digest yet"];
	return Object.keys(REHEARSALS).flatMap((run) => {
		const path = join(root, recordPath(run));
		if (!existsSync(path)) return [`${run}: no record`];
		const r = JSON.parse(readFileSync(path, "utf8")) as RehearsalRecord;
		return [
			...(r.kind === REHEARSAL_KIND && r.run === run
				? []
				: [`${run}: not its record`]),
			...(r.inputs.archive.sha256 === archiveSha256
				? []
				: [`${run}: the record is of another archive; run again`]),
			...(deltas === undefined || Bun.deepEquals(r.inputs.deltas, deltas)
				? []
				: [`${run}: the record is of other deltas; run again`]),
			...(deltas === undefined ||
			(typeof appcastSha256 === "string" &&
				/^[0-9a-f]{64}$/.test(appcastSha256) &&
				r.inputs.appcast_sha256 === appcastSha256)
				? []
				: [`${run}: missing or different appcast digest; run again`]),
			...rehearsalFindings(r),
		];
	});
}

/** Before the release is public, `--release` names the folder whose image, appcast and deltas the records must name. */
function check(folder: string | undefined): void {
	const release = folder ? releaseFrom(folder) : undefined;
	const digest = release?.archive.sha256 ?? published().sha256;
	const findings = release
		? checkFindings(
				REPO_ROOT,
				digest,
				deltaDigests(release),
				release.appcastSha256,
			)
		: checkFindings(REPO_ROOT, digest);
	for (const f of findings) console.error(`FINDING|${f}`);
	console.log(
		`${findings.length === 0 ? "RAN" : "FAIL"}|guest-rehearsal|runs=${Object.keys(REHEARSALS).length} archive=${digest || "none"} findings=${findings.length}`,
	);
	if (findings.length > 0) process.exit(1);
}

/**
 * Run `part` in the base and stop the base, also after a failure or Control-C:
 * while it runs, every other guest run waits. It is never deleted, because a
 * person trusted its certificate.
 */
function inBase<T>(target: string, part: () => T): T {
	watchSignals();
	const problems: string[] = [];
	const attempt = <R>(work: () => R): R | undefined => {
		try {
			return work();
		} catch (error) {
			problems.push((error as Error).message);
		}
	};
	const result = attempt(part);
	attempt(() => {
		if (instanceStatus(target, REHEARSAL_BASE) !== "Stopped")
			stopGuest(target, REHEARSAL_BASE);
	});
	if (problems.length > 0)
		throw new Error(`${REHEARSAL_BASE}: ${problems.join("; ")}`);
	return result as T;
}

/** Clone the clean base, put the certificate in it and stop it, for a person to trust. */
function prepareBase(target: string): void {
	waitIdle(target);
	preflight(target, DEFAULT_BASELINE, REHEARSAL_BASE);
	const made = ssh(
		target,
		`${LIMACTL} clone --tty=false ${DEFAULT_BASELINE} ${REHEARSAL_BASE}`,
		undefined,
		300,
	);
	if (made.status !== 0) throw new Error(`limactl clone exited ${made.status}`);
	const look = (name: string, script: string) => {
		bootGuest(target, REHEARSAL_BASE);
		return step([], target, REHEARSAL_BASE, name, script, 120);
	};
	const { got, shown } = inBase(target, () => {
		const got = look("rh-base", baseScript());
		stopGuest(target, REHEARSAL_BASE);
		return { got, shown: look("rh-base-desktop", desktopScript()) };
	});
	console.log(
		`RAN|guest-rehearsal|base=${REHEARSAL_BASE} root_key=${got.get("root_key")} desktop=${shown.get("desktop")} trusted=no, a person does that`,
	);
}

/** Stop the base after the person's step, and fail unless macOS trusts its certificate. */
function finishBase(target: string): void {
	const got = inBase(target, () => {
		if (instanceStatus(target, REHEARSAL_BASE) !== "Running")
			bootGuest(target, REHEARSAL_BASE);
		return step(
			[],
			target,
			REHEARSAL_BASE,
			"rh-base-check",
			baseCheckScript(),
			120,
		);
	});
	const ok =
		got.get("trusted") === "yes" &&
		got.get("root_key") === "absent" &&
		got.get("password_window") === "closed";
	console.log(
		`${ok ? "RAN" : "FAIL"}|guest-rehearsal|base=${REHEARSAL_BASE} trusted=${got.get("trusted")} root_key=${got.get("root_key")} password_window=${got.get("password_window")}`,
	);
	if (!ok) process.exit(1);
}

function base(action: string): void {
	const target = argValue("--ssh") ?? "";
	requireSafe(target, REHEARSAL_BASE);
	if (action === "prepare") prepareBase(target);
	else if (action === "finish") finishBase(target);
	else throw new Error("--base prepare|finish");
}

function main(): void {
	const action = argValue("--base");
	const run = argValue("--run");
	const folder = argValue("--release");
	if (process.argv.includes("--check")) check(folder);
	else if (action) base(action);
	else if (!folder)
		throw new Error("give --release <dir>, with or without --run, or --check");
	else if (run) runRehearsal(run, folder);
	else {
		const r = releaseFrom(folder);
		console.log(
			`RAN|guest-rehearsal|version=${r.version} build=${buildOf(r.version)} archive=${r.archive.sha256} deltas=${r.deltas.map((d) => d.from).join(",") || "none"}`,
		);
	}
}

if (import.meta.main) main();
