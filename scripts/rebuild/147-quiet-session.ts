// Every timing that needs a quiet Mac, in one session: the windows of three
// panes first (`83-app-runtime.ts`, then `146-key-screen.ts`), then the work
// without a window (`142-pane-compare.ts` and the allocator's comparison).
// `_docs/16-rebuild.md` → Quiet session has the page for the operator.
//
// It checks the Mac before and after each part and stops with the reason when
// something is in the way. It also stops at once when the screen locks, the Mac
// sleeps, or somebody uses the Mac after they were told that they can leave. It closes no app, changes no setting, empties no
// cache and never changes the refresh rate; it names the rate it finds. macOS
// may ask the person once whether this terminal may control the measured apps.
// The same command goes on after a stop: a finished part is kept, an
// unfinished one starts anew.
//
// Usage: caffeinate -di bun scripts/rebuild/147-quiet-session.ts --work <folder>
//   --app <YEN.app> --reference <Ghostty.app> --release <libghostty-vt release>
//   --allocator <folder of run.sh> (--may-sign | --reuse-verify) [--verify-dir <folder>]
//   [--old-engine <folder of libyen-internal.a>]
// --reuse-verify needs the existing --verify-dir and never signs a copy.
// --old-engine adds a last part, the panes without a window against that engine;
// every other part uses the engine of this repository.
//        … --check --work <folder>    only says whether the Mac is ready
//        … --dry --work <folder>      every part with a stand-in; no app starts
// Writes <folder>/session.json, summary.txt and one folder for each part.
// Exit 0 = every part has its result; 1 = one is open; 130 and 143 = stopped.

import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import { requireSigningWord, sharedVerifyCopy } from "./83-app-runtime";
import { engineLibrary } from "./142-pane-compare";
import {
	argValue,
	argValues,
	checkWorkDir,
	freshDir,
	git,
	mustPlistValue,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import { failureExitCode, watchSignals } from "./lib/interrupt";
import { type Options, parseOptions } from "./lib/measure";
import {
	type QuietReading,
	quietProblems,
	rateLine,
	readFacts,
	requireQuiet,
} from "./lib/quiet-mac";
import { runSession, type SessionStep } from "./lib/quiet-session";
import { compileWatch, watchWith } from "./lib/quiet-watch";

const INPUTS = ["app", "reference", "release", "allocator"] as const;
/** The same verify copy serves both runners and every retry. */
type VerifyCopy = {
	verifyMode: "--may-sign" | "--reuse-verify";
	verifyDir: string;
};
type Inputs = Record<(typeof INPUTS)[number], string> &
	VerifyCopy & {
		oldEngine: string | undefined;
	};
const ENDED =
	"If you changed the display for this session and it is over, set the refresh rate back in System Settings > Displays.";

const script = (name: string) => join(REPO_ROOT, "scripts/rebuild", name);

export function steps(inputs: Inputs, runs: number): SessionStep[] {
	const { app, reference, release, allocator, oldEngine, verifyDir } = inputs;
	const shown = [
		"--app",
		app,
		"--app",
		reference,
		inputs.verifyMode,
		"--verify-dir",
		verifyDir,
	];
	const count = ["--runs", String(runs)];
	const tool = (name: string, args: string[]) => (dir: string) => [
		...[process.execPath, script(name), "--work", dir],
		...[...count, ...args],
	];
	const keep =
		/^(VALUE|VERDICT|CONTROL|LABEL|RAN\|(key-screen|app-runtime|pane-compare)\|)/;
	const pane = (args: string[]): Omit<SessionStep, "name" | "title"> => ({
		minutes: 60,
		command: tool("142-pane-compare.ts", ["--release", release, ...args]),
		receipt: /^RAN\|pane-compare\|label=measured /m,
		measurement: { kind: "pane", runs, subjects: 2 },
		files: ["pane.json"],
		keep,
	});
	return [
		{
			name: "runtime",
			title: "start, scrolling, memory and idle work of the three panes",
			minutes: 40,
			ask: "If macOS asks whether this terminal may control YENVerify or Measured, click Allow.",
			command: tool("83-app-runtime.ts", [
				...shown,
				"--engine-panes",
				"--allow",
			]),
			receipt: /^RAN\|app-runtime\|label=measured /m,
			measurement: { kind: "runtime", runs, subjects: 3 },
			files: ["runtime.json"],
			keep,
			// The first round of each side has started every kind of window once.
			leave: { line: /^RAN\|runtime-round\|/, count: 3 },
		},
		{
			name: "keys",
			title: "from a key to the screen in the three panes",
			minutes: 25,
			command: tool("146-key-screen.ts", shown),
			receipt:
				/^CONTROL\|held\|one frame [^\n]*\n[\s\S]*?^RAN\|key-screen\|label=measured /m,
			measurement: { kind: "keys", runs, subjects: 4 },
			files: ["keys.json", "control.json"],
			keep,
			leave: { line: /^RAN\|key-screen-run\|/, count: 4 },
		},
		{
			name: "pane",
			title: "frames, pictures, a shader and output, with no window",
			...pane([]),
		},
		{
			name: "allocator",
			title: "the memory pages of pictures, with no window",
			minutes: 6,
			command: () => [
				"/bin/bash",
				join(allocator, "run.sh"),
				REPO_ROOT,
				String(runs),
			],
			receipt: /^png-592x592-replace .*\n(?:.*\n)*exit=0$/m,
			files: [],
			keep: /^(load |raw-|png-|shm-)/,
		},
		...(oldEngine
			? [
					{
						name: "old-engine",
						title: "the same against the older engine, with no window",
						...pane(["--engine", oldEngine]),
					},
				]
			: []),
	];
}

/** The same step with a program that starts nothing and says so. */
function standIn(step: SessionStep): SessionStep {
	const { measurement: _measurement, ...dry } = step;
	const text = `printf 'DRY|%s\\n' "$2"; shift 2; for name; do echo '{}' > "$name"; done; echo 'LABEL|not a measurement|a dry run'`;
	return {
		...dry,
		command: (dir) => [
			...["/bin/sh", "-c", text, "sh", dir, step.command(dir).join(" ")],
			...step.files.map((name) => join(dir, name)),
		],
		receipt: /^LABEL\|not a measurement\|a dry run$/m,
		keep: /^(DRY|LABEL)\|/,
	};
}

function readInputs(copy: VerifyCopy): Inputs {
	const given = INPUTS.map((name): [string, string] => {
		const path = argValue(`--${name}`);
		if (!path) throw new Error(`--${name} <path> is required`);
		return [name, resolve(path)];
	});
	const old = argValue("--old-engine");
	if (old && !existsSync(old))
		throw new Error(`--old-engine names nothing: ${old}`);
	for (const [name, path] of given)
		if (!existsSync(path)) throw new Error(`--${name} names nothing: ${path}`);
	return {
		...(Object.fromEntries(
			given.map(([name, path]) => [name, realpathSync(path)]),
		) as Record<(typeof INPUTS)[number], string>),
		oldEngine: old && realpathSync(old),
		...copy,
	};
}

/** What the numbers belong to. A change of any of it needs a new session. */
function identityOf(inputs: Inputs, runs: number): Record<string, string> {
	if (git(["status", "--porcelain"]) !== "")
		throw new Error("the checkout has changes; commit them first");
	const digest = (path: string) => sha256(readFileSync(path));
	const main = (app: string) =>
		digest(
			join(app, "Contents/MacOS", mustPlistValue(app, "CFBundleExecutable")),
		);
	const archives = [
		...new Bun.Glob("*.xcframework.zip").scanSync({ cwd: inputs.release }),
	];
	const [archive] = archives;
	if (!archive || archives.length > 1)
		throw new Error(`--release holds ${archives.length} library archives`);
	return {
		"the YEN app": main(inputs.app),
		"the stock Ghostty": main(inputs.reference),
		"the terminal library": digest(join(inputs.release, archive)),
		"the engine library": engineLibrary().digest,
		"the older engine": inputs.oldEngine
			? engineLibrary(inputs.oldEngine).digest
			: "none",
		"the signed copy folder": inputs.verifyDir,
		"the copy mode": inputs.verifyMode,
		"the allocator's program": digest(join(inputs.allocator, "main.swift")),
		"the commit": git(["rev-parse", "HEAD"]),
		"the number of runs": String(runs),
		macOS: mustRun("/usr/bin/sw_vers", ["-buildVersion"]).trim(),
	};
}

/** The permissions of this terminal; a missing one must show while the person is here. */
function requireAccess(work: string): void {
	const asked = run(process.execPath, [
		...[script("146-key-screen.ts"), "--access", "--work"],
		freshDir(work, "access"),
	]);
	if (!asked.stdout.includes("RAN|key-screen-access|"))
		throw new Error(asked.stderr.trim().split("|").at(-1) || "no key tool");
}

async function dryRun(
	work: string,
	runs: number,
	copy: VerifyCopy,
): Promise<string[]> {
	process.on("exit", () => console.log(ENDED));
	console.log("Dry run: no app starts and no number is a measurement.");
	const problems = quietProblems(readFacts());
	for (const problem of problems) console.log(`In the way now: ${problem}`);
	const inputs: Inputs = {
		...(Object.fromEntries(INPUTS.map((name) => [name, `<${name}>`])) as Record<
			(typeof INPUTS)[number],
			string
		>),
		oldEngine: argValue("--old-engine"),
		...copy,
	};
	const reading: QuietReading = {
		at: new Date().toISOString(),
		busy_cores: 0,
		cores: 0,
		display: "dry run",
		hz: 0,
		load: [],
	};
	return runSession({
		work,
		steps: steps(inputs, runs).map(standIn),
		identity: { "the dry run": "yes", ...copy },
		check: async () => reading,
		watch: () => () => undefined,
		say: console.log,
	});
}

async function measure(opts: Options, copy: VerifyCopy): Promise<string[]> {
	const inputs = readInputs(copy);
	if (copy.verifyMode === "--reuse-verify")
		sharedVerifyCopy(copy.verifyDir, inputs.app, undefined);
	const identity = identityOf(inputs, opts.runs);
	requireAccess(opts.work);
	const [own] = readFacts().displays;
	if (own) console.log(rateLine(own));
	process.on("exit", () => console.log(ENDED));
	return runSession({
		work: opts.work,
		steps: steps(inputs, opts.runs),
		identity,
		check: (display) => requireQuiet(opts, display),
		watch: watchWith([compileWatch(opts.work)]),
		say: console.log,
	});
}

async function main(): Promise<number> {
	if (process.argv.includes("--smoke"))
		throw new Error(
			"This session has no --smoke mode. Use --dry to preview the commands.",
		);
	const dry = process.argv.includes("--dry");
	const check = process.argv.includes("--check");
	const reuse = process.argv.includes("--reuse-verify");
	if (reuse || !(dry || check))
		requireSigningWord([{ copy: "verify" }], process.argv);
	const work = argValue("--work");
	if (work) mkdirSync(work, { recursive: true });
	const opts = parseOptions(process.argv, checkWorkDir(work));
	watchSignals();
	if (check) {
		const reading = await requireQuiet(opts);
		requireAccess(opts.work);
		console.log(
			`The Mac is ready: ${reading.busy_cores.toFixed(1)} cores busy, display ${reading.display}.`,
		);
		console.log(rateLine(reading));
		return 0;
	}
	const copy: VerifyCopy = {
		verifyMode: reuse ? "--reuse-verify" : "--may-sign",
		verifyDir: resolve(
			argValues("--verify-dir")[0] ?? join(opts.work, "signed"),
		),
	};
	const open = dry
		? await dryRun(opts.work, opts.runs, copy)
		: await measure(opts, copy);
	return open.length === 0 ? 0 : 1;
}

if (import.meta.main) {
	try {
		process.exit(await main());
	} catch (error) {
		console.error(
			`Stopped: ${(error as Error).message}. Then paste the same command again; it keeps what is done.`,
		);
		process.exit(failureExitCode());
	}
}
