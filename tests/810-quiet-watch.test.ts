// A person who comes back to the Mac must not lose the focus to a measured
// app, and a run on a Mac that locked or slept is no measurement. The programs
// here print the lines of the watch; nothing locks the screen or posts a key.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	compileWatch,
	disturbance,
	type Glance,
	glanceOf,
	LEAVE_S,
	watchWith,
} from "../scripts/rebuild/lib/quiet-watch";
import { SWIFT_BUILD_LIMIT_MS } from "./fixtures/swift-program";

const scratch = mkdtempSync(join(tmpdir(), "quiet-watch-"));
afterAll(() => rmSync(scratch, { recursive: true }));

const T0 = 1_800_000_000_000;
const glance = (change: Partial<Glance> = {}): Glance => ({
	at: T0,
	locked: false,
	asleep: false,
	slept: 40,
	input: 5,
	...change,
});

describe("what ends a session", () => {
	const after = (s: number) => T0 + s * 1000;

	test("a locked screen, a dark display and a Mac that slept, also before the person left", () => {
		const why = (change: Partial<Glance>) =>
			disturbance(glance(), glance(change));
		expect(why({ locked: true })).toBe("the screen was locked");
		expect(why({ asleep: true })).toBe("the display went to sleep");
		expect(why({ slept: 100 })).toBe("the Mac slept");
		expect(why({})).toBe("");
	});

	test("a key or the pointer, once the person had the time to leave", () => {
		const at = (s: number, input: number) =>
			disturbance(glance(), glance({ at: after(s), input }), T0);
		expect(at(LEAVE_S - 1, 0)).toBe("");
		expect(at(3600, 3600 - LEAVE_S + 1)).toBe("");
		expect(at(3600, 0)).toBe("somebody used the Mac");
		expect(at(3600, 3000)).toBe("somebody used the Mac");
		// Before the message, the person answers macOS and may use the Mac.
		expect(disturbance(glance(), glance({ at: after(3600), input: 0 }))).toBe(
			"",
		);
	});

	test("a reading that lacks a fact is no reading", () => {
		const line = "at=5 locked=0 asleep=0 slept=0 input=1.5";
		expect(glanceOf(line)).toEqual({
			at: 5,
			locked: false,
			asleep: false,
			slept: 0,
			input: 1.5,
		});
		for (const name of ["at", "locked", "asleep", "slept", "input"])
			expect(() =>
				glanceOf(line.replace(new RegExp(`${name}=\\S+`), "")),
			).toThrow(name);
	});
});

const watched = (command: string[], silence?: number) =>
	new Promise<string>((resolve) => {
		watchWith(command, silence)(() => undefined, resolve);
	});
const sh = (script: string) => ["/bin/sh", "-c", script];
const line = (locked: number) =>
	`echo at=${T0} locked=${locked} asleep=0 slept=0 input=9`;

describe("the watch", () => {
	test("gives the reason, and one that ends, says nothing or says nonsense sees nothing", async () => {
		expect(await watched(sh(`${line(0)}; ${line(1)}; sleep 9`))).toBe(
			"the screen was locked",
		);
		expect(await watched(sh(line(0)))).toContain("ended");
		expect(await watched(sh("sleep 9"), 200)).toContain("no answer");
		expect(await watched(sh("echo hello; sleep 9"))).toContain("hello");
		expect(await watched(["/no/such/program"])).toContain("ENOENT");
	});

	test(
		"reads this Mac, and is quiet once its step has ended",
		async () => {
			const program = compileWatch(scratch);
			const text = await new Response(
				Bun.spawn(["/usr/bin/perl", "-e", "alarm 2; exec @ARGV", program], {
					stdout: "pipe",
				}).stdout,
			).text();
			const read = text.trim().split("\n").map(glanceOf);
			expect(read.length).toBeGreaterThan(1);
			expect(Math.abs((read[0]?.at ?? 0) - Date.now())).toBeLessThan(60_000);
			const said: string[] = [];
			const end = watchWith(sh(`${line(0)}; sleep 1; ${line(1)}`))(
				() => undefined,
				(why) => said.push(why),
			);
			await Bun.sleep(300);
			end();
			await Bun.sleep(1200);
			expect(said).toEqual([]);
		},
		SWIFT_BUILD_LIMIT_MS,
	);
});
