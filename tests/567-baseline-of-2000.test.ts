import { describe, expect, test } from "bun:test";
import {
	appendFileSync,
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import {
	checkYenApp,
	engineInput,
	staleFindings,
	YEN_SET,
	yenInputs,
} from "../scripts/rebuild/20-baseline-capture";
import { GAPS_SET } from "../scripts/rebuild/22-baseline-compare";
import { hostInputs, stampFile } from "../scripts/rebuild/lib/host-inputs";
import { OVERLAYS } from "../scripts/rebuild/lib/tracked-host";

// Ghostty is YEN's feature baseline, so the comparison must read the app that
// ships. A list taken from 1.313 hides a feature that 2.000 dropped.

const root = join(import.meta.dir, "..");
const gaps = readFileSync(join(root, GAPS_SET), "utf8")
	.trim()
	.split("\n")
	.map((line) => JSON.parse(line) as Row);
const gap = (id: string) => gaps.some((r) => String(r.id).startsWith(id));

const yen = readFileSync(join(root, YEN_SET), "utf8")
	.trim()
	.split("\n")
	.map((line) => JSON.parse(line) as Row);
const value = (surface: string, name: string) =>
	yen.find((r) => r.surface === surface && r.name === name)?.value;

test("the engine id of the capture changes with each input of the app's engine, and with nothing else", () => {
	const work = mkdtempSync(join(tmpdir(), "yen-567-"));
	try {
		const inputs = [
			"yen-terminal/.ghostty-baseline",
			"yen-terminal/prepare-engine.sh",
			"yen-terminal/overlays/build.zig",
			"yen-terminal/overlays/src/build/LibtoolStep.zig",
			"scripts/lib/engine-prep/patch-plan.json",
			"scripts/lib/engine-prep/patches/yen-bin-dir.new",
		];
		for (const rel of [
			...inputs.slice(0, 3),
			"yen-terminal/overlays/src",
			"scripts/lib/engine-prep",
		])
			cpSync(join(root, rel), join(work, rel), { recursive: true });
		const seen = new Set([engineInput(work)]);
		expect(seen).toEqual(new Set([engineInput(root)]));
		mkdirSync(join(work, "yen-terminal/overlays/macos"));
		writeFileSync(join(work, "yen-terminal/overlays/macos/New.swift"), "");
		mkdirSync(join(work, "scripts/lib/engine-prep/__pycache__"));
		writeFileSync(join(work, "scripts/lib/engine-prep/__pycache__/a.pyc"), "");
		seen.add(engineInput(work));
		expect(seen.size).toBe(1);
		for (const rel of inputs.slice(1)) {
			appendFileSync(join(work, rel), "\n");
			seen.add(engineInput(work));
		}
		expect(seen.size).toBe(inputs.length);
		rmSync(join(work, "scripts/lib/engine-prep"), { recursive: true });
		expect(() => engineInput(work)).toThrow();
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

describe("the app that the YEN list is captured from", () => {
	const inputs = yenInputs(root);

	/** A Debug product with this checkout's version and dictionary, and the stamp of its build. */
	function check(stamp: object | null): () => void {
		return () => {
			const work = mkdtempSync(join(tmpdir(), "yen-567-"));
			const app = join(work, "dd/Build/Products/Debug/YEN.app");
			try {
				mkdirSync(join(app, "Contents/Resources"), { recursive: true });
				writeFileSync(
					join(app, "Contents/Info.plist"),
					`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${inputs.version}</string></dict></plist>`,
				);
				copyFileSync(
					join(root, OVERLAYS, "macos/YEN.sdef"),
					join(app, "Contents/Resources/YEN.sdef"),
				);
				if (stamp)
					writeFileSync(join(work, stampFile("Debug")), JSON.stringify(stamp));
				checkYenApp(app, inputs);
			} finally {
				rmSync(work, { recursive: true, force: true });
			}
		};
	}

	test("is a build of this checkout's sources, by the stamp of its work folder", () => {
		const now = { ...hostInputs(root), scratch: null };
		expect(check(now)).not.toThrow();
		expect(check({ ...now, sha256: "sha256:other" })).toThrow(
			"other host inputs",
		);
		expect(check({ ...now, scratch: "--trace-tools" })).toThrow("scratch");
		expect(check(null)).toThrow("no host-input stamp");
	});
});

describe("the Ghostty baseline is compared with this version of YEN", () => {
	test("the committed YEN list is the one this checkout gives", () => {
		expect(staleFindings(root)).toEqual([]);
	});

	test("every difference has an answer, and none waits for a record", () => {
		// An action that macOS does not have needs a reason and no record.
		const notApplicable = (r: Row) =>
			r.decision === "not-applicable" &&
			r.status === "not-applicable" &&
			Boolean(r.reason);
		expect(gaps.length).toBeGreaterThan(0);
		expect(
			gaps.filter(
				(r) =>
					r.status !== "pass" && r.decision !== "open" && !notApplicable(r),
			),
		).toEqual([]);
	});

	test("a feature 2.000 dropped is a difference, and one it took over is not", () => {
		// 2.000 reads no custom icon key and labels its pane menus itself.
		expect(gap("GFB-config-value.macos-icon-read-by-the-app")).toBe(true);
		expect(gap("GFB-menu.Window-Zoom-Split")).toBe(true);
		// 2.000 takes no screenshot, bundles Ghostty's themes and has its bell.
		expect(gap("GFB-default-keybind.super-shift-s")).toBe(false);
		expect(gap("GFB-theme.")).toBe(false);
		expect(gap("GFB-config-value.bell-features-")).toBe(false);
		// Dictation still takes Option + Space while it is on.
		expect(gap("GFB-default-keybind.alt-space")).toBe(true);
	});

	// The defaults that _docs/04-security.md → Config Default Overrides promises,
	// as the built app answers them with an empty configuration.
	test.each([
		["window-save-state", "always"],
		["copy-on-select", "both"],
		["scrollbar", "system"],
		["macos-titlebar-style", "tabs"],
		["notify-on-command-finish", "never"],
	])("%s defaults to %s", (key, want) => {
		const table = readFileSync(join(root, "_docs/04-security.md"), "utf8");
		const row = table.split("\n").find((l) => l.startsWith(`| \`${key}\``));
		expect(row?.split("|")[2]).toContain(`\`${want}\``);
		expect(value("config", key)).toBe(want);
	});

	test("the prompt keeps the cursor style, and the two added keys are bound", () => {
		expect(
			String(value("config", "shell-integration-features")).split(","),
		).toContain("no-cursor");
		expect(value("default-keybind", "ctrl+backquote")).toBe(
			"toggle_quick_terminal",
		);
		expect(value("default-keybind", "shift+enter")).toBe("text:\\x0d");
	});
});
