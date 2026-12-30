import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SwiftProgram } from "./fixtures/swift-program";

// Keep the observer verbatim up to its CLI entry point, with the replay's clock and event doubles.
const observer = readFileSync(
	new URL("../scripts/manual/34-measure-key-latency.swift", import.meta.url),
	"utf8",
).split("\n@main\n")[0];

const replay = new SwiftProgram(
	["scripts/manual/34-key-marker.swift", "tests/753-key-marker-replay.swift"],
	() =>
		`${observer}\nvar replay = MarkerReplay()\nprint(replay.replay(CommandLine.arguments[1]))`,
	["-j1", "-swift-version", "5"],
);

const observerChecks = [
	["lost-before-post", 125, 3, 0, 10, "focus before", 20],
	["lost-after-post", 125, 3, 0, 10, "focus after", 20],
	["missing-time", 125, 3, 8333, 199_992, "sequence"],
	["missing-image", 125, 3, 8333, 199_992, "sequence"],
	["before-initial", 125, 3, 8333, 199_992, "sequence"],
	["wrong-id", 125, 3, 8333, 199_992, "sequence"],
	["idle", 125, 3, 8333, 199_992, "accepted"],
	["audio", 125, 3, 8333, 199_992, "accepted"],
	["ordinary", 125, 3, 8333, 199_992, "accepted"],
	["timing", 125, 3, 0, 1, "accepted"],
	["timing", 125, 3, 0, 0, "timeout"],
	["timing", 125, 3, 8333, 24_000, "hold"],
	["timing", 125, 3, 8333, 199_991, "hold"],
	["timing", 125, 3, 8333, 199_992, "accepted"],
	["timing", 125, 3, 16667, 400_007, "hold"],
	["timing", 125, 3, 16667, 400_008, "accepted"],
	["timing", 128, 3, 16667, 390_632, "hold"],
	["timing", 128, 3, 16667, 390_633, "accepted"],
	["timing", 256, 5, 16667, 325_527, "hold"],
	["timing", 256, 5, 16667, 325_528, "accepted"],
	["timing", 125, 3, 8333, 24_000_000, "accepted"],
	["timing", 125, 3, 8333, 24_000_001, "timeout"],
	["timing", 1_666_699_999, 1_666_700_099, 16667, 16_667_001, "hold"],
	["timing", 1_666_699_999, 1_666_700_099, 16667, 16_667_002, "accepted"],
	["timing", 1_666_699_999, 1_666_700_099, 16667, 1_000_000_059, "accepted"],
	["timing", 1_666_699_999, 1_666_700_099, 16667, 1_000_000_060, "timeout"],
	["timing", 2_147_483_648, 3, 0, 8_589_934_593, "timeout"],
	["timing", 0, 3, 0, 1, "sequence"],
	["timing", 125, 0, 0, 1, "sequence"],
	["timing", 125, 3, 0, 2, "sequence", 0],
	["timing", 125, 3, 0, 1, "sequence", Number.MAX_SAFE_INTEGER],
	["status-missing", 125, 3, 0, 10, "sequence", 20],
	["status-malformed", 125, 3, 0, 10, "sequence", 20],
	["status-unknown", 125, 3, 0, 10, "sequence", 20],
	["status-before-ready", 125, 3, 0, 10, "sequence", 20],
	["ordinary-status", 125, 3, 0, 10, "accepted", 20],
	["old-later", 125, 3, 0, 10, "sequence", 20],
	["old-same", 125, 3, 0, 10, "sequence", 20],
	["old-earlier", 125, 3, 0, 10, "accepted", 20],
	["old-regresses", 125, 3, 0, 10, "sequence", 20],
	["repeat-tick", 125, 3, 0, 10, "accepted", 20],
	["reply-repeats", 125, 3, 0, 10, "accepted", 20],
	["reply-regresses", 125, 3, 0, 10, "sequence", 20],
	["ready-future", 125, 3, 0, 10, "pre-post", 20],
	["ready-equal", 125, 3, 0, 10, "pre-post", 20],
	["ready-prior", 125, 3, 0, 10, "accepted", 20],
	["repeat-future", 125, 3, 0, 10, "pre-post", 20],
	["repeat-equal", 125, 3, 0, 10, "pre-post", 20],
	["repeat-prior", 125, 3, 0, 10, "accepted", 20],
] as const;

const cases = {
	"pixels standard": "936x596",
	"pixels retina": "1872x1192",
	"pixels legacy": "936x596",
	"focus terminal": "front",
	"focus title": "front",
	"focus changed": "blocked",
	"focus diagnostic": "blocked",
	"focus missing": "blocked",
	"focus another app": "blocked",
	"focus another terminal": "blocked",
	"focus extra": "blocked",
	"focus crop": "blocked",
	"focus outside": "blocked",
	"focus unknown": "blocked",
	"target arguments": "valid",
	"screen arguments": "valid",
	"trial full sequence": "complete",
	"wire colors": "exact",
	"trial initial": "ready",
	"trial maximum": "ready",
	"trial wrong first": "invalid",
	"trial untagged first": "invalid",
	"trial wrong response": "invalid",
	"trial untagged response": "invalid",
	"trial second session nearby": "invalid",
	"trial old then new": "response 30",
	"trial every ID bit": "invalid",
	"legacy sees tagged": "invalid",
	"trial argument range": "valid",
	"blank then complete": "ready",
	"thin band between scan rows": "ready",
	"full sequence": "complete",
	"left clip": "invalid",
	"right clip": "invalid",
	"top clip": "invalid",
	"bottom clip": "invalid",
	"two identical markers": "invalid",
	"two payloads": "invalid",
	"two vertical bands": "invalid",
	"horizontal shift": "invalid",
	"vertical shift": "invalid",
	"same origin shorter band": "invalid",
	"different width": "invalid",
	"changed frame size": "invalid",
	"duplicate on response row": "invalid",
	"duplicate on other row": "invalid",
	"duplicate between scan rows": "invalid",
	"old frame": "ready",
	"old then new": "response 30",
	"predates post": "waiting",
	"same tick as post": "waiting",
	"old after new": "invalid",
	"loss then recovery": "invalid",
	"different delay": "invalid",
};

for (const [name, outcome] of Object.entries(cases)) {
	test(`key marker replay: ${name}`, () => {
		expect(replay.run([name]).trim()).toBe(outcome);
	});
}

for (const row of observerChecks) {
	const [mode, n, d, delay, ticks, expected, start] = row;
	const posted = start ?? Number.MAX_SAFE_INTEGER - ticks;
	const args = [mode, n, d, delay, ticks, posted].map(String);
	test(`numbered observer: ${args.join(" ")}`, () => {
		expect(replay.run(args).trim()).toBe(expected);
	});
}
