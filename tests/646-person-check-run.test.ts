import { describe, expect, test } from "bun:test";
import { GROUPS, IDLE_SECONDS } from "../scripts/rebuild/lib/person-checks";
import { helperFailure } from "../scripts/rebuild/lib/person-copy";
import {
	type Here,
	type Host,
	runGroup,
	Stop,
	startRefusal,
	stillIdle,
} from "../scripts/rebuild/lib/person-run";
import { sweepWait } from "../scripts/rebuild/lib/runtime-workload";

// A group of person checks takes the operator's screen
// (`_docs/16-rebuild.md` → Person checks), so these cases hold it to its order:
// refuse first, and after any end quit the copy, restore its preferences and
// compare the operator's state.

const AWAY: Here = {
	idle: 900,
	locked: false,
	prompt: "",
	trusted: true,
	clipboard: 7,
	virtual: false,
};

class FakeMac implements Host {
	readonly calls: string[] = [];
	constructor(
		private readonly change: Partial<Host> = {},
		private readonly state: Here = AWAY,
	) {}
	private step<K extends keyof Host>(name: K, fallback: Host[K]): Host[K] {
		this.calls.push(name);
		return (this.change[name] as Host[K] | undefined) ?? fallback;
	}
	here = () => this.step("here", () => this.state)();
	running = () => this.step("running", () => [])();
	identify = () =>
		this.step("identify", () => ({ commit: "e96bf38", code: "code" }))();
	savePrefs = (seconds: number) =>
		this.step("savePrefs", () => undefined)(seconds);
	restorePrefs = () => this.step("restorePrefs", () => true)();
	keys = () => this.step("keys", () => ["b", "a"])();
	begin = () => this.step("begin", () => undefined)();
	quit = () => this.step("quit", async () => "apple-event-quit-by-pid")();
	end = () => this.step("end", () => [])();
}
const nothing = async () => undefined;
const fails = (why: string) => () => {
	throw new Error(why);
};
const END = ["quit", "keys", "restorePrefs", "here", "end"];

describe("a group starts only", () => {
	test.each([
		["the screen is locked", { ...AWAY, locked: true }, []],
		["somebody used the Mac 299 s ago", { ...AWAY, idle: 299 }, []],
		["a prompt of SecurityAgent", { ...AWAY, prompt: "SecurityAgent" }, []],
		["no Accessibility permission", { ...AWAY, trusted: false }, []],
		["a verify copy already runs (pid 7)", AWAY, [7]],
	])("without: %s", async (why, here, pids) => {
		expect(startRefusal(here, pids)).toContain(why);
		const mac = new FakeMac({ running: () => pids }, here);
		await expect(runGroup("1", mac, nothing)).rejects.toThrow(why);
		expect(mac.calls).toEqual(["identify", "here", "running"]);
	});

	test("on the candidate, which it looks at before the Mac", async () => {
		const mac = new FakeMac({ identify: fails("the app is not 2.000") });
		await expect(runGroup("1", mac, nothing)).rejects.toThrow("2.000");
		expect(mac.calls).toEqual(["identify"]);
	});

	test("when nobody touches the Mac", () => {
		expect(startRefusal({ ...AWAY, idle: IDLE_SECONDS }, [])).toBe("");
	});
});

test("the group that needs the clipboard starts only in a virtual Mac, also when it is allowed", async () => {
	const real = new FakeMac({}, AWAY);
	await expect(runGroup("5d", real, nothing)).rejects.toThrow("virtual Mac");
	expect(real.calls).not.toContain("savePrefs");
	const guest = { ...AWAY, virtual: true };
	const made = await runGroup("5d", new FakeMac({}, guest), nothing);
	expect(made.end.problems).toEqual([]);
	// The other groups do not ask for one.
	expect(startRefusal(AWAY, [])).toBe("");
});

describe("whatever ends the steps", () => {
	test("a clean run tells the Mac how long the group takes", async () => {
		const asked: number[] = [];
		const savePrefs = (seconds: number) => void asked.push(seconds);
		await runGroup("5f", new FakeMac({ savePrefs }), nothing);
		expect(asked).toEqual([GROUPS["5f"]?.seconds ?? 0]);
	});

	test("the time of a run leaves out the wait before it", async () => {
		const savePrefs = () => Bun.sleepSync(600);
		const made = await runGroup("5f", new FakeMac({ savePrefs }), nothing);
		expect(made.end.seconds).toBe(0);
	});

	test("each group fits between two session checks of the operator's YEN", () => {
		const checked = "[1000] [info] (default): client connected fd=10 total=2\n";
		for (const [id, { seconds }] of Object.entries(GROUPS))
			expect([id, sweepWait([checked], 1020, seconds)]).toEqual([id, 0]);
	});

	test("a clean run quits, reads the names, restores and compares", async () => {
		const mac = new FakeMac();
		const made = await runGroup("1", mac, async (notes) => {
			notes.see("long.pane", " answers\n");
		});
		expect(mac.calls).toEqual([
			"identify",
			"here",
			"running",
			"savePrefs",
			"begin",
			...END,
		]);
		expect(made.values).toEqual({ "long.pane": "answers" });
		expect(made.keys).toEqual(["a", "b"]);
		expect(made.end).toEqual({
			idle_at_start: 900,
			seconds: 0,
			stopped_by: "apple-event-quit-by-pid",
			prefs: "restored",
			clipboard: "unchanged",
			problems: [],
		});
	});

	test("a write to the clipboard during the run is recorded", async () => {
		let looks = 0;
		const here = () => ({ ...AWAY, clipboard: looks++ });
		const made = await runGroup("1", new FakeMac({ here }), nothing);
		expect(made.end.clipboard).toBe("changed");
	});

	test("a row that fails is recorded and the next row runs", async () => {
		const made = await runGroup("1", new FakeMac(), async (notes) => {
			await notes.row("A", async () => {
				notes.see("a", 1);
				throw new Error("no window opened\nstack");
			});
			await notes.row("B", async () => notes.see("b", 2));
		});
		expect(made.faults).toEqual({ A: "no window opened" });
		expect(made.values).toEqual({ a: "1", b: "2" });
		expect(made.end.problems).toEqual([]);
	});

	test("the operator's return ends every row, and the end still runs", async () => {
		const mac = new FakeMac();
		const made = await runGroup("1", mac, async (notes) => {
			await notes.row("A", async () => {
				throw new Stop("the operator is back");
			});
			await notes.row("B", async () => notes.see("b", 2));
		});
		expect(made.values).toEqual({});
		expect(made.end.problems).toEqual(["the operator is back"]);
		expect(mac.calls.slice(-END.length)).toEqual(END);
	});

	test.each(["savePrefs", "begin", "quit", "keys", "end"] as const)(
		"a failure in %s does not stop the steps after it",
		async (name) => {
			const mac = new FakeMac({ [name]: fails("broken") });
			const made = await runGroup("1", mac, nothing);
			expect(mac.calls.slice(-END.length)).toEqual(END);
			expect(made.end.problems).toEqual(["broken"]);
			expect(made.end.prefs).toBe("restored");
		},
	);

	test("preferences that did not return are said to be so", async () => {
		const no = await runGroup(
			"1",
			new FakeMac({ restorePrefs: () => false }),
			nothing,
		);
		expect(no.end.prefs).toBe("not restored");
		const thrown = new FakeMac({ restorePrefs: fails("import exited 1") });
		const made = await runGroup("1", thrown, nothing);
		expect(made.end).toMatchObject({
			prefs: "not restored",
			problems: ["import exited 1"],
		});
		expect(thrown.calls.at(-1)).toBe("end");
	});
});

test("the operator is away: the whole limit, or since the group's own event", () => {
	const now = 10_000;
	expect(stillIdle({ ...AWAY, idle: 300 }, 0, now)).toBe(true);
	expect(stillIdle({ ...AWAY, idle: 299 }, 0, now)).toBe(false);
	// The group clicked 20 s ago: the clock may have started again then, not later.
	expect(stillIdle({ ...AWAY, idle: 19 }, now - 20, now)).toBe(true);
	expect(stillIdle({ ...AWAY, idle: 5 }, now - 20, now)).toBe(false);
	expect(stillIdle({ ...AWAY, idle: 299 }, now - 900, now)).toBe(false);
});

test("the helper's refusal ends the group; a missing element ends its row", () => {
	for (const status of [3, 4, 5, 6, null])
		expect(helperFailure(status, "why")).toBeInstanceOf(Stop);
	for (const status of [1, 2])
		expect(helperFailure(status, "why")).not.toBeInstanceOf(Stop);
});
