// The named cause `dock-tile-release-domain`: in a guest record, the copy's
// Dock tile plug-in writing the stand-in release domain explains the run
// guard's one changed path only when the record itself proves it.
// The cause holds for exactly that write and fails for a second path, a gained
// or lost key, a missing content fact, an isolation record that says isolated,
// and any host record.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	guestCaptureBlock,
	RELEASE_DOMAIN_PLIST,
	releaseDomainOf,
	withChangedPaths,
} from "../scripts/rebuild/lib/guest-capture";
import {
	DOCK_TILE_RELEASE_DOMAIN,
	dockTileReleaseDomainCause,
	GUEST_RUN_GUARD_LINES,
	guestMark,
	loadRuntimeCapture,
	RUNTIME_CAPTURE_JUDGES,
	type RuntimeCapture,
	withGuestMark,
} from "../scripts/rebuild/lib/runtime-capture-judges";

const root = join(import.meta.dir, "..");
const HOST_OFF = "rebuild/captures/candidate-runtime.json";
const hostOff = JSON.parse(
	readFileSync(join(root, HOST_OFF), "utf8"),
) as RuntimeCapture;

type Facts = {
	state: "present" | "absent" | null;
	bytes: number | null;
	keys: string[] | null;
};

const ABSENT: Facts = { state: "absent", bytes: null, keys: [] };
const CREATED_EMPTY: Facts = { state: "present", bytes: 42, keys: [] };

/** A guest record whose one changed path is the release plist, created empty. */
function guestRecord(
	over: {
		changed?: string[];
		before?: Facts | undefined;
		after?: Facts | undefined;
		isolation?: string | undefined;
		host?: string;
		problems?: string[];
		deleted?: boolean | undefined;
	} = {},
): RuntimeCapture {
	const changed = over.changed ?? [RELEASE_DOMAIN_PLIST];
	const domain: Record<string, Facts> = {};
	const before = "before" in over ? over.before : ABSENT;
	const after = "after" in over ? over.after : CREATED_EMPTY;
	if (before) domain.before = before;
	if (after) domain.after = after;
	return {
		...hostOff,
		capture: {
			...((hostOff as unknown as { capture: object }).capture ?? {}),
			host: over.host ?? "guest",
			isolation_record: "rebuild/guest/isolation/candidate.json",
			run_problems: over.problems ?? [...GUEST_RUN_GUARD_LINES],
		},
		operator_state: { changed_paths: changed.length, changed },
		guest: {
			release_domain: domain,
			cleanup:
				"deleted" in over ? { deleted: over.deleted } : { deleted: true },
		},
		...("isolation" in over
			? over.isolation === undefined
				? {}
				: { guest_isolation: { domain: over.isolation } }
			: { guest_isolation: { domain: "not-isolated" } }),
	} as RuntimeCapture;
}

const zsh = RUNTIME_CAPTURE_JUDGES["ECA-shell-entry-zsh"] as (
	r: RuntimeCapture,
) => string[];

describe("dock-tile-release-domain", () => {
	test("holds for the one release-domain path created with no key", () => {
		const r = guestRecord();
		expect(dockTileReleaseDomainCause(r)).toEqual([]);
		expect(zsh(r)).toEqual([]);
	});

	test("holds when the domain lost only CustomYENIcon", () => {
		const r = guestRecord({
			before: {
				state: "present",
				bytes: 90,
				keys: ["CustomYENIcon", "SUHasLaunchedBefore"],
			},
			after: { state: "present", bytes: 60, keys: ["SUHasLaunchedBefore"] },
		});
		expect(dockTileReleaseDomainCause(r)).toEqual([]);
		expect(zsh(r)).toEqual([]);
	});

	test("fails for a second changed path", () => {
		const r = guestRecord({
			changed: [RELEASE_DOMAIN_PLIST, ".config/yen/config.yen"],
		});
		expect(dockTileReleaseDomainCause(r).length).toBeGreaterThan(0);
		expect(zsh(r)).toContain("operator state changed (2 paths)");
	});

	test("fails for a path other than the release plist", () => {
		const r = guestRecord({ changed: [".zshrc"] });
		expect(dockTileReleaseDomainCause(r).length).toBeGreaterThan(0);
		expect(zsh(r)).toContain("operator state changed (1 paths)");
	});

	test("fails for a gained key", () => {
		const created = guestRecord({
			after: { state: "present", bytes: 70, keys: ["NSWindow Frame x"] },
		});
		expect(dockTileReleaseDomainCause(created).length).toBeGreaterThan(0);
		expect(zsh(created)).toContain("operator state changed (1 paths)");
		const grown = guestRecord({
			before: { state: "present", bytes: 50, keys: ["A"] },
			after: { state: "present", bytes: 70, keys: ["A", "B"] },
		});
		expect(dockTileReleaseDomainCause(grown).length).toBeGreaterThan(0);
	});

	test("fails for a lost key other than CustomYENIcon", () => {
		const r = guestRecord({
			before: { state: "present", bytes: 80, keys: ["A", "CustomYENIcon"] },
			after: { state: "present", bytes: 10, keys: [] },
		});
		expect(dockTileReleaseDomainCause(r).length).toBeGreaterThan(0);
		expect(zsh(r)).toContain("operator state changed (1 paths)");
	});

	test("fails for each missing content fact", () => {
		for (const r of [
			guestRecord({ before: undefined }),
			guestRecord({ after: undefined }),
			guestRecord({ after: { state: "present", bytes: null, keys: [] } }),
			guestRecord({ after: { state: "present", bytes: 42, keys: null } }),
			guestRecord({ after: { state: null, bytes: 42, keys: [] } }),
			guestRecord({ before: { state: null, bytes: null, keys: [] } }),
			guestRecord({ before: { state: "present", bytes: 9, keys: null } }),
		]) {
			expect(dockTileReleaseDomainCause(r).length).toBeGreaterThan(0);
			expect(zsh(r)).toContain("operator state changed (1 paths)");
		}
	});

	test("fails when the isolation record says isolated or is missing", () => {
		for (const r of [
			guestRecord({ isolation: "isolated" }),
			guestRecord({ isolation: undefined }),
		]) {
			expect(dockTileReleaseDomainCause(r).length).toBeGreaterThan(0);
			expect(zsh(r)).toContain("operator state changed (1 paths)");
		}
	});

	test("never holds for a host record", () => {
		const r = guestRecord({ host: "this Mac" });
		expect(dockTileReleaseDomainCause(r).length).toBeGreaterThan(0);
		expect(zsh(r)).toContain("operator state changed (1 paths)");
	});

	test("a guest record names the cause when it does not hold", () => {
		const findings = zsh(guestRecord({ changed: [".zshrc"] }));
		expect(
			findings.some((f) => f.startsWith(`${DOCK_TILE_RELEASE_DOMAIN} `)),
		).toBe(true);
	});

	test("the committed host capture is judged as before", () => {
		expect(hostOff.operator_state.changed_paths).toBe(0);
		expect(zsh(hostOff)).toEqual([]);
	});
});

describe("the facts the cause reads", () => {
	test("the guest capture block names the app's isolation record", () => {
		expect(guestCaptureBlock([], "reference").isolation_record).toBe(
			"rebuild/guest/isolation/reference.json",
		);
		expect(guestCaptureBlock(["x"], "candidate").isolation_record).toBe(
			"rebuild/guest/isolation/candidate.json",
		);
	});

	test("the loader attaches the domain judgment of the named isolation record", () => {
		const dir = mkdtempSync(join(tmpdir(), "cause-290-"));
		mkdirSync(join(dir, "rebuild/guest/isolation"), { recursive: true });
		mkdirSync(join(dir, "rebuild/captures/guest"), { recursive: true });
		const record = (role: string) =>
			JSON.stringify({
				...hostOff,
				capture: {
					host: "guest",
					isolation_record: `rebuild/guest/isolation/${role}.json`,
				},
			});
		writeFileSync(
			join(dir, "rebuild/guest/isolation/candidate.json"),
			JSON.stringify({ judgment: { domain: "not-isolated" } }),
		);
		writeFileSync(
			join(dir, "rebuild/guest/isolation/reference.json"),
			JSON.stringify({ judgment: { domain: "isolated" } }),
		);
		writeFileSync(
			join(dir, "rebuild/captures/guest/c.json"),
			record("candidate"),
		);
		writeFileSync(
			join(dir, "rebuild/captures/guest/r.json"),
			record("reference"),
		);
		writeFileSync(
			join(dir, "rebuild/captures/h.json"),
			JSON.stringify(hostOff),
		);
		expect(
			loadRuntimeCapture(dir, "rebuild/captures/guest/c.json").guest_isolation,
		).toEqual({ domain: "not-isolated" });
		expect(
			loadRuntimeCapture(dir, "rebuild/captures/guest/r.json").guest_isolation,
		).toEqual({ domain: "isolated" });
		expect(
			loadRuntimeCapture(dir, "rebuild/captures/h.json").guest_isolation,
		).toBeUndefined();
	});

	test("the committed isolation records judge the domain not isolated", () => {
		for (const role of ["reference", "candidate"]) {
			const iso = JSON.parse(
				readFileSync(
					join(root, `rebuild/guest/isolation/${role}.json`),
					"utf8",
				),
			) as { judgment: { domain: string } };
			expect(iso.judgment.domain).toBe("not-isolated");
		}
	});

	test("the row judge loads its captures through the loader", () => {
		const src = readFileSync(
			join(root, "scripts/rebuild/13-runtime-capture-rows.ts"),
			"utf8",
		);
		expect(src).toContain("loadRuntimeCapture(");
		expect(src).not.toContain("JSON.parse(text) as RuntimeCapture");
	});

	test("the release domain's facts come from the runner's markers", () => {
		expect(
			releaseDomainOf({
				"rc-tools": {
					release_domain_before: "absent",
					release_domain_before_bytes: "none",
					release_domain_before_keys: "",
				},
				"rc-logs": {
					release_domain_after: "present",
					release_domain_after_bytes: "42",
					release_domain_after_keys: "A,NSWindow Frame x",
				},
			}),
		).toEqual({
			before: { state: "absent", bytes: null, keys: [] },
			after: { state: "present", bytes: 42, keys: ["A", "NSWindow Frame x"] },
		});
		expect(releaseDomainOf({ "rc-tools": {} })).toEqual({
			before: { state: null, bytes: null, keys: null },
			after: { state: null, bytes: null, keys: null },
		});
	});

	test("the guest record keeps the changed path list", () => {
		const out = withChangedPaths(
			{ operator_state: { changed_paths: 1, unchanged: false } },
			[RELEASE_DOMAIN_PLIST],
		);
		expect(out.operator_state).toEqual({
			changed: [RELEASE_DOMAIN_PLIST],
			changed_paths: 1,
			unchanged: false,
		});
	});

	test("the guest commit and the runner write those facts", () => {
		const harness = readFileSync(
			join(root, "scripts/rebuild/04-capture-runtime.ts"),
			"utf8",
		);
		const commit = harness.slice(
			harness.indexOf("function commitGuestCapture("),
			harness.indexOf("function checkModes("),
		);
		expect(commit).toContain("withChangedPaths(record, changed)");
		const runner = readFileSync(
			join(root, "scripts/rebuild/102-guest-runtime-capture.ts"),
			"utf8",
		);
		expect(runner).toContain("release_domain: releaseDomainOf(seen)");
	});
});

describe("the provisional mark follows the cause", () => {
	const EXPLAINED = {
		cause: DOCK_TILE_RELEASE_DOMAIN,
		problems: [...GUEST_RUN_GUARD_LINES],
	};

	test("the run guard's two lines name the release plist", () => {
		expect(GUEST_RUN_GUARD_LINES).toEqual([
			`operator state changed: ${RELEASE_DOMAIN_PLIST}`,
			`run guard: operator root changed: $HOME/${RELEASE_DOMAIN_PLIST}`,
		]);
	});

	test("drops the mark when the cause explains every run problem and the clone was deleted", () => {
		expect(guestMark(guestRecord())).toEqual({
			provisional: false,
			explained_by: EXPLAINED,
		});
	});

	test("a run with no problem and a deleted clone carries no mark and names no cause", () => {
		expect(guestMark(guestRecord({ problems: [] }))).toEqual({
			provisional: false,
			explained_by: null,
		});
	});

	test("keeps the mark for any unexplained problem", () => {
		for (const r of [
			guestRecord({
				problems: [...GUEST_RUN_GUARD_LINES, "the probe did not finish"],
			}),
			guestRecord({ problems: ["operator state changed: .zshrc"] }),
			guestRecord({
				after: { state: "present", bytes: 70, keys: ["NSWindow Frame x"] },
			}),
			guestRecord({ isolation: "isolated" }),
			guestRecord({ changed: [RELEASE_DOMAIN_PLIST, ".zshrc"] }),
		]) {
			expect(guestMark(r)).toEqual({ provisional: true, explained_by: null });
		}
	});

	test("keeps the mark when the clone was not deleted or its cleanup is missing", () => {
		for (const r of [
			guestRecord({ deleted: false }),
			guestRecord({ deleted: undefined }),
			guestRecord({ problems: [], deleted: false }),
		]) {
			expect(guestMark(r).provisional).toBe(true);
		}
	});

	test("the record gets the mark from its own facts and the named isolation record", () => {
		const dir = mkdtempSync(join(tmpdir(), "mark-290-"));
		mkdirSync(join(dir, "rebuild/guest/isolation"), { recursive: true });
		const { guest_isolation: _drop, ...record } =
			guestRecord() as unknown as Record<string, unknown>;
		const write = (domain: string) =>
			writeFileSync(
				join(dir, "rebuild/guest/isolation/candidate.json"),
				JSON.stringify({ judgment: { domain } }),
			);
		write("not-isolated");
		const marked = withGuestMark(record, dir);
		const capture = marked.capture as Record<string, unknown>;
		expect(capture.provisional).toBe(false);
		expect(capture.explained_by).toEqual(EXPLAINED);
		expect(capture.run_problems).toEqual([...GUEST_RUN_GUARD_LINES]);
		expect("guest_isolation" in marked).toBe(false);
		write("isolated");
		const kept = withGuestMark(marked, dir).capture as Record<string, unknown>;
		expect(kept.provisional).toBe(true);
		expect("explained_by" in kept).toBe(false);
	});

	test("102 marks each record when it writes it, re-marks with --mark, and --check refuses a mark its facts do not give", () => {
		const runner = readFileSync(
			join(root, "scripts/rebuild/102-guest-runtime-capture.ts"),
			"utf8",
		);
		expect(
			runner.match(/withGuestMark\(/g)?.length ?? 0,
		).toBeGreaterThanOrEqual(3);
		expect(runner).toContain('process.argv.includes("--mark")');
		const readme = readFileSync(
			join(root, "scripts/00-scripts-readme.md"),
			"utf8",
		);
		expect(readme).toContain("rebuild/102-guest-runtime-capture.ts --mark");
	});
});
