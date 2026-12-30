// Whether this Mac is quiet enough for a timing (`147-quiet-session.ts`).
// It only reads: it ends no process, changes no setting and asks macOS for no
// permission. Each problem says what the person at the Mac can do about it.

import { basename } from "node:path";
import { mustRun } from "./host";
import { coreCount, loadAverage, type Options, waitForQuiet } from "./measure";

export interface Display {
	internal: boolean;
	main: boolean;
	/** The resolution and the refresh rate, as macOS names them. */
	mode: string;
	hz: number;
}

export interface MacFacts {
	/** Something keeps the display from its idle sleep. */
	awake: boolean;
	displays: Display[];
	/** What macOS says about a slower processor; empty when nothing. */
	heat: string;
	locked: boolean;
	lowPower: boolean;
	mains: boolean;
	/** The path of each running program. */
	processes: string[];
}

const FOREIGN: { one: string; many: string; todo: string; names: RegExp }[] = [
	{
		one: "simulator runs",
		many: "simulators run",
		todo: "shut # down",
		names: /^launchd_sim$/,
	},
	{
		one: "virtual machine runs",
		many: "virtual machines run",
		todo: "shut # down",
		names:
			/^(com\.apple\.Virtualization\.VirtualMachine|qemu-system-\w+|prl_vm_app|vmware-vmx)$/,
	},
	{
		one: "agent runs",
		many: "agents run",
		todo: "quit #",
		names: /^(claude|codex)$/,
	},
	{
		one: "build tool runs",
		many: "build tools run",
		todo: "wait until # end",
		names:
			/^(xcodebuild|swift-build|swift-driver|swift-frontend|clang|zig|ld)$/,
	},
	{
		one: "measured app runs",
		many: "measured apps run",
		todo: "quit #",
		names: /^(ghostty|yenverify)$/,
	},
];

/** The programs that no timing may share the Mac with. */
export function foreignWork(processes: string[]): string[] {
	if (processes.length === 0) throw new Error("no process was listed");
	const names = processes.map((path) => basename(path));
	return FOREIGN.flatMap(({ one, many, todo, names: wanted }) => {
		const found = names.filter((name) => wanted.test(name));
		if (found.length === 0) return [];
		const single = found.length === 1;
		const kinds = [...new Set(found)].sort().join(", ");
		const what = single
			? todo.replace("# end", "it ends").replace("#", "it")
			: todo.replace("# end", "they end").replace("#", "them");
		return [`${found.length} ${single ? one : many} (${kinds}); ${what}`];
	});
}

function displayProblems(displays: Display[], before?: string): string[] {
	const [first, ...others] = displays;
	if (!first) return ["macOS shows no display; open the lid"];
	if (others.length > 0 || !first.internal)
		return ["Disconnect every display but the Mac's own"];
	if (before && first.mode !== before)
		return [
			`the display was ${before} at the start and is ${first.mode} now; set it back`,
		];
	return [];
}

/** Everything in the way of a timing. */
export function quietProblems(facts: MacFacts, display?: string): string[] {
	return [
		facts.mains ? "" : "the Mac runs on its battery. Plug in the power cable",
		facts.lowPower ? "Low Power Mode is on; turn it off" : "",
		facts.heat
			? `macOS slows the processor (${facts.heat}); let the Mac cool down`
			: "",
		facts.awake
			? ""
			: "the display may go to sleep; start the command with caffeinate -di",
		facts.locked ? "Unlock the screen" : "",
		...displayProblems(facts.displays, display),
		...foreignWork(facts.processes),
	].filter(Boolean);
}

function line(text: string, pattern: RegExp, what: string): string {
	const found = pattern.exec(text)?.[1];
	if (found === undefined) throw new Error(`macOS did not name the ${what}`);
	return found;
}

/** The answers of `pmset -g ps`, `-g`, `-g therm` and `-g assertions`. */
export function powerOf(
	source: string,
	settings: string,
	thermal: string,
	assertions: string,
): Pick<MacFacts, "awake" | "heat" | "lowPower" | "mains"> {
	if (!/warning level|_Limit/i.test(thermal))
		throw new Error("macOS did not name the heat");
	const levels = [...thermal.matchAll(/^\s*([\w ]+?)\s*=\s*(\d+)\s*$/gm)].map(
		([, name = "", value = ""]) => ({ name, value: Number(value) }),
	);
	const slow = levels.find(({ name, value }) =>
		name === "CPU_Available_CPUs"
			? value < coreCount()
			: /_Limit$/.test(name)
				? value < 100
				: value > 0,
	);
	return {
		awake:
			line(
				assertions,
				/PreventUserIdleDisplaySleep\s+(\d)/,
				"display's sleep",
			) === "1",
		heat: slow ? `${slow.name} = ${slow.value}` : "",
		lowPower:
			line(settings, /^\s*(?:low)?powermode\s+(\d)/m, "power mode") === "1",
		mains:
			line(source, /drawing from '([^']+)'/, "power source") === "AC Power",
	};
}

/** The displays that `system_profiler -json SPDisplaysDataType` names as connected. */
export function displaysOf(text: string): Display[] {
	const cards: { spdisplays_ndrvs?: Record<string, string>[] }[] | undefined =
		JSON.parse(text).SPDisplaysDataType;
	if (!cards) throw new Error("macOS named no graphics card");
	return cards
		.flatMap((card) => card.spdisplays_ndrvs ?? [])
		.filter((d) => d.spdisplays_online === "spdisplays_yes")
		.map((d) => {
			const mode = d._spdisplays_resolution ?? "";
			const hz = Number(/@ ([\d.]+)\s?Hz/.exec(mode)?.[1] ?? Number.NaN);
			if (!(hz > 0)) throw new Error(`"${mode}" names no refresh rate`);
			return {
				internal: d.spdisplays_connection_type === "spdisplays_internal",
				main: d.spdisplays_main === "spdisplays_yes",
				mode,
				hz,
			};
		});
}

export function readFacts(): MacFacts {
	const pmset = (...args: string[]) => mustRun("/usr/bin/pmset", args);
	return {
		...powerOf(
			pmset("-g", "ps"),
			pmset("-g"),
			pmset("-g", "therm"),
			pmset("-g", "assertions"),
		),
		displays: displaysOf(
			mustRun("/usr/sbin/system_profiler", ["-json", "SPDisplaysDataType"]),
		),
		locked: /CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(
			mustRun("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"]),
		),
		processes: mustRun("/bin/ps", ["-Axo", "comm="])
			.split("\n")
			.map((path) => path.trim())
			.filter(Boolean),
	};
}

/** What the person must know about the display before they leave. */
export function rateLine({ hz }: Pick<Display, "hz">): string {
	const found = `The display shows ${hz} Hz.`;
	return hz === 60
		? found
		: `${found} The times from a key to the screen need a rate that does not change: press Control-C, choose 60 Hz in System Settings > Displays, and paste the command again.`;
}

/** The state of the Mac at one moment, as a result file keeps it. */
export interface QuietReading {
	at: string;
	/** Cores that other work kept busy. */
	busy_cores: number;
	cores: number;
	display: string;
	hz: number;
	load: number[];
}

/** Read the Mac and fail with every problem, or say in what state the step runs. */
export async function requireQuiet(
	opts: Options,
	display?: string,
): Promise<QuietReading> {
	const facts = readFacts();
	const problems = quietProblems(facts, display);
	if (problems.length > 0) throw new Error(problems.join(". "));
	const [own] = facts.displays as [Display];
	return {
		at: new Date().toISOString(),
		busy_cores: await waitForQuiet(opts),
		cores: coreCount(),
		display: own.mode,
		hz: own.hz,
		load: loadAverage(),
	};
}
