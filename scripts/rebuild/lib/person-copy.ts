// The verify copy on this Mac's screen, as the groups of person checks drive it
// (`_docs/16-rebuild.md` → Person checks). Every read and act goes through
// `person-ax.swift`, which checks the pid, the idle clock and the prompts
// itself, or through one linted AppleScript line to the copy's own path after
// the target guard. A launch carries the shared-Mac isolation list, and nothing
// here writes to the operator's home but the copy's own preference domain.

import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { unregisterUnder } from "./app-registration";
import {
	exportDomainState,
	onlyCopyRefusal,
	restoreVerifyDomain,
	VERIFY_DOMAIN,
} from "./capture-safety";
import { mustRun, plistValue, run } from "./host";
import { stampFile, type WorkStamp } from "./host-inputs";
import { pause, throwIfInterrupted, waitFor } from "./interrupt";
import {
	fixtureEnvironment,
	isolatedOpenEnv,
	SHARED_MAC_ENV,
} from "./isolated-launch";
import { diffSnapshots, snapshotOperatorState } from "./operator-state";
import { IDLE_SECONDS, QUIT } from "./person-checks";
import { type Here, type Host, Stop, stillIdle } from "./person-run";
import {
	afterRun,
	beforeRun,
	type GuardSession,
	recordStarted,
	singleBackendPlan,
} from "./run-guard";
import { pidsWithToken, TOKEN_VARIABLE } from "./run-guard-leftover";
import { configValues, configWithRequiredKeys } from "./run-guard-plan";
import {
	type ProcInfo,
	pidPath,
	procInfo,
	userProcesses,
} from "./run-guard-proc";
import { jxaQuitScript, lintScript } from "./run-guard-script";
import {
	guardTarget,
	recordTarget,
	type TargetIdentity,
} from "./run-guard-target";
import { automationRefusal, sweepWait } from "./runtime-workload";
import { unsignedDigests } from "./signed-candidate-run";
import { copyMachos, type WindowFacts } from "./window-checks";

const HELPER = "scripts/rebuild/lib/person-ax.swift";
const TARGET = { sharedMac: true };
const SCRIPT_SECONDS = 15;
const SSH_FILES = [".ssh/config", ".ssh/known_hosts"];
const PREF = "com.yenchat.yen.";
/** macOS titles this menu with the name of the app: YEN, YENVerify, or the Debug build's own. */
export const APP_MENU = "YEN*";

/** The app that a group runs, always as a copy in the work folder. */
export interface Build {
	path: string;
	domain: string;
	process: string;
	/** Whether macOS lets this script send it Apple events; it never asks for the Debug build. */
	events: boolean;
	identify(work: string): { commit: string; code: string };
}

/** The verify copy, which must be 2.000 with the candidate's code. */
export function verifyBuild(path: string, facts: WindowFacts): Build {
	return {
		path,
		domain: VERIFY_DOMAIN,
		process: "yenverify",
		events: true,
		identify(work) {
			const plist = (key: string) => plistValue(path, key) ?? "";
			const commit = plist("YENCommit");
			const want = copyMachos(facts.unsigned);
			const code = unsignedDigests(path, Object.keys(want), work);
			const checks: [boolean, string][] = [
				[plist("CFBundleIdentifier") === VERIFY_DOMAIN, "is no verify copy"],
				[plist("CFBundleShortVersionString") === "2.000", "is not 2.000"],
				[
					commit.length >= 7 && facts.commit.startsWith(commit),
					`was built from ${commit || "no commit"}`,
				],
				[
					canonicalJson(code) === canonicalJson(want),
					"holds other code than the candidate",
				],
			];
			refuse(checks);
			return { commit, code: sha256(canonicalJson(code)) };
		},
	};
}

/** The Debug build of the candidate's sources, by the stamp of its work folder. */
export function debugBuild(work: string, facts: WindowFacts): Build {
	const path = join(work, "dd/Build/Products/Debug/YEN.app");
	return {
		path,
		domain: "com.yenchat.yen.debug",
		process: "yen",
		events: false,
		identify() {
			const stamp = JSON.parse(
				readFileSync(join(work, stampFile("Debug")), "utf8"),
			) as WorkStamp;
			refuse([
				[!stamp.scratch, "is a scratch build"],
				[stamp.sha256 === facts.host_inputs, "has other sources"],
				[
					plistValue(path, "CFBundleIdentifier") === this.domain,
					"is no Debug build",
				],
			]);
			return {
				commit: plistValue(path, "YENCommit") ?? "",
				code: stamp.sha256,
			};
		},
	};
}

function refuse(checks: [boolean, string][]): void {
	const wrong = checks.filter(([ok]) => !ok).map(([, why]) => why);
	if (wrong.length > 0) throw new Error(`the app ${wrong.join(" and ")}`);
}

export interface Element {
	role: string;
	title: string;
	label: string;
	value: string;
	holder: string;
	help: string;
	id: string;
	selected: string;
	enabled: boolean;
	frame: [number, number, number, number];
}
export interface AxWindow {
	title: string;
	subrole: string;
	frame: [number, number, number, number];
	minimized: boolean;
	main: boolean;
	full: boolean;
}
export interface Status {
	front: boolean;
	secure_input: boolean;
	idle: number;
	scale: number;
	visible: [number, number, number, number];
	/** The UUID of the main display. It names the operator's hardware, so no note may hold it. */
	display: string;
	desktop_level: number;
	windows: {
		id: number;
		layer: number;
		title: string;
		on: boolean;
		alpha: number;
		frame: [number, number, number, number];
	}[];
}

/** The palette's field, by the words it shows while it is empty. */
export const PALETTE_FIELD = "Execute a command…";

export interface LaunchOptions {
	/** Bring back the windows of the last quit; a launch forgets them otherwise. */
	restore?: boolean;
	env?: Record<string, string>;
	/** Start with no window to wait for. */
	windowless?: boolean;
	/** The pane that has the keyboard shows no prompt yet, as a remote one whose Mac is away. */
	noPrompt?: boolean;
	/** Leave out the fixture's cache folder; the copy then uses the one in the fixture's HOME, as a person's YEN does. */
	homeCache?: boolean;
}

type Box = [number, number, number, number];
const holds = ([x, y, w]: Box, [px, py, pw]: Box): boolean =>
	x <= px && y <= py && x + w >= px + pw - 2;

const quoted = (text: string): string =>
	`"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** The startup file of every shell in the copy: a fixed prompt, the scratch home and a mark when it is ready. */
export function zshrc(home: string): string {
	return `export HOME=${home}
unset HISTFILE
cd ${home}/work
PROMPT='ready> '
_pc_ready() { print -r -- "$$ $(tty) \${ZMX_SESSION:-none}" > ${home}/out/pane-$YEN_SURFACE_ID; }
precmd_functions+=(_pc_ready)
preexec() { print -r -- "$1" >> ${home}/out/ran; }
`;
}

/** What an exit code of the helper means to a group. */
export function helperFailure(status: number | null, text: string): Error {
	const why = text.trim() || `the helper exited ${status}`;
	return status === 1 || status === 2 ? new Error(why) : new Stop(why);
}

/** Whether the pid still runs this process, by the kernel: `ps` shows the name that a process gives itself, and sshd changes its own. */
export function stillRuns(process: ProcInfo): boolean {
	const now = procInfo(process.pid);
	return now?.start === process.start && now.executable === process.executable;
}

/** End processes of the test, each only while its pid still runs it; returns those that stay. */
export function endOwn(own: ProcInfo[], ms: number): ProcInfo[] {
	for (const entry of own.filter(stillRuns))
		try {
			process.kill(entry.pid, "SIGTERM");
		} catch {
			// It ended since the look.
		}
	const until = Date.now() + ms;
	while (own.some(stillRuns) && Date.now() < until) Bun.sleepSync(100);
	return own.filter(stillRuns);
}

export class Copy implements Host {
	home = "";
	pid = 0;
	/** When this run last posted a pointer or key event, in epoch seconds. */
	ownEvent = 0;
	/** Where this run's copy of the app is. */
	bundle = "";
	private readonly helper: string;
	private target: TargetIdentity | null = null;
	private guard: GuardSession | null = null;
	private readonly own: ProcInfo[] = [];
	private domain: "present" | "absent" | "failed" = "failed";
	private ssh = new Map<string, string>();
	/** The operator's home, whose ssh files a run compares. */
	private readonly user = homedir();
	private asked = 0;
	private readonly backup: string;
	/** The copy keeps its windows between launches here; the run puts back what it found. */
	private readonly savedState: string;

	constructor(
		private readonly build: Build,
		readonly work: string,
	) {
		this.helper = join(work, "person-ax");
		this.backup = join(work, `${build.domain}.plist`);
		this.savedState = join(
			homedir(),
			`Library/Saved Application State/${build.domain}.savedState`,
		);
		mustRun("/usr/bin/xcrun", ["swiftc", "-O", "-o", this.helper, HELPER]);
	}

	// The Mac before and after the group.

	here(): Here {
		return JSON.parse(mustRun(this.helper, ["here"])) as Here;
	}

	identify(): { commit: string; code: string } {
		return this.build.identify(this.work);
	}

	/** Any app of the same identity, wherever it runs from; the installed YEN has another. */
	running(): number[] {
		const { process: name, domain } = this.build;
		const tail = `/Contents/MacOS/${name}`;
		return userProcesses()
			.filter(
				(p) =>
					p.executable?.endsWith(tail) &&
					plistValue(
						p.executable.slice(0, -tail.length),
						"CFBundleIdentifier",
					) === domain,
			)
			.map((p) => p.pid);
	}

	savePrefs(seconds: number): void {
		const log = join(homedir(), ".local/state/yen/zmx/logs");
		const logs = existsSync(log)
			? readdirSync(log).filter((n) => n.endsWith(".log"))
			: [];
		const wait = sweepWait(
			logs.map((n) => readFileSync(join(log, n), "utf8")),
			Date.now() / 1000,
			seconds,
		);
		// The operator's own YEN writes to its session folder then.
		if (wait > 0) Bun.sleepSync(wait * 1000);
		this.domain = exportDomainState(this.backup, this.build.domain);
		if (this.domain === "failed")
			throw new Error(`the preferences ${this.build.domain} have no backup`);
		this.keepState(this.savedState, join(this.work, "state"));
		if (this.domain === "present")
			mustRun("/usr/bin/defaults", ["delete", this.build.domain]);
	}

	private keepState(from: string, to: string): void {
		rmSync(to, { recursive: true, force: true });
		if (existsSync(from)) mustRun("/usr/bin/ditto", [from, to]);
	}

	restorePrefs(): boolean {
		if (this.domain === "failed") return false;
		this.keepState(join(this.work, "state"), this.savedState);
		return restoreVerifyDomain(this.backup, this.domain, this.build.domain);
	}

	keys(): string[] {
		const path = join(this.work, "keys.plist");
		mustRun("/usr/bin/defaults", ["export", this.build.domain, path]);
		const xml = mustRun("/usr/bin/plutil", [
			"-convert",
			"xml1",
			"-o",
			"-",
			path,
		]);
		return [...xml.matchAll(/^\t<key>(.*)<\/key>$/gm)].map((m) => m[1] ?? "");
	}

	begin(): void {
		this.home = mkdtempSync("/tmp/yp1-");
		for (const dir of ["zdot", "out", "work"])
			mkdirSync(join(this.home, dir), { recursive: true });
		writeFileSync(join(this.home, "zdot/.zshrc"), zshrc(this.home));
		const copies = realpathSync(mkdtempSync(join(this.work, "copy-")));
		this.bundle = join(copies, basename(this.build.path));
		mustRun("/usr/bin/ditto", [this.build.path, this.bundle]);
		this.ssh = snapshotOperatorState(this.user, SSH_FILES);
		this.guard = beforeRun(
			singleBackendPlan("person", this.bundle, this.home, homedir()),
			{ harnessPid: process.pid, quietSeconds: 3 },
		);
	}

	end(): string[] {
		const problems: string[] = [];
		try {
			const token = this.guard?.token;
			const left = [
				...this.own,
				...(token ? pidsWithToken(token) : [])
					.map(procInfo)
					.filter((p) => p !== null),
			];
			const stay = endOwn(left, 10_000);
			if (stay.length > 0)
				problems.push(`still running: ${stay.map((p) => p.pid).join(", ")}`);
			// The Debug build's own preferences are one of the operator's files; restorePrefs compares them.
			const own = `operator root changed: $HOME/Library/Preferences/${this.build.domain}.plist`;
			if (this.guard)
				problems.push(
					...afterRun(this.guard).problems.filter((p) => p !== own),
				);
			const ssh = diffSnapshots(
				this.ssh,
				snapshotOperatorState(this.user, SSH_FILES),
			);
			if (ssh.length > 0) problems.push(`changed: ${ssh.join(", ")}`);
		} finally {
			if (this.home) rmSync(this.home, { recursive: true, force: true });
			if (this.bundle) {
				const copies = dirname(this.bundle);
				unregisterUnder(copies);
				rmSync(copies, { recursive: true, force: true });
			}
		}
		return problems;
	}

	// The copy's life.

	/** The mark in the environment of every process that this run started. */
	get token(): string {
		if (!this.guard) throw new Error("no fixture");
		return this.guard.token;
	}

	/** Every variable of the fixture, for a command of the test itself. */
	env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
		return {
			NODE_ENV: "production",
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			...fixtureEnvironment(SHARED_MAC_ENV, this.home),
			...extra,
		};
	}

	private checkIdle(): void {
		const here = this.here();
		if (here.locked) throw new Stop("the screen is locked");
		if (here.prompt) throw new Stop(`a prompt of ${here.prompt} shows`);
		if (!stillIdle(here, this.ownEvent, Date.now() / 1000))
			throw new Stop(`the operator is back: idle for ${here.idle} s`);
	}

	async launch(options: LaunchOptions = {}): Promise<void> {
		if (!this.guard) throw new Error("no fixture");
		if (this.pid) throw new Error("the copy already runs");
		this.checkIdle();
		const user = userInfo().username;
		const { XDG_CACHE_HOME, ...withoutCache } = SHARED_MAC_ENV;
		const template = options.homeCache ? withoutCache : SHARED_MAC_ENV;
		mustRun("/usr/bin/env", [
			"-i",
			`HOME=${homedir()}`,
			`USER=${user}`,
			`LOGNAME=${user}`,
			"SHELL=/bin/zsh",
			"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
			"LANG=en_US.UTF-8",
			`TMPDIR=${process.env.TMPDIR ?? "/tmp"}`,
			"/usr/bin/open",
			"-n",
			...(options.restore ? [] : ["-F"]),
			"-a",
			this.bundle,
			...isolatedOpenEnv(template, this.home, {
				[TOKEN_VARIABLE]: this.guard.token,
				// No launch reaches the real Tailscale; only a Hosts group names a stand-in.
				YEN_TAILSCALE_BIN: join(this.home, "no-tailscale"),
				...options.env,
			}),
			"--stdout",
			join(this.work, "app-stdout.log"),
			"--stderr",
			join(this.work, "app-stderr.log"),
		]);
		const main = join(this.bundle, "Contents/MacOS", this.build.process);
		const mine = () => userProcesses().find((p) => p.executable === main);
		await waitFor(() => mine() !== undefined, 15_000);
		this.pid = mine()?.pid ?? 0;
		if (!this.pid) throw new Error("the copy did not start");
		recordStarted(this.guard, this.pid);
		this.target = recordTarget(this.pid, this.bundle, TARGET);
		await waitFor(() => this.tries("windows"), 10_000, 200);
		if (this.build.events) {
			const refused = automationRefusal(this.helperText(["events"]));
			if (refused) throw new Stop(refused);
		}
		if (options.windowless) return;
		if (!(await waitFor(() => this.terminals().length > 0, 15_000, 200)))
			throw new Error("the copy opened no terminal window");
		if (this.build.events && !options.noPrompt) await this.ready();
	}

	/** Quit as a person's Command + Q would, by pid; a signal only when that fails. */
	async quit(): Promise<string> {
		const { pid, target } = this;
		if (!pid || !target) {
			const strays = this.running();
			return strays.length > 0 ? "still-running" : "quit by the test";
		}
		const gone = () => !this.running().includes(pid);
		if (gone()) {
			this.pid = 0;
			return "itself";
		}
		guardTarget(target, this.bundle, TARGET);
		const script = jxaQuitScript({ pid, bundle: target.bundle });
		let by = "apple-event-quit-by-pid";
		if (this.build.events)
			spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
				timeout: SCRIPT_SECONDS * 1000,
			});
		else {
			by = "quit by the test";
			// Refused while the operator is back; the signal below then ends it.
			run(this.helper, [...this.helperGuard(), "item", APP_MENU, "Quit YEN"]);
		}
		if (!(await waitFor(gone, 15_000))) {
			guardTarget(target, this.bundle, TARGET);
			process.kill(pid, "SIGTERM");
			by = (await waitFor(gone, 10_000)) ? "sigterm" : "still-running";
		}
		if (by !== "still-running") this.pid = 0;
		return by;
	}

	/** Ask the copy to quit and say what it asked, or that it asked nothing. */
	async quitAsks(): Promise<string> {
		if (!this.target) throw new Error("the copy does not run");
		guardTarget(this.target, this.bundle, TARGET);
		const { pid } = this;
		const script = jxaQuitScript({ pid, bundle: this.bundle });
		const child = spawn("/usr/bin/osascript", [
			"-l",
			"JavaScript",
			"-e",
			script,
		]);
		const gone = () => !this.running().includes(pid);
		let asked = "";
		const looks = () => {
			if (gone()) return true;
			try {
				asked = this.tree("AXButton", "=Cancel").length > 0 ? "a question" : "";
			} catch (error) {
				// The copy can end between the 2 looks.
				if (!gone()) throw error;
			}
			return asked !== "";
		};
		await waitFor(looks, 12_000, 200);
		if (asked) await this.press("AXButton", "=Cancel");
		child.kill();
		if (gone()) this.pid = 0;
		return asked || (gone() ? "no question" : "no quit");
	}

	/** Quit between 2 launches of a group. */
	async close(): Promise<void> {
		const by = await this.quit();
		if (!QUIT.includes(by)) throw new Error(`the copy ended by ${by}`);
	}

	/** A process of the test itself, ended with the group. */
	keep(pid: number): void {
		const entry = procInfo(pid);
		if (!entry) throw new Error(`pid ${pid} does not run`);
		this.own.push(entry);
	}

	// Reading and acting.

	private helperGuard(): string[] {
		return [
			String(this.pid),
			this.bundle,
			String(IDLE_SECONDS),
			String(this.ownEvent),
		];
	}

	private helperText(args: string[]): string {
		if (!this.pid) throw new Error("the copy does not run");
		const r = run(this.helper, [...this.helperGuard(), ...args]);
		if (r.status !== 0) throw helperFailure(r.status, r.stderr);
		return r.stdout;
	}

	/** One command of the helper; an event of its own moves the idle limit. */
	ax<T>(command: string, ...args: string[]): T {
		const text = this.helperText([command, ...args]);
		if (["key", "type", "click"].includes(command))
			this.ownEvent = Date.now() / 1000;
		return JSON.parse(text) as T;
	}

	/** Whether a command of the helper succeeds now; a stop still stops. */
	tries(command: string, ...args: string[]): boolean {
		try {
			this.ax(command, ...args);
			return true;
		} catch (error) {
			if (error instanceof Stop) throw error;
			return false;
		}
	}

	tree(role: string, text = ""): Element[] {
		return this.ax<Element[]>("tree", role, text);
	}

	/** Wait for an element and return it. */
	async find(role: string, text: string, ms = 5000): Promise<Element> {
		let found: Element | undefined;
		await waitFor(
			() => {
				found = this.tree(role, text)[0];
				return found !== undefined;
			},
			ms,
			150,
		);
		if (!found) throw new Error(`no ${role} "${text}" within ${ms / 1000} s`);
		return found;
	}

	async press(role: string, text: string): Promise<void> {
		await this.find(role, text);
		this.ax("press", role, text);
		await pause(300);
	}

	item(...path: string[]): void {
		this.ax("item", ...path);
	}

	status(): Status {
		return this.ax<Status>("status");
	}

	windows(): AxWindow[] {
		return this.ax<AxWindow[]>("windows");
	}

	/** The panes on screen, from left to right and top to bottom. */
	terminals(): Element[] {
		return this.tree("AXTextArea")
			.filter((e) => e.help === "Terminal content area" && e.frame[3] > 0)
			.sort((a, b) => a.frame[0] - b.frame[0] || a.frame[1] - b.frame[1]);
	}

	/** The index, for the helper, of a control: by its own name, or in the row that names it. */
	private control(role: string, name: string): number {
		const all = this.tree(role);
		const own = all.findIndex((e) =>
			[e.title, e.label].some((n) => n === name),
		);
		if (own >= 0) return own;
		const row = this.tree("AXStaticText", `=${name}`)[0];
		if (!row) throw new Error(`Settings shows no "${name}"`);
		const middle = row.frame[1] + row.frame[3] / 2;
		const far = (e: Element) =>
			Math.abs(e.frame[1] + e.frame[3] / 2 - middle) +
			(e.frame[0] < row.frame[0] ? 1000 : 0);
		const best = all.reduce(
			(at, e, i) => (far(e) < far(all[at] ?? e) ? i : at),
			0,
		);
		if (!all[best] || far(all[best]) > 20)
			throw new Error(`the row "${name}" holds no ${role}`);
		return best;
	}

	/** Choose an item of a pop-up in Settings. */
	async choose(name: string, item: string): Promise<void> {
		this.ax("choose", String(this.control("AXPopUpButton", name)), item);
		await pause(500);
	}

	switchState(name: string): string {
		const e = this.tree("AXCheckBox")[this.control("AXCheckBox", name)];
		return e?.value === "1" ? "on" : "off";
	}

	/** Press a switch in Settings until it reads as asked; returns what it reads. */
	async turn(name: string, to: "on" | "off"): Promise<string> {
		if (this.switchState(name) !== to) {
			this.ax(
				"press",
				"AXCheckBox",
				"",
				String(this.control("AXCheckBox", name)),
			);
			await waitFor(() => this.switchState(name) === to, 3000, 150);
		}
		return this.switchState(name);
	}

	/** Set a slider one step beside the value and step onto it, as a key press would. */
	async slide(name: string, below: number): Promise<void> {
		this.ax("set", "AXSlider", name, String(below));
		await pause(200);
		this.ax("inc", "AXSlider", name);
		await pause(400);
	}

	/** Bring the copy in front, which only a group that needs it does. */
	async front(): Promise<void> {
		this.checkIdle();
		if (this.status().front) return;
		this.ax("front");
		if (!(await waitFor(() => this.status().front, 4000, 150)))
			throw new Error("the copy did not come in front");
	}

	key(code: number, ...modifiers: string[]): void {
		this.ax("key", String(code), ...modifiers);
	}

	/** One line of AppleScript to the copy by its path. */
	tell(statement: string): string {
		if (!this.target) throw new Error("the copy does not run");
		this.status();
		// A command of the copy's own shell runs the same file and takes no Apple event.
		const file = join(this.bundle, "Contents/MacOS", this.build.process);
		const refused = onlyCopyRefusal(
			this.pid,
			this.running().filter((p) => p === this.pid || pidPath(p) !== file),
		);
		if (refused) throw new Stop(refused);
		guardTarget(this.target, this.bundle, TARGET);
		const target = { pid: this.pid, bundle: this.bundle };
		const text = `tell application "${this.bundle}" to if it is running then ${statement}`;
		const problems = lintScript(text, target);
		if (problems.length > 0)
			throw new Error(`refusing script: ${problems.join("; ")}`);
		const until = Date.now() + 40_000;
		for (;;) {
			const r = spawnSync("/usr/bin/osascript", ["-e", text], {
				encoding: "utf8",
				timeout: SCRIPT_SECONDS * 1000,
			});
			if (r.status === 0) return r.stdout.trim();
			// macOS did not send it: its permission service refuses for a moment when it has no file left to open.
			if (!r.stderr?.includes("(-1743)") || Date.now() > until)
				throw new Error(`${statement}: ${(r.stderr || "no answer").trim()}`);
			Bun.sleepSync(500);
			throwIfInterrupted();
		}
	}

	/** The ids of the panes of one tab; the selected tab of the front window when none is named. */
	panes(tab = "selected tab of window 1"): string[] {
		return this.tell(`get id of every terminal of ${tab}`)
			.split(", ")
			.filter(Boolean);
	}

	focused(): string {
		return this.tell("get id of focused terminal of selected tab of window 1");
	}

	async ready(id?: string): Promise<void> {
		const pane = id ?? this.focused();
		const mark = join(this.home, "out", `pane-${pane}`);
		if (!(await waitFor(() => existsSync(mark), 15_000)))
			throw new Error("a pane had no prompt");
		await pause(200);
	}

	/** What a pane's shell wrote down at its last prompt: its pid, tty and session. */
	shell(id: string): { pid: number; tty: string; session: string } {
		const [pid, tty, session] = readFileSync(
			join(this.home, "out", `pane-${id}`),
			"utf8",
		)
			.trim()
			.split(" ");
		return { pid: Number(pid), tty: tty ?? "", session: session ?? "" };
	}

	async split(id: string, direction: "right" | "down"): Promise<string> {
		const before = this.panes();
		this.tell(`split terminal id "${id}" direction ${direction}`);
		const added = this.panes().find((p) => !before.includes(p));
		if (!added) throw new Error("the split made no pane");
		await this.ready(added);
		return added;
	}

	/** Type a line in a pane; Return goes with it unless `enter` is false. */
	type(id: string, line: string, enter = true): void {
		this.tell(`input text ${quoted(line)} to terminal id "${id}"`);
		if (enter) this.tell(`send key "enter" to terminal id "${id}"`);
	}

	/** Run a command in a pane's shell and return what it printed. */
	async say(id: string, command: string, ms = 8000): Promise<string> {
		this.asked += 1;
		const out = join(this.home, "out", `say-${this.asked}`);
		this.type(id, `{ ${command}; } > ${out} 2>&1; : > ${out}.done`);
		if (!(await waitFor(() => existsSync(`${out}.done`), ms)))
			throw new Error(`a pane did not answer: ${command}`);
		return readFileSync(out, "utf8").trim();
	}

	async grid(id: string): Promise<string> {
		const [rows, columns] = (await this.say(id, "stty size")).split(" ");
		return `${columns}x${rows}`;
	}

	// Settings, preferences and pictures.

	/** Open Settings, tall enough that the lazy form builds every row. */
	async settings(pane?: string): Promise<void> {
		const title = () => this.settingsTitle();
		// The item closes a window that is open.
		if (title() === "") this.item(APP_MENU, "Settings…");
		if (!(await waitFor(() => title() !== "", 6000, 150)))
			throw new Error("Settings did not open");
		const [x, y, , h] = this.status().visible;
		this.ax("place", title(), String(x + 40), String(y), "1100", String(h));
		if (pane && title() !== pane) {
			await this.press("AXRadioButton", `=${pane}`);
			if (!(await waitFor(() => title() === pane, 4000, 100)))
				throw new Error(`Settings did not show ${pane}`);
		}
		await pause(300);
	}

	/** Scroll the open Settings pane to a place between 0 and 1. */
	async scroll(place: number): Promise<void> {
		this.ax("scroll", this.settingsTitle(), String(place));
		await pause(400);
	}

	settingsTitle(): string {
		const panes = [
			"Appearance",
			"General",
			"Notifications",
			"Dictation",
			"Shortcuts",
		];
		return this.windows().find((w) => panes.includes(w.title))?.title ?? "";
	}

	/** Type a query in the command palette and wait for a row; says how the field took it. */
	async palette(
		query: string,
		row = query,
		ms = 2500,
	): Promise<"set" | "typed"> {
		await this.front();
		// The palette belongs to a terminal window, so Settings must not be the key window.
		if (this.settingsTitle() && this.build.events)
			this.tell(`focus terminal id "${this.focused()}"`);
		const field = PALETTE_FIELD;
		if (this.tree("AXTextField", field).length === 0)
			this.item("View", "Command Palette*");
		await this.find("AXTextField", field);
		const shows = () => this.tree("AXButton", row).length > 0;
		if (
			this.tries("set", "AXTextField", field, query) &&
			(await waitFor(shows, ms, 150))
		)
			return "set";
		this.ax("type", query);
		if (!(await waitFor(shows, 5000, 150)))
			throw new Error(`the palette shows no row "${row}"`);
		return "typed";
	}

	/** Choose a row of the palette by its title. */
	async command(title: string): Promise<void> {
		await this.palette(title);
		await this.press("AXButton", title);
	}

	get configPath(): string {
		const path = fixtureEnvironment(SHARED_MAC_ENV, this.home).YEN_CONFIG_PATH;
		if (!path) throw new Error("the isolation list names no config");
		return path;
	}

	/** Write config.yen; in every one the update feed stays off, a close asks nothing and a selection is not copied. */
	config(...lines: string[]): void {
		const text = [
			"confirm-close-surface = false",
			"copy-on-select = false",
			...lines,
			"",
		].join("\n");
		writeFileSync(
			this.configPath,
			configWithRequiredKeys(text, { "auto-update": "off" }),
		);
	}

	/** The named keys of config.yen as `key = value`, in this order; a key that is absent is left out. */
	configLines(...keys: string[]): string {
		const values = configValues(readFileSync(this.configPath, "utf8"));
		return keys
			.filter((k) => values.has(k))
			.map((k) => `${k} = ${(values.get(k) ?? "").replace(/^"(.*)"$/, "$1")}`)
			.join(", ");
	}

	/** Wait until config.yen holds these lines, then return what it holds. */
	async configSays(want: string, ...keys: string[]): Promise<string> {
		await waitFor(() => this.configLines(...keys) === want, 5000);
		return this.configLines(...keys);
	}

	/** A failure names no value, because a value can hold a display's UUID and a group file keeps the reason. */
	setPref(name: string, ...value: string[]): void {
		this.setDefault(PREF + name, ...value);
	}

	/** A preference of macOS itself; as an argument the engine would read it as an unknown config key. */
	setDefault(key: string, ...value: string[]): void {
		const args = ["write", this.build.domain, key, ...value];
		if (run("/usr/bin/defaults", args).status !== 0)
			throw new Error(`defaults did not write ${key}`);
	}

	pref(name: string): string {
		const r = run("/usr/bin/defaults", [
			"read",
			this.build.domain,
			PREF + name,
		]);
		return r.status === 0 ? r.stdout.trim() : "nothing";
	}

	/** The window server's number of the window with this frame. */
	windowId(frame: number[]): number {
		const found = this.status().windows.find(
			(w) =>
				w.on && w.frame.every((n, i) => Math.abs(n - (frame[i] ?? 0)) <= 2),
		);
		if (!found) throw new Error("no window of the copy has that frame");
		return found.id;
	}

	/** The front terminal window: the main one, or the first of the list while Settings is main. */
	window(): AxWindow {
		const panes = this.terminals().map((pane) => pane.frame);
		const settings = this.settingsTitle();
		const found = this.windows()
			.filter((w) => !settings || w.title !== settings)
			.filter((w) => panes.some((pane) => holds(w.frame, pane)))
			.sort((a, b) => Number(b.main) - Number(a.main))[0];
		if (!found) throw new Error("no terminal window");
		return found;
	}

	/** A picture of one window of the copy, by its number and without its shadow. */
	shot(id: number, name: string): string {
		if (!this.status().windows.some((w) => w.id === id))
			throw new Error(`no window of the copy has the number ${id}`);
		const path = join(this.work, `${name}.png`);
		mustRun("/usr/sbin/screencapture", ["-x", "-o", "-l", String(id), path]);
		return path;
	}

	image<T>(...args: string[]): T {
		return JSON.parse(mustRun(this.helper, ["image", ...args])) as T;
	}

	/** Collect what the copy tells VoiceOver while `act` runs and for `seconds` in all. */
	async hears(seconds: number, act: () => Promise<void>): Promise<string[]> {
		let text = "";
		const child = spawn(this.helper, [
			...this.helperGuard(),
			"hear",
			String(seconds),
		]);
		child.stdout.on("data", (d) => {
			text += String(d);
		});
		// The tool asks macOS for up to 20 s; what happens before it listens is lost.
		if (!(await waitFor(() => text.includes("ready"), 30_000)))
			throw new Error("the tool did not listen for announcements");
		await act();
		await waitFor(() => child.exitCode !== null, seconds * 1000 + 3000);
		return JSON.parse(text.split("\n")[1] || "[]") as string[];
	}
}
