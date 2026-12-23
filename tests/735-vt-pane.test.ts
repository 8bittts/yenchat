import { expect, test } from "bun:test";
import {
	verifyControl,
	verifyPair,
	verifySuite,
} from "../scripts/rebuild/133-vt-pane";

const cases = Array.from({ length: 105 }, (_, index) => `pane${index}`);
const log = [
	...cases.map((name) => `✔ Test ${name}() passed after 0.1 seconds.`),
	"➜ Test negativeControlBypassingTheQueueRaces() skipped.",
	"➜ Test negativeControlClosingAMonitoredDescriptorTraps() skipped.",
	"✔ Test run with 107 tests in 24 suites passed after 1 second.",
].join("\n");

test("pane receipt accounts for every regular test and both intentional skips", () => {
	verifySuite(log, cases);
	for (const broken of [
		log.replace("pane1()", "pane2()"),
		log.replace("pane0() passed", "pane0() skipped"),
		log.replace(
			"negativeControlClosingAMonitoredDescriptorTraps",
			"unexpected",
		),
		log.replace("107 tests", "106 tests"),
		log.slice(0, log.lastIndexOf("\n")),
		`${log}\nWARNING: ThreadSanitizer: data race`,
	])
		expect(() => verifySuite(broken, cases)).toThrow();
	expect(() => verifySuite(log, [])).toThrow();
});

test("a failed subprocess alone cannot certify the pane controls", () => {
	const strict =
		"◇ Test negativeControlClosingAMonitoredDescriptorTraps() started.";
	const race = "◇ Test negativeControlBypassingTheQueueRaces() started.";
	const trap =
		"error: Process 'YenVTTests' exited with unexpected signal code 5";
	const report = [
		race,
		"WARNING: ThreadSanitizer: Swift access race (pid=42)",
		"SUMMARY: ThreadSanitizer: Swift access race in YenVT.EffectContext.saw(Swift.String)",
		"ThreadSanitizer: reported 1 warnings",
	].join("\n");
	const closing = "VT control closing registered descriptor";
	const trapped = [trap, strict, closing].join("\n");
	verifyControl("strict", 1, trapped);
	verifyControl("tsan", 1, report);
	for (const status of [0, null, 124]) {
		expect(() => verifyControl("strict", status, trapped)).toThrow();
		expect(() => verifyControl("tsan", status, report)).toThrow();
	}
	for (const bad of [
		trap,
		strict,
		trapped.replace("5", "6"),
		trapped.replace(closing, ""),
		`${trapped}\nVT control survived descriptor close`,
		`${trapped}\n${race}`,
		`${trapped}\n✔ Test other() passed`,
	]) {
		expect(() => verifyControl("strict", 1, bad)).toThrow();
	}
	for (const bad of [
		race,
		report.replace(race, strict),
		report.replace("EffectContext.saw", "Other.run"),
		report.replace("WARNING:", ""),
		report.replace("reported 1", "reported 2"),
		`${report}\n➜ Test other() skipped.`,
	]) {
		expect(() => verifyControl("tsan", 1, bad)).toThrow();
	}
});

test("pane acceptance needs different modes with identical inputs and compiled files", () => {
	const strict = {
		mode: "strict" as const,
		inputs: "a".repeat(64),
		compiled: { "Tests/fixture.swift": "b".repeat(64) },
	};
	const tsan = { ...strict, mode: "tsan" as const };
	verifyPair(strict, tsan);
	for (const other of [
		strict,
		{ ...tsan, inputs: "c".repeat(64) },
		{ ...tsan, compiled: {} },
		{ ...tsan, compiled: { "Tests/fixture.swift": "d".repeat(64) } },
	]) {
		expect(() => verifyPair(strict, other)).toThrow();
	}
});
