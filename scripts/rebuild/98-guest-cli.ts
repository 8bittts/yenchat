// Config, CLI and bundled-tool parity of the pinned 1.313 release and the
// candidate, in one disposable clone of the guest baseline
// (`_docs/16-rebuild.md` → Config and CLI parity in the guest).
//
// One run installs the release, stages it and the candidate as `39` does,
// then for each app in turn replaces the installed bundle in place, runs the
// fixed command list of `lib/guest-cli.ts` with a fixed home, the validate
// and show actions on each config fixture, and one launch per fixture and
// per preference seed, which must stay alive for LAUNCH_ALIVE_SECONDS. The
// record is `rebuild/guest/cli/cli-parity.json`; text outputs are kept only
// normalized and only when they hold no path, user or host name.
//
// Usage:
//   bun scripts/rebuild/98-guest-cli.ts --run --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> --tar <candidate tar> [--reverse | --compat] [--smoke] [--baseline yen-ref-base]
//   bun scripts/rebuild/98-guest-cli.ts --fixtures
//   bun scripts/rebuild/98-guest-cli.ts [--check] [--forbid <user>,<host>]
//
// `--reverse` runs the candidate first and writes `cli-reverse.json`.
// `--compat` runs the compat plan (`COMPAT_PLAN`: the 1.313 config fixture
// and its launch, no command), the release first, and writes `cli-compat.json`.
// `--smoke` runs two commands and one fixture and writes the record to the
// work folder only. `--fixtures` writes the fixture folder and its manifests.
// The default mode writes `rebuild/rows/guest-cli.jsonl` from the committed
// records and the outcome fields of `IAC-config-file-compat` from the compat
// record; `--check` judges them offline (`lib/guest-cli-check.ts`).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	privacyFindings,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	checkoutCli,
	cloneName,
	executeIn,
	install,
	parseParams,
	preflight,
	push,
	type Step,
	step,
} from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import {
	APPS,
	type App,
	type CliPlan,
	COMMANDS,
	COMPAT_PLAN,
	CONFIG_FIXTURES,
	type CommandResult,
	cliHomeScript,
	collectCliScript,
	commandMarker,
	commandsScript,
	configScript,
	fixtureBytes,
	fixturesScript,
	type LaunchResult,
	launchOutcome,
	launchScript,
	markerKey,
	normalizePath,
	outsideOf,
	PARITY_PLAN,
	planSha256,
	prepareLaunchScript,
	type StreamFacts,
} from "./lib/guest-cli";
import {
	type Cause,
	CLI_CAUSES,
	CLI_COMPAT,
	CLI_RECORD,
	CLI_REVERSE,
	CLI_ROWS,
	type CliRecord,
	checkFindings,
	cliRows,
	compatRowWrite,
	differencesOf,
	FIXTURE_FOLDER,
	fixtureFolderFiles,
	type LaunchEntry,
	readCliRecords,
	staticTable,
	withCauses,
} from "./lib/guest-cli-check";
import { LIMACTL, sshBytes } from "./lib/guest-remote";
import { cliExtractScript, identifyScript } from "./lib/guest-run";
import {
	replaceScript,
	type StateSnapshot,
	stageCandidateScript,
	stageReleaseScript,
	stateOf,
	stateScript,
} from "./lib/guest-survival";
import { type Pins, pinsOfBuild, readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

/** The longest a normalized text may be to be kept in the record. */
const TEXT_LIMIT = 16 * 1024;

interface Names {
	home: string;
	user: string;
	host: string;
}

/** The guest's names become placeholders; the run folders become `$RUN`. */
export function normalizeText(text: string, names: Names): string {
	let out = text;
	out = out.replace(
		/\/Users\/Shared\/yen-run\/cli\/(?:home-[a-z]+|hv-[a-z]+-[a-z0-9-]+)/g,
		"$HOME",
	);
	if (names.home) out = out.split(names.home).join("$HOME");
	out = out.replace(/\/Users\/Shared\/yen-run/g, "$RUN");
	return out;
}

/** A text is kept only when it is UTF-8, short, and holds no private token or forbidden name. */
function keepText(
	bytes: Buffer,
	names: Names,
	forbid: string[],
): { text: string | null; omitted: string | null } {
	const text = bytes.toString("utf8");
	if (!Buffer.from(text, "utf8").equals(bytes))
		return { text: null, omitted: "not-utf8" };
	const norm = normalizeText(text, names);
	if (norm.length > TEXT_LIMIT) return { text: null, omitted: "too-long" };
	if (!clean(norm, names, forbid))
		return { text: null, omitted: "private-shape" };
	return { text: norm, omitted: null };
}

function clean(text: string, names: Names, forbid: string[]): boolean {
	return (
		privacyFindings(text, "text", machinePrivacyContext()).length === 0 &&
		privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid: [...forbid, names.user, names.host].filter(Boolean),
		}).length === 0
	);
}

/** The normalized lines of a raw output that pass the privacy filter, for the difference lists. */
export function cleanLines(
	bytes: Buffer,
	names: Names,
	forbid: string[],
): string[] {
	return normalizeText(bytes.toString("utf8"), names)
		.split("\n")
		.filter((l) => clean(l, names, forbid));
}

function readOut(dir: string, path: string): Buffer {
	return readFileSync(join(dir, path));
}

function streamOf(
	dir: string,
	base: string,
	facts: { size: number; sha256: string },
	names: Names,
	forbid: string[],
): StreamFacts {
	const bytes = readOut(dir, base);
	if (bytes.length !== facts.size || sha256(bytes) !== facts.sha256)
		throw new Error(`${base}: the collected bytes are not the marker's`);
	const kept = keepText(bytes, names, forbid);
	return {
		size: facts.size,
		sha256: facts.sha256,
		normalized_sha256: sha256(
			Buffer.from(normalizeText(bytes.toString("latin1"), names), "latin1"),
		),
		text: kept.text,
		text_omitted: kept.omitted,
	};
}

function resultOf(
	kv: Map<string, string>,
	key: string,
	dir: string,
	base: string,
	names: Names,
	forbid: string[],
): CommandResult {
	const m = commandMarker(kv.get(key));
	return {
		exit: m.exit,
		timed_out: m.timed_out,
		seconds: m.seconds,
		installer_seen: m.installer_seen,
		stdout: streamOf(dir, `${base}.out`, m.out, names, forbid),
		stderr: streamOf(dir, `${base}.err`, m.err, names, forbid),
	};
}

interface AppRaw {
	commands: Map<string, string>;
	config: Map<string, string>;
	launches: Record<
		string,
		{ kv: Map<string, string>; before: StateSnapshot; after: StateSnapshot }
	>;
}

interface Raw {
	names: Names;
	release: Map<string, string>;
	candidate: Map<string, string>;
	apps: Record<App, AppRaw>;
	tgz: string;
}

interface Plan extends CliPlan {
	/** The order the two apps run in the clone; the committed run puts 1.313 first. */
	order: App[];
	/** The plan whose digest the record carries. */
	spec: CliPlan;
}

export function stageBoth(
	steps: Step[],
	ctx: Context,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
): { release: Map<string, string>; candidate: Map<string, string> } {
	install(ctx);
	const release = step(
		steps,
		ctx.target,
		ctx.clone,
		"sv-stage-release",
		stageReleaseScript(),
	);
	if (release.get("executable_sha256") !== pins.release.executable_sha256)
		throw new Error("the installed release is not the pinned executable");
	push(ctx.target, ctx.clone, built.archive, "app.tgz");
	const candidate = step(
		steps,
		ctx.target,
		ctx.clone,
		"sv-stage-candidate",
		stageCandidateScript(built.record.archive_sha256),
	);
	checkBuiltInstall(candidate, built.record);
	if (candidate.get("executable_sha256") !== pins.candidate.executable_sha256)
		throw new Error("the staged candidate is not the pinned executable");
	return { release, candidate };
}

/** The fixture archive: one folder per fixture of the plan, every file as the plan's bytes. */
function fixtureArchive(work: string, spec: CliPlan): Buffer {
	const dir = mkdtempSync(join(work, "fx-"));
	for (const f of spec.fixtures) {
		mkdirSync(join(dir, f.id), { recursive: true });
		for (const file of f.files)
			writeFileSync(join(dir, f.id, file.name), fixtureBytes(file));
	}
	const tar = spawnSync("/usr/bin/tar", ["-czf", "-", "-C", dir, "."], {
		maxBuffer: 64 * 1024 * 1024,
		env: { NODE_ENV: "production", COPYFILE_DISABLE: "1" },
	});
	if (tar.status !== 0 || !tar.stdout?.length)
		throw new Error("fixture tar failed");
	return tar.stdout;
}

const sha256 = (b: Buffer) =>
	new Bun.CryptoHasher("sha256").update(b).digest("hex");

function appPart(
	steps: Step[],
	ctx: Context,
	app: App,
	pins: Pins,
	plan: Plan,
): AppRaw {
	const g = (name: string, script: string, timeout = 900) =>
		step(steps, ctx.target, ctx.clone, name, script, timeout);
	const r = g(`sv-replace-${app}`, replaceScript(app));
	const want =
		app === "release"
			? pins.release.executable_sha256
			: pins.candidate.executable_sha256;
	if (
		r.get("installed_exe_sha256") !== want ||
		r.get("codesign") !== "verified"
	)
		throw new Error(`the replaced bundle is not the ${app}`);
	const commands = g(
		`cli-commands-${app}`,
		commandsScript(app, plan.commands),
		1800,
	);
	const config = g(`cli-config-${app}`, configScript(app, plan.fixtures), 1800);
	const launches: AppRaw["launches"] = {};
	for (const id of plan.launches) {
		g(`cli-prepare-${app}-${id}`, prepareLaunchScript(app, id));
		const before = stateOf(
			g(`sv-state-${app[0]}-${id}-b`, stateScript(`${app[0]}-${id}-b`)),
			"before",
		);
		const kv = g(`cli-launch-${app}-${id}`, launchScript(app, id), 300);
		const after = stateOf(
			g(`sv-state-${app[0]}-${id}-a`, stateScript(`${app[0]}-${id}-a`)),
			"after",
		);
		launches[id] = { kv, before, after };
	}
	return { commands, config, launches };
}

function guestPart(
	ctx: Context,
	built: ReturnType<typeof builtFromTar>,
	cli: ReturnType<typeof checkoutCli>,
	pins: Pins,
	plan: Plan,
	fx: Buffer,
): Raw {
	const steps = ctx.steps;
	const id = step(steps, ctx.target, ctx.clone, "identify", identifyScript());
	const names = {
		home: id.get("home") ?? "",
		user: id.get("user") ?? "",
		host: id.get("host") ?? "",
	};
	if (!names.home || !names.user) throw new Error("guest names missing");
	step(
		steps,
		ctx.target,
		ctx.clone,
		"sv-tools",
		"set -e\nmkdir -p /Users/Shared/yen-run/sv\necho marker=sv-tools\n",
	);
	const staged = stageBoth(steps, ctx, built, pins);
	push(ctx.target, ctx.clone, cli.archive, "cli.tgz");
	step(
		steps,
		ctx.target,
		ctx.clone,
		"cli",
		cliExtractScript(cli.record.archive_sha256, cli.record.files),
	);
	push(ctx.target, ctx.clone, fx, "fx.tgz");
	step(
		steps,
		ctx.target,
		ctx.clone,
		"cli-fixtures",
		fixturesScript(sha256(fx), plan.spec.fixtures),
	);
	step(steps, ctx.target, ctx.clone, "cli-home", cliHomeScript());
	const apps = {} as Record<App, AppRaw>;
	for (const app of plan.order)
		apps[app] = appPart(steps, ctx, app, pins, plan);
	const tar = sshBytes(
		ctx.target,
		`${LIMACTL} shell --workdir / ${ctx.clone} /bin/sh -s`,
		collectCliScript(),
		600,
	);
	if (tar.status !== 0 || tar.stdout.length === 0)
		throw new Error("the output folder was not collected");
	const tgz = join(ctx.work, "cli-out.tgz");
	writeFileSync(tgz, tar.stdout);
	return {
		names,
		release: staged.release,
		candidate: staged.candidate,
		apps,
		tgz,
	};
}

function launchOf(kv: Map<string, string>, newLines: string[]): LaunchResult {
	const num = (k: string) => {
		const v = Number(kv.get(k));
		if (!Number.isInteger(v)) throw new Error(`a launch printed no ${k}`);
		return v;
	};
	const cfg = kv.get("config_after") ?? "none";
	const [size, digest] = cfg.split("|");
	const { outside, other } = outsideOf(newLines);
	if (Number(kv.get("new_files")) !== newLines.filter(Boolean).length)
		throw new Error("the collected new-file list is not the marker's");
	const base = {
		pid_found: kv.get("pid_found") === "yes",
		alive_seconds: kv.has("alive_seconds")
			? Number(kv.get("alive_seconds"))
			: null,
		alive_at_end: kv.get("alive_at_end") === "yes",
		ended_by: kv.get("ended_by") ?? "none",
		crash_new: num("crash_new"),
		ips_new: num("ips_new"),
		installer_new: num("installer_new"),
		installer_running: num("installer_running"),
		outside,
		other_changed: other,
		config_after:
			cfg === "none" ? null : { size: Number(size), sha256: String(digest) },
	};
	return { ...base, outcome: launchOutcome(base) };
}

interface AppFacts {
	commands: Record<string, CommandResult>;
	fixtures: Record<string, { validate: CommandResult; show: CommandResult }>;
	launches: Record<string, LaunchEntry>;
	home: string[];
}

/** The facts of one app: every command, fixture and launch result, read from its markers and collected outputs. */
function collectApp(
	raw: Raw,
	app: App,
	plan: Plan,
	dir: string,
	forbid: string[],
): AppFacts {
	const a = raw.apps[app];
	const res = (kv: Map<string, string>, key: string, base: string) =>
		resultOf(kv, key, dir, base, raw.names, forbid);
	const commands = Object.fromEntries(
		plan.commands.map((c) => [
			c.id,
			res(a.commands, markerKey("c", c.id), `cmd/${c.id}`),
		]),
	);
	const fixtures = Object.fromEntries(
		plan.fixtures.map((f) => [
			f.id,
			{
				validate: res(a.config, markerKey("v", f.id), `cfg/validate-${f.id}`),
				show: res(a.config, markerKey("s", f.id), `cfg/show-${f.id}`),
			},
		]),
	);
	const launches = Object.fromEntries(
		plan.launches.map((id) => {
			const l = a.launches[id];
			if (!l) throw new Error(`${app} ${id}: no launch`);
			const lines = readFileSync(
				join(dir, `launch-${id}.new.txt`),
				"utf8",
			).split("\n");
			return [
				id,
				{ result: launchOf(l.kv, lines), before: l.before, after: l.after },
			];
		}),
	);
	const home = readFileSync(join(dir, "home-files.txt"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((p) => normalizePath(normalizeText(p, raw.names)));
	return { commands, fixtures, launches, home: [...new Set(home)].sort() };
}

/** One map of `id → {release, candidate}` from the two apps' maps. */
function merge<T>(
	per: Record<App, AppFacts>,
	pick: (f: AppFacts) => Record<string, T>,
): Record<string, Record<App, T>> {
	const out: Record<string, Record<App, T>> = {};
	for (const app of APPS)
		for (const [id, v] of Object.entries(pick(per[app]))) {
			out[id] ??= {} as Record<App, T>;
			(out[id] as Record<App, T>)[app] = v;
		}
	return out;
}

function buildRecord(
	raw: Raw,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
	plan: Plan,
	forbid: string[],
	meta: {
		id: string;
		boot: unknown;
		cleanup: Record<string, unknown>;
		host_before: unknown;
		steps: Step[];
		waited: number;
		fx_sha256: string;
	},
	outDir: string,
): CliRecord {
	const per = Object.fromEntries(
		APPS.map((app) => [
			app,
			collectApp(raw, app, plan, join(outDir, app), forbid),
		]),
	) as Record<App, AppFacts>;
	const commands = merge(per, (f) => f.commands);
	const fixtures = merge(per, (f) => f.fixtures);
	const launches = merge(per, (f) => f.launches);
	const homeFiles = {
		release: per.release.home,
		candidate: per.candidate.home,
	};
	const partial: CliRecord = {
		kind: "guest-cli",
		id: meta.id,
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/98-guest-cli.ts --run",
		plan_sha256: planSha256(plan.spec),
		app_order: plan.order,
		fixtures_archive_sha256: meta.fx_sha256,
		apps: {
			release: {
				dmg_sha256: pins.release.dmg_sha256,
				version: pins.release.version,
				executable_sha256: raw.release.get("executable_sha256") ?? "",
			},
			candidate: {
				archive_sha256: built.record.archive_sha256,
				codesign: raw.candidate.get("codesign") ?? "",
				commit: built.record.candidate?.commit ?? "",
				executable_sha256: raw.candidate.get("executable_sha256") ?? "",
				gatekeeper: raw.candidate.get("gatekeeper") ?? "",
				manifest_sha256: built.record.candidate?.manifest_sha256 ?? "",
				quarantine: Number(raw.candidate.get("app_quarantine")),
				signature: raw.candidate.get("signature") ?? "",
				tar_sha256: built.record.candidate?.tar_sha256 ?? "",
			},
		},
		boot: meta.boot,
		cleanup: meta.cleanup,
		host_before: meta.host_before,
		idle_wait_seconds: meta.waited,
		steps: meta.steps.map((s) =>
			s.name.startsWith("sv-state-") ||
			s.name.startsWith("cli-commands-") ||
			s.name.startsWith("cli-config-")
				? { ...s, markers: { marker: s.markers.marker ?? "" } }
				: s,
		),
		commands,
		fixtures,
		launches,
		home_files: homeFiles,
		differences: [],
	};
	partial.differences = differencesOf(partial, (subject, field, app) => {
		const path = rawPathOf(subject, field, app);
		return path
			? cleanLines(readFileSync(join(outDir, app, path)), raw.names, forbid)
			: null;
	});
	return partial;
}

/** The collected file that holds a difference's raw text, or null when the field is not a text. */
function rawPathOf(subject: string, field: string, app: App): string | null {
	const stream = field === "stdout" ? "out" : field === "stderr" ? "err" : null;
	if (!stream) return null;
	const [kind, id, action] = subject.split(":");
	if (kind === "command") return `cmd/${id}.${stream}`;
	if (kind === "fixture" && (action === "validate" || action === "show"))
		return `cfg/${action}-${id}.${stream}`;
	void app;
	return null;
}

/** The run `--smoke`, `--reverse` and `--compat` choose, its record path (null for the smoke run) and its plan. */
export function runChoice(argv: string[]): {
	name: string;
	path: string | null;
	plan: Plan;
} {
	const smoke = argv.includes("--smoke");
	const reverse = argv.includes("--reverse");
	const compat = argv.includes("--compat");
	if (reverse && compat)
		throw new Error("--compat runs the release first; drop --reverse");
	const order: App[] = reverse ? ["candidate", "release"] : [...APPS];
	if (compat)
		return {
			name: smoke ? "cli-smoke" : "cli-compat",
			path: smoke ? null : CLI_COMPAT,
			plan: { order, spec: COMPAT_PLAN, ...COMPAT_PLAN },
		};
	if (smoke)
		return {
			name: "cli-smoke",
			path: null,
			plan: {
				order,
				spec: PARITY_PLAN,
				commands: COMMANDS.filter(
					(c) => c.id === "app-version" || c.id === "cli-version",
				),
				fixtures: CONFIG_FIXTURES.filter((f) => f.id === "valid"),
				launches: ["valid"],
			},
		};
	return {
		name: reverse ? "cli-reverse" : "cli-parity",
		path: reverse ? CLI_REVERSE : CLI_RECORD,
		plan: { order, spec: PARITY_PLAN, ...PARITY_PLAN },
	};
}

function runCli(forbid: string[]): void {
	const { name, path, plan } = runChoice(process.argv);
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(name);
	const work = checkWorkDir(argValue("--work"));
	const scratch = join(work, name);
	mkdirSync(scratch, { recursive: true });
	const tar = argValue("--tar");
	if (!tar) throw new Error("--run needs --tar <candidate tar>");
	const built = builtFromTar(REPO_ROOT, tar, join(scratch, "built"));
	const pins = pinsOfBuild(
		readPins(REPO_ROOT),
		built.record.candidate?.tar_sha256,
	);
	const cli = checkoutCli();
	const fx = fixtureArchive(scratch, plan.spec);
	const params = parseParams(
		(flag) =>
			({ "--run-id": name, "--fixture": "fresh", "--sessions": "off" })[flag],
		[],
	);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		name,
		(s) =>
			guestPart(
				{ target, clone, params, work: scratch, steps: s },
				built,
				cli,
				pins,
				plan,
				fx,
			),
	);
	const outDir = join(scratch, "unpacked");
	mkdirSync(outDir, { recursive: true });
	const unpack = spawnSync("/usr/bin/tar", ["-xzf", result.tgz, "-C", outDir]);
	if (unpack.status !== 0) throw new Error("the collection did not unpack");
	const record = buildRecord(
		result,
		built,
		pins,
		plan,
		forbid,
		{
			id: name,
			boot,
			cleanup: after,
			host_before: hostBefore,
			steps,
			waited,
			fx_sha256: sha256(fx),
		},
		join(outDir, "out"),
	);
	const text = canonicalJson(record);
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, result.names.user, result.names.host].filter(Boolean),
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	if (path === null) writeFileSync(join(scratch, "cli-smoke.json"), text);
	else writeChecked(path, text);
	console.log(
		`RAN|guest-cli|run=${name} commands=${plan.commands.length} fixtures=${plan.fixtures.length} launches=${plan.launches.length} differences=${record.differences.length} deleted=${after.deleted}`,
	);
}

/** What the check prints for the tree under `root`, and its exit status: any finding fails it. */
export function checkReport(
	root: string,
	forbid: string[],
	causes: Cause[] = CLI_CAUSES,
): { status: number; errors: string[]; receipt: string } {
	const { findings, records, rows, statics } = checkFindings(
		root,
		forbid,
		causes,
	);
	const held = Object.values(records).filter((r) => r !== null);
	const total = (pick: (r: CliRecord) => object | undefined) =>
		held.reduce((n, r) => n + Object.keys(pick(r) ?? {}).length, 0);
	const counts = `records=${held.length} commands=${total((r) => r.commands)} fixtures=${total((r) => r.fixtures)} launches=${total((r) => r.launches)} differences=${total((r) => r.differences)} files=${statics.length} rows=${rows.split("\n").filter(Boolean).length}`;
	if (findings.length > 0)
		return {
			status: 1,
			errors: findings.map((f) => `FAIL ${f}`),
			receipt: `FAIL|guest-cli|${counts} findings=${findings.length}`,
		};
	return {
		status: 0,
		errors: [],
		receipt: `RAN|guest-cli|${counts} stale=0 findings=0`,
	};
}

function writeFixtures(): void {
	for (const f of fixtureFolderFiles())
		writeChecked(join(FIXTURE_FOLDER, f.path), f.text);
	console.log(`RAN|guest-cli-fixtures|files=${fixtureFolderFiles().length}`);
}

function check(forbid: string[], write: boolean): void {
	if (write) {
		const records = readCliRecords(REPO_ROOT);
		for (const [path, record] of Object.entries(records))
			if (record) writeChecked(path, canonicalJson(withCauses(record)));
		writeChecked(
			CLI_ROWS,
			cliRows(readCliRecords(REPO_ROOT), staticTable(REPO_ROOT)),
		);
		const [rowsPath, rowsText] = compatRowWrite(REPO_ROOT);
		writeChecked(rowsPath, rowsText);
	}
	const report = checkReport(REPO_ROOT, forbid);
	for (const line of report.errors) console.error(line);
	if (report.status !== 0) {
		console.error(report.receipt);
		process.exit(report.status);
	}
	console.log(report.receipt);
}

function main(): void {
	const forbid = forbidFromArgs();
	if (process.argv.includes("--run")) {
		if (forbid.length === 0)
			throw new Error(
				"--run needs --forbid <guest-host user>,<guest-host name>",
			);
		runCli(forbid);
		return;
	}
	if (process.argv.includes("--fixtures")) {
		writeFixtures();
		return;
	}
	check(forbid, !process.argv.includes("--check"));
}

if (import.meta.main) main();
