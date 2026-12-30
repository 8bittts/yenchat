// A timing taken while the Mac does other work is not a result, so each fact
// that spoils one must be named with what the person can do about it.

import { describe, expect, test } from "bun:test";
import {
	displaysOf,
	foreignWork,
	type MacFacts,
	powerOf,
	quietProblems,
	rateLine,
} from "../scripts/rebuild/lib/quiet-mac";

const quiet: MacFacts = {
	awake: true,
	displays: [
		{ internal: true, main: true, mode: "1800 x 1169 @ 60.00Hz", hz: 60 },
	],
	heat: "",
	locked: false,
	lowPower: false,
	mains: true,
	processes: ["/Applications/YEN.app/Contents/MacOS/yen", "/sbin/launchd"],
};
const problems = (change: Partial<MacFacts>, before?: string) =>
	quietProblems({ ...quiet, ...change }, before);

test("a quiet Mac has no problem, and the operator's own YEN is none", () => {
	expect(problems({})).toEqual([]);
	expect(problems({}, "1800 x 1169 @ 60.00Hz")).toEqual([]);
});

describe("each thing in the way is named with what to do", () => {
	test("simulators, virtual machines, agents, builds and the measured apps, with their number", () => {
		const processes = [
			"/x/launchd_sim",
			"/x/launchd_sim",
			"/x/com.apple.Virtualization.VirtualMachine",
			"claude",
			"/x/codex",
			"/x/swift-frontend",
			"/x/xcodebuild",
			"/Applications/Ghostty.app/Contents/MacOS/ghostty",
			"/x/yenverify",
		];
		expect(foreignWork(processes)).toEqual([
			"2 simulators run (launchd_sim); shut them down",
			"1 virtual machine runs (com.apple.Virtualization.VirtualMachine); shut it down",
			"2 agents run (claude, codex); quit them",
			"2 build tools run (swift-frontend, xcodebuild); wait until they end",
			"2 measured apps run (ghostty, yenverify); quit them",
		]);
		expect(problems({ processes })).toHaveLength(5);
	});

	test("a process whose name only contains one of these names is no reason", () => {
		expect(
			foreignWork([
				"/usr/libexec/simdiskimaged",
				"/x/clangd-notes",
				"/x/zigzag",
			]),
		).toEqual([]);
	});

	test("an empty list of processes was not read, so it is no proof", () => {
		expect(() => foreignWork([])).toThrow("no process");
	});

	test("battery, low power and heat", () => {
		expect(problems({ mains: false })[0]).toContain("Plug in");
		expect(problems({ lowPower: true })[0]).toContain("Low Power Mode");
		expect(problems({ heat: "CPU_Speed_Limit = 60" })[0]).toContain(
			"CPU_Speed_Limit = 60",
		);
	});

	test("a second display, another mode than before, and no display", () => {
		const [own] = quiet.displays;
		if (!own) throw new Error("no display");
		const other = { internal: false, main: false, mode: "a @ 60Hz", hz: 60 };
		expect(problems({ displays: [own, other] })[0]).toContain("Disconnect");
		expect(problems({ displays: [] })[0]).toContain("no display");
		expect(problems({}, "1800 x 1169 @ 120.00Hz")[0]).toContain(
			"was 1800 x 1169 @ 120.00Hz",
		);
	});

	test("a locked screen and a display that may sleep", () => {
		expect(problems({ locked: true })[0]).toContain("Unlock");
		expect(problems({ awake: false })[0]).toContain("caffeinate -di");
	});
});

test("the refresh rate is named, and only another one than 60 Hz asks for a change", () => {
	expect(rateLine({ hz: 60 })).toBe("The display shows 60 Hz.");
	expect(rateLine({ hz: 120 })).toMatch(
		/^The display shows 120 Hz\. .*60 Hz in System Settings > Displays/,
	);
});

describe("the facts come from what macOS prints", () => {
	const none =
		"Note: No thermal warning level has been recorded\nNote: No CPU power status has been recorded\n";
	const awake = "   PreventUserIdleDisplaySleep    1\n";
	const read = (change: Partial<Record<"ps" | "g" | "t" | "a", string>>) =>
		powerOf(
			change.ps ?? "Now drawing from 'AC Power'\n",
			change.g ?? " powermode            0\n",
			change.t ?? none,
			change.a ?? awake,
		);

	test("power, both names of Low Power Mode, heat and the display's sleep", () => {
		expect(read({})).toEqual({
			awake: true,
			heat: "",
			lowPower: false,
			mains: true,
		});
		expect(read({ ps: "Now drawing from 'Battery Power'\n" }).mains).toBe(
			false,
		);
		for (const g of [" lowpowermode         1\n", " powermode            1\n"])
			expect(read({ g }).lowPower).toBe(true);
		expect(read({ g: " powermode            2\n" }).lowPower).toBe(false);
		expect(read({ t: `${none}CPU_Speed_Limit \t= 60\n` }).heat).toBe(
			"CPU_Speed_Limit = 60",
		);
		expect(read({ t: "CPU_Speed_Limit \t= 100\n" }).heat).toBe("");
		expect(read({ t: "thermal warning level = 1\n" }).heat).toBe(
			"thermal warning level = 1",
		);
		expect(read({ a: "   PreventUserIdleDisplaySleep    0\n" }).awake).toBe(
			false,
		);
	});

	test("an answer without the expected line is no answer", () => {
		for (const [change, why] of [
			[{ ps: "" }, "power source"],
			[{ g: "" }, "power mode"],
			[{ t: "" }, "heat"],
			[{ a: "" }, "display"],
		] as const)
			expect(() => read(change)).toThrow(why);
	});

	test("a display is read with its mode and its refresh rate", () => {
		const display = (change: object = {}) => ({
			_spdisplays_resolution: "1800 x 1169 @ 120.00Hz",
			spdisplays_connection_type: "spdisplays_internal",
			spdisplays_main: "spdisplays_yes",
			spdisplays_online: "spdisplays_yes",
			...change,
		});
		const list = (...spdisplays_ndrvs: object[]) =>
			JSON.stringify({ SPDisplaysDataType: [{ spdisplays_ndrvs }, {}] });
		expect(displaysOf(list(display()))).toEqual([
			{ internal: true, main: true, mode: "1800 x 1169 @ 120.00Hz", hz: 120 },
		]);
		expect(
			displaysOf(list(display({ spdisplays_online: "spdisplays_no" }))),
		).toEqual([]);
		expect(() =>
			displaysOf(list(display({ _spdisplays_resolution: "1800 x 1169" }))),
		).toThrow("refresh rate");
		expect(() => displaysOf("{}")).toThrow("graphics");
	});
});
