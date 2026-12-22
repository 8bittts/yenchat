// Compare the text that YEN draws with the text that Ghostty at the engine pin
// draws, cell by cell (`_docs/16-rebuild.md` → Text against stock Ghostty).
//
// Both apps get one config, one place on one display and one page of text
// (`lib/render-compare.ts`), and print it with no shell. The run captures each
// window by its number once two captures in a row are equal. The reference
// runs again as a check that nothing but the app changes a picture, and in two
// controls, another font size and no ligatures, which must differ.
//
// It needs the screen for about a minute, with the Mac unlocked and hands off:
// each of the 5 launches opens one window in front. macOS must allow the
// terminal that runs it to record the screen. It sends no key, no mouse event
// and no Apple event, and ends only the processes it recorded.
//
// Usage: bun scripts/rebuild/129-render-compare.ts --app <YENVerify.app>
//          --reference <Ghostty.app> --work <scratch dir>
//        bun scripts/rebuild/129-render-compare.ts --judge <scratch dir>
// Writes a PNG for each launch and render.json into the work folder. Prints a
// line for each section and RAN|render-compare|result=<equal|different>.
// Exits 1 on a difference, on a control that shows none and on a missing capture.

import { spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { writeRuntimeConfig } from "./83-app-runtime";
import { unregisterUnder } from "./lib/app-registration";
import { exportDomainState, restoreVerifyDomain } from "./lib/capture-safety";
import { argValue, checkWorkDir, mustRun, REPO_ROOT, run } from "./lib/host";
import {
	failureExitCode,
	pause,
	throwIfInterrupted,
	uninterrupted,
	waitFor,
	watchSignals,
} from "./lib/interrupt";
import { isolatedOpenEnv, SHARED_MAC_ENV } from "./lib/isolated-launch";
import {
	COLUMNS,
	type Comparison,
	comparePages,
	type Picture,
	pageBytes,
	ROWS,
	readPng,
} from "./lib/render-compare";
import { recordTarget } from "./lib/run-guard-target";

const IDENTIFIERS = {
	candidate: "com.yenchat.yenverify",
	reference: "com.yenchat.renderref",
};
type Kind = keyof typeof IDENTIFIERS;

/** Config that must change the reference's own picture, or the comparison proves nothing. */
export const CONTROLS = [
	{ name: "font size", lines: ["font-size = 16"] },
	{ name: "ligatures off", lines: ["font-feature = -calt"] },
];

const LAUNCHES: { name: string; kind: Kind; lines: string[] }[] = [
	{ name: "reference", kind: "reference", lines: [] },
	{ name: "candidate", kind: "candidate", lines: [] },
	{ name: "repeat", kind: "reference", lines: [] },
	...CONTROLS.map((control) => ({ ...control, kind: "reference" as const })),
];

/** Why this app may not be started: the operator's own YEN and Ghostty have other identifiers. */
export function refusedApp(kind: Kind, identifier: string): string {
	return identifier === IDENTIFIERS[kind]
		? ""
		: `the ${kind} has the identifier ${identifier}, not ${IDENTIFIERS[kind]}`;
}

/**
 * The config of a launch. The theme's lines stand in it, because the reference
 * has no theme of that name.
 */
export function launchConfig(
	theme: string,
	program: string,
	extra: string[],
): string {
	return [
		"# Synthetic config of the text comparison.",
		"window-save-state = never",
		"confirm-close-surface = false",
		"auto-update = off",
		"shell-integration = none",
		"background-opacity = 1",
		"font-size = 13",
		"window-position-x = 60",
		"window-position-y = 60",
		`window-width = ${COLUMNS + 6}`,
		`window-height = ${ROWS + 4}`,
		...theme.split("\n").filter((line) => /^[a-z-]+ = /.test(line)),
		`command = direct:${program}`,
		...extra,
		"",
	].join("\n");
}

/** What is wrong with the run: a page that differs, or a control that does not. */
export function verdict(
	results: Record<string, Comparison | undefined>,
): string[] {
	const problems: string[] = [];
	for (const name of ["repeat", "candidate"])
		problems.push(
			...(results[name]?.problems.map((p) => `${name}: ${p}`) ?? [
				`${name}: not captured`,
			]),
		);
	for (const { name } of CONTROLS) {
		const control = results[name];
		if (!control) problems.push(`${name}: not captured`);
		else if (control.problems.length === 0)
			problems.push(`${name}: the control shows no difference`);
	}
	return problems;
}

const pngPath = (work: string, name: string) =>
	join(work, `${name.replaceAll(" ", "-")}.png`);

function judge(work: string): number {
	const read = (name: string) => readPng(readFileSync(pngPath(work, name)));
	const reference = read("reference");
	const results: Record<string, Comparison> = {};
	for (const { name } of LAUNCHES)
		if (name !== "reference")
			results[name] = comparePages(reference, read(name));
	for (const [name, { cell, sections }] of Object.entries(results))
		for (const s of sections)
			console.log(
				`CELLS|${name}|${s.section}|cell=${cell} inked=${s.inked} different=${s.different} largest=${s.largest}`,
			);
	const problems = verdict(results);
	writeFileSync(
		join(work, "render.json"),
		`${JSON.stringify({ results, problems }, null, "\t")}\n`,
	);
	for (const problem of problems) console.log(`DIFFERENT|${problem}`);
	console.log(
		`RAN|render-compare|result=${problems.length === 0 ? "equal" : "different"} captures=${LAUNCHES.length}`,
	);
	return problems.length === 0 ? 0 : 1;
}

// ---------------------------------------------------------------- captures

/** Why the second picture is not yet the finished page, or an empty string. */
export function settled(before: Picture, now: Picture): string {
	try {
		return comparePages(before, now).problems.join("; ");
	} catch (error) {
		return (error as Error).message;
	}
}

/** Capture the window until two captures in a row show the same whole page. */
async function captureWindow(id: string, to: string): Promise<void> {
	let before: Picture | undefined;
	let reason = "";
	for (let tries = 0; tries < 20; tries++) {
		await pause(500);
		mustRun("/usr/sbin/screencapture", [
			"-x",
			"-o",
			"-t",
			"png",
			`-l${id}`,
			to,
		]);
		const now = readPng(readFileSync(to));
		reason = before ? settled(before, now) : "one capture";
		if (reason === "") return;
		before = now;
	}
	throw new Error(`window ${id} shows no finished page: ${reason}`);
}

interface Ctx {
	work: string;
	probe: string;
	theme: string;
	apps: Record<Kind, string>;
}

/** Open the app and return the number of its first window. */
async function windowOf(
	ctx: Ctx,
	app: string,
	open: () => void,
): Promise<string> {
	const probe = spawn(ctx.probe, ["window", app, "30000"], {
		env: { NODE_ENV: "production" },
	});
	let out = "";
	probe.stdout.on("data", (data: Buffer) => {
		out += data.toString();
	});
	if (!(await waitFor(() => out.includes("ready"), 5000)))
		throw new Error("the window probe did not start");
	open();
	await waitFor(() => probe.exitCode !== null, 35_000);
	const id = / id=(\d+)/.exec(out)?.[1];
	if (!id) throw new Error(`${app} opened no window in 30 s`);
	return id;
}

async function capture(
	ctx: Ctx,
	{ name, kind, lines }: (typeof LAUNCHES)[number],
): Promise<void> {
	const app = ctx.apps[kind];
	const home = mkdtempSync("/tmp/yp1-");
	const program = join(home, "show.sh");
	writeFileSync(join(home, "page"), pageBytes());
	writeFileSync(
		program,
		`#!/bin/sh\nstty -echo\n/bin/cat '${home}/page'\nexec /bin/sleep 120\n`,
	);
	chmodSync(program, 0o755);
	writeRuntimeConfig(
		SHARED_MAC_ENV,
		home,
		launchConfig(ctx.theme, program, lines),
	);
	mkdirSync(join(home, "zdot"), { recursive: true });
	const environment = isolatedOpenEnv(SHARED_MAC_ENV, home, {});
	try {
		const id = await windowOf(ctx, app, () =>
			mustRun("/usr/bin/env", [
				"-i",
				"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
				"LANG=en_US.UTF-8",
				"/usr/bin/open",
				"-n",
				"-a",
				app,
				...environment,
			]),
		);
		await captureWindow(id, pngPath(ctx.work, name));
	} finally {
		await uninterrupted(() => stopApp(app));
		rmSync(home, { recursive: true, force: true });
	}
	console.log(`CAPTURED|${name}`);
}

/** The processes that run this app's main executable. */
function processesOf(app: string): number[] {
	const executable = join(
		app,
		"Contents/MacOS",
		plist(app, "CFBundleExecutable"),
	);
	const found = run("/usr/bin/pgrep", ["-f", `^${executable}`]);
	if (found.status !== 0 && found.status !== 1)
		throw new Error(`pgrep could not look for ${app}`);
	return found.stdout.split("\n").filter(Boolean).map(Number);
}

/** End what this launch started: nothing ran this app when the run began. */
async function stopApp(app: string): Promise<void> {
	for (const pid of processesOf(app)) {
		recordTarget(pid, app, { sharedMac: true });
		process.kill(pid, "SIGTERM");
	}
	if (!(await waitFor(() => processesOf(app).length === 0, 10_000)))
		throw new Error(`${app} still runs: ${processesOf(app).join(", ")}`);
}

function plist(app: string, key: string): string {
	return mustRun("plutil", [
		"-extract",
		key,
		"raw",
		"-o",
		"-",
		join(app, "Contents/Info.plist"),
	]).trim();
}

function appArgument(kind: Kind, flag: string): string {
	const given = argValue(flag);
	if (!given || !existsSync(given))
		throw new Error(`${flag} names no app: ${given}`);
	const app = realpathSync(given);
	const refused = refusedApp(kind, plist(app, "CFBundleIdentifier"));
	if (refused) throw new Error(refused);
	const running = processesOf(app);
	if (running.length > 0)
		throw new Error(`${app} already runs: pid ${running.join(", ")}`);
	return app;
}

function requireUnlocked(): void {
	const root = mustRun("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"]);
	if (/CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(root))
		throw new Error("the screen is locked, so no window would draw");
}

async function main(): Promise<number> {
	const judged = argValue("--judge");
	if (judged) return judge(judged);
	watchSignals();
	const work = checkWorkDir(argValue("--work"));
	requireUnlocked();
	const apps = {
		candidate: appArgument("candidate", "--app"),
		reference: appArgument("reference", "--reference"),
	};
	const probe = join(work, "window-probe");
	mustRun("swiftc", [
		"-o",
		probe,
		join(REPO_ROOT, "scripts/rebuild/lib/runtime-probe.swift"),
	]);
	const theme = readFileSync(
		join(apps.candidate, "Contents/Resources/yen/themes/YEN"),
		"utf8",
	);
	const domains = Object.values(IDENTIFIERS).map((domain) => {
		const backup = join(work, `${domain}.plist`);
		const state = exportDomainState(backup, domain);
		if (state === "failed")
			throw new Error(`the preferences of ${domain} could not be saved`);
		return { domain, backup, state };
	});
	try {
		for (const { domain } of domains) run("defaults", ["delete", domain]);
		for (const launch of LAUNCHES) {
			throwIfInterrupted();
			await capture({ work, probe, theme, apps }, launch);
		}
	} finally {
		for (const { domain, backup, state } of domains)
			if (!restoreVerifyDomain(backup, state, domain))
				console.error(`FAIL: the preferences of ${domain} did not come back`);
		// `open` registered the reference, and no document may ever open in it.
		unregisterUnder(dirname(apps.reference));
	}
	return judge(work);
}

if (import.meta.main)
	main().then(
		(code) => process.exit(code),
		(error) => {
			console.error(`FAIL: ${(error as Error).message}`);
			process.exit(failureExitCode());
		},
	);
