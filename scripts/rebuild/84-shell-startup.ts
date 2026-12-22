// What an app's bundled shell scripts add to the start of a shell: the time
// from the start of zsh or bash to its first prompt with the app's integration
// and without it. It opens no window and starts no app: each shell runs in a
// pty of this process, as the engine starts it, with a home folder of the run.
//
// The engine adds its integration to every zsh, but not to macOS's bash, where
// a user's .bashrc sources the app's script; the bash here does the same.
// `83-app-runtime.ts` times the same prompt in a pane of the running app.
//
// Usage: bun scripts/rebuild/84-shell-startup.ts --app <app> [--app <app>]... --work <scratch>
//   [--runs 5] [--smoke] [--max-busy 2]
// Writes <scratch>/shell.json. Prints a VALUE line per number, a VERDICT line
// per comparison and RAN|shell-startup|label=<measured|not a measurement>
// apps=<n> runs=<n> shells=<n>, or FAIL and exit 1.

import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { argValue, checkWorkDir, freshDir } from "./lib/host";
import {
	failureExitCode,
	throwIfInterrupted,
	watchSignals,
} from "./lib/interrupt";
import {
	argValues,
	cpuLimiters,
	finishRun,
	type MeasuredRun,
	type Measurement,
	median,
	newRun,
	parseOptions,
	reportLines,
	rotation,
	startBusyReading,
	subjectNames,
	waitForQuiet,
	writeRunFile,
} from "./lib/measure";
import { stampMs } from "./lib/runtime-workload";

const SCRIPT = "scripts/rebuild/84-shell-startup.ts";
const SHELLS_PER_RUN = 15;

// Each shell stamps its first prompt, says after it whether the integration's
// functions are there, and ends.
const ZSHRC = `HISTFILE=
_bud_prompt() {
  : > "$BUD_OUT/prompt"
  local -a found=(\${(M)\${(k)functions}:#_(yen|ghostty)_*})
  print -r -- "$#found" > "$BUD_OUT/integration"
  BUFFER=' exit'
  zle accept-line
}
zle -N zle-line-init _bud_prompt
`;
const BASHRC = `unset HISTFILE
_bud_prompt() {
  : > "$BUD_OUT/prompt"
  compgen -A function | /usr/bin/grep -cE '^__?(yen|ghostty)_' > "$BUD_OUT/integration"
  exit
}
if [[ -n $BUD_INTEGRATION ]]; then source "$BUD_INTEGRATION"; fi
PROMPT_COMMAND="\${PROMPT_COMMAND:+$PROMPT_COMMAND; }_bud_prompt"
`;

/** Where an app keeps its shell scripts, and the prefix of the variables they read. */
interface Integration {
	resources: string;
	prefix: "YEN" | "GHOSTTY";
}

export function integrationOf(app: string): Integration {
	const root = join(realpathSync(app), "Contents/Resources");
	for (const prefix of ["YEN", "GHOSTTY"] as const) {
		const resources = join(root, prefix.toLowerCase());
		if (existsSync(join(resources, "shell-integration/zsh/.zshenv")))
			return { resources, prefix };
	}
	throw new Error(`${app} bundles no shell integration`);
}

type Shell = "zsh" | "bash";

/** The command and variables of a new shell; null adds no integration. */
export function shellStart(
	shell: Shell,
	home: string,
	integration: Integration | null,
): { command: string[]; env: Record<string, string> } {
	const command =
		shell === "zsh"
			? ["/bin/zsh", "-l"]
			: ["/bin/bash", "--rcfile", join(home, "bashrc")];
	const env: Record<string, string> = {
		HOME: home,
		LANG: "en_US.UTF-8",
		PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
		TERM: "xterm-256color",
		TMPDIR: home,
		ZDOTDIR: home,
	};
	if (!integration) return { command, env };
	const { prefix, resources } = integration;
	const scripts = join(resources, "shell-integration");
	const name = prefix.toLowerCase();
	Object.assign(env, {
		[`${prefix}_RESOURCES_DIR`]: resources,
		[`${prefix}_BIN_DIR`]: join(resources, "../bin"),
		[`${prefix}_SHELL_FEATURES`]: "cursor:blink,path,title",
		TERM_PROGRAM: name,
		...(shell === "zsh"
			? { ZDOTDIR: join(scripts, "zsh"), [`${prefix}_ZSH_ZDOTDIR`]: home }
			: { BUD_INTEGRATION: join(scripts, `bash/${name}.bash`) }),
	});
	return { command, env };
}

/** One shell from its start to its first prompt: milliseconds, and its CPU share. */
export async function timeShell(
	work: string,
	shell: Shell,
	integration: Integration | null,
): Promise<{ ms: number; cores: number }> {
	const home = freshDir(work, "shell");
	const out = join(home, "out");
	mkdirSync(out);
	writeFileSync(join(home, ".zshrc"), ZSHRC);
	writeFileSync(join(home, "bashrc"), BASHRC);
	const { command, env } = shellStart(shell, home, integration);
	const startMs = performance.timeOrigin + performance.now();
	const proc = Bun.spawn(command, {
		cwd: home,
		env: { ...env, BUD_OUT: out },
		terminal: { cols: 120, rows: 36 },
		timeout: 10_000,
		killSignal: "SIGKILL",
	});
	const status = await proc.exited;
	const wall = performance.timeOrigin + performance.now() - startMs;
	const seen = join(out, "integration");
	if (!existsSync(seen))
		throw new Error(`${shell} reached no prompt (exit ${status})`);
	const found = Number(readFileSync(seen, "utf8")) > 0;
	if (found !== (integration !== null))
		throw new Error(
			`${shell} ran ${found ? "with" : "without"} an integration, not as asked`,
		);
	const ms = stampMs(join(out, "prompt")) - startMs;
	if (!(ms > 0)) throw new Error(`${shell}'s first prompt has no valid time`);
	const cpuMs = Number(proc.resourceUsage()?.cpuTime.total ?? 0) / 1000;
	rmSync(home, { recursive: true, force: true });
	return { ms, cores: cpuMs / wall };
}

interface Condition {
	metric: string;
	shell: Shell;
	integration: Integration | null;
}

function conditions(app: string): Condition[] {
	const integration = integrationOf(app);
	return (["zsh", "bash"] as const).flatMap((shell) => [
		{ metric: `shell-first-prompt-${shell}`, shell, integration },
		{ metric: `shell-first-prompt-${shell}-plain`, shell, integration: null },
	]);
}

async function measureApp(
	work: string,
	list: Condition[],
	r: MeasuredRun,
): Promise<void> {
	const seen = new Map(
		list.map((c) => [c.metric, [] as { ms: number; cores: number }[]]),
	);
	for (let i = 0; i < SHELLS_PER_RUN; i++)
		for (const at of rotation(list.length, i)) {
			const { metric, shell, integration } = list[at] as Condition;
			seen.get(metric)?.push(await timeShell(work, shell, integration));
			throwIfInterrupted();
		}
	for (const { metric, shell } of list) {
		const samples = seen.get(metric) ?? [];
		r.values[metric] = median(samples.map((s) => s.ms));
		r.cores[metric] = { [shell]: median(samples.map((s) => s.cores)) };
	}
}

async function main(): Promise<void> {
	const opts = parseOptions(process.argv, checkWorkDir(argValue("--work")));
	const apps = argValues(process.argv, "--app");
	if (apps.length === 0) throw new Error("--app <app bundle> is required");
	watchSignals();
	const names = subjectNames(apps);
	const lists = apps.map((app) => conditions(app));
	const runs: MeasuredRun[][] = apps.map(() => []);
	// The first round is not reported: it warms the file cache.
	for (let i = 0; i <= opts.runs; i++)
		for (const at of rotation(apps.length, i)) {
			const r = newRun(i, i > 0);
			r.busy_cores.push(await waitForQuiet(opts));
			const mac = startBusyReading();
			await measureApp(opts.work, lists[at] as Condition[], r);
			// The shells run one at a time, so they keep at most one core busy.
			r.busy_cores.push(Math.max(0, mac() - 1));
			runs[at]?.push(finishRun(r, `shells=${SHELLS_PER_RUN} a metric`));
		}
	const measurement: Measurement = {
		kind: "shell",
		script: SCRIPT,
		smoke: opts.smoke,
		maxBusy: opts.maxBusy,
		subjects: apps.map((app, i) => ({
			name: names[i] as string,
			app,
			runs: runs[i] ?? [],
			limiters: cpuLimiters(runs[i] ?? []),
		})),
		within: [
			["shell-first-prompt-zsh", "shell-first-prompt-zsh-plain"],
			["shell-first-prompt-bash", "shell-first-prompt-bash-plain"],
		],
		notes: [
			`A value is the median of ${SHELLS_PER_RUN} shells, which take turns.`,
			"The startup files are the run's own, so the time leaves out the user's.",
		],
	};
	writeRunFile(opts.work, measurement);
	const lines = reportLines(measurement);
	for (const line of lines) console.log(line);
	const shells =
		(opts.runs + 1) * SHELLS_PER_RUN * lists.reduce((n, l) => n + l.length, 0);
	console.log(
		`RAN|shell-startup|label=${lines.at(-1)?.split("|")[1]} apps=${apps.length} runs=${opts.runs} shells=${shells} out=<work>/shell.json`,
	);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|shell-startup|${(error as Error).message}`);
		process.exit(failureExitCode());
	}
}
