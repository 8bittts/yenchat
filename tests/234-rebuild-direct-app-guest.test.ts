// The direct pane app's guest run (`_docs/16-rebuild.md` → Direct pane app):
// each rule `79-direct-guest.ts --check` applies to the committed record,
// proved on a fixture that breaks it, the rows it derives, and offline scans
// of the guest scripts. No guest, no network.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	machinePrivacyContext,
} from "../scripts/lib/rebuild-data";
import { privateTokenFindings } from "../scripts/rebuild/17-guest-evaluation";
import {
	appStartHalves,
	BUILD_RECEIPT,
	type BuildReceipt,
	claimRows,
	GUEST_RECORD,
	type GuestRecord,
	guestFindings,
	NEGATIVE_HEADER_VERSION,
	ROWS_FILE,
	STEP_NAMES,
	VERSION_MISMATCH_EXIT,
} from "../scripts/rebuild/lib/direct-app";
import {
	installScript,
	mismatchScript,
	selfTestScript,
} from "../scripts/rebuild/lib/direct-app-guest";
import { readInputs } from "../scripts/rebuild/lib/vt-pane-run";

const ROOT = join(import.meta.dir, "..");
const inputs = readInputs(ROOT);
const APP_ARCHIVE_SHA = "a".repeat(64);
const APP_EXE_SHA = "c".repeat(64);
const MISMATCH_ARCHIVE_SHA = "d".repeat(64);
const MISMATCH_EXE_SHA = "e".repeat(64);

function receipt(): BuildReceipt {
	return {
		app: {
			archive: { name: "yen-direct-app.tgz", sha256: APP_ARCHIVE_SHA },
			bundle_id: "com.yenchat.yendirect",
			executable: "Contents/MacOS/YenDirect",
			files: [
				{
					path: "Contents/MacOS/YenDirect",
					sha256: APP_EXE_SHA,
					size: 1,
					macho_archs: ["arm64"],
				},
			],
			header_version: inputs.version,
			signature: "adhoc",
		},
		artifact: {
			header_version: inputs.version,
			sha256sums_sha256: inputs.sha256sums_sha256,
			version: inputs.version,
			xcframework: inputs.xcframework.name,
			xcframework_sha256: inputs.xcframework.sha256,
		},
		checks: {
			engine_files: 1,
			frameworks: [],
			linked_engines: {
				families: { "Contents/MacOS/YenDirect": ["release-static"] },
				files: 1,
				mode: "direct",
				problems: [],
			},
			non_arm64: [],
			paths: { rules: {}, findings: [] },
		},
		negative: {
			archive: {
				name: "yen-direct-mismatch.tgz",
				sha256: MISMATCH_ARCHIVE_SHA,
			},
			executable_sha256: MISMATCH_EXE_SHA,
			header_version: NEGATIVE_HEADER_VERSION,
		},
		sources: { "yen-vt": "a".repeat(64), "yen-direct": "b".repeat(64) },
		unregister: { remaining: 0, unregistered: 0 },
	};
}

const ROUTED_FACTS: Record<string, Record<string, unknown>> = {
	window: { visible: true, key: true, app_active: true },
	"typed-command": { key_events_through_window: 0 },
	selection: { route: "window" },
	teardown: { pane_errors: 0 },
};

function record(): GuestRecord {
	return {
		app: {
			archive_sha256: APP_ARCHIVE_SHA,
			executable_sha256: APP_EXE_SHA,
			installed: {
				bundle_id: "com.yenchat.yendirect",
				codesign: "verified",
				gatekeeper: "rejected",
				quarantine: "0",
				signature: "adhoc",
			},
		},
		negative: {
			archive_sha256: MISMATCH_ARCHIVE_SHA,
			executable_sha256: MISMATCH_EXE_SHA,
			exit: VERSION_MISMATCH_EXIT,
			header: NEGATIVE_HEADER_VERSION,
			linked: inputs.version,
			open_exit: "0",
			open_header: NEGATIVE_HEADER_VERSION,
			open_linked: inputs.version,
			open_returned: true,
			processes_after: 0,
			report_written: false,
			windows: 0,
			windows_listed: 5,
		},
		self_test: {
			app_ended: true,
			app_pid_recorded: true,
			app_processes_after: 0,
			app_window_owner: "YenDirect",
			app_windows_at_sample: 1,
			crash_reports: 0,
			report: {
				app: "yen-direct",
				library: { header: inputs.version, linked: inputs.version },
				pass: true,
				steps: STEP_NAMES.map((name) => ({
					name,
					pass: true,
					facts: ROUTED_FACTS[name] ?? {},
				})),
			},
			window_marker: true,
			windows_listed: 6,
			zshrc_present_before: false,
		},
		cleanup: { deleted: true },
	};
}

function broken(edit: (g: GuestRecord, r: BuildReceipt) => void): string[] {
	const g = record();
	const r = receipt();
	edit(g, r);
	return guestFindings(g, r, inputs);
}

describe("guest record rules", () => {
	test("a record of the receipt's bundles that passes every step has no finding", () => {
		expect(guestFindings(record(), receipt(), inputs)).toEqual([]);
	});

	test("a receipt of another pin fails", () => {
		expect(
			broken((_g, r) => {
				r.artifact.version = "1.0.1";
			}),
		).toContain(
			"the build receipt is of another pin than yen-vt/vt-inputs.json",
		);
	});

	test("an app digest that differs from the build receipt fails", () => {
		const reason =
			"the app digest differs between the build receipt and the guest";
		expect(
			broken((g) => {
				g.app.archive_sha256 = "f".repeat(64);
			}),
		).toContain(reason);
		expect(
			broken((g) => {
				g.app.executable_sha256 = "f".repeat(64);
			}),
		).toContain(reason);
	});

	test("a negative control digest that differs from the build receipt fails", () => {
		expect(
			broken((g) => {
				g.negative.executable_sha256 = "f".repeat(64);
			}),
		).toContain(
			"the negative control digest differs between the build receipt and the guest",
		);
	});

	test("a negative control that started fails", () => {
		const reason = "the negative control started";
		expect(
			broken((g) => {
				g.negative.windows = 1;
			}),
		).toContain(reason);
		expect(
			broken((g) => {
				g.negative.processes_after = 1;
			}),
		).toContain(reason);
		expect(
			broken((g) => {
				g.negative.report_written = true;
			}),
		).toContain(reason);
		expect(
			broken((g) => {
				g.negative.exit = 0;
			}),
		).toContain(`the negative control exited 0, not ${VERSION_MISMATCH_EXIT}`);
	});

	test("a negative control without the refusal line fails", () => {
		expect(
			broken((g) => {
				g.negative.header = "";
			}),
		).toContain("the negative control printed no refusal naming both versions");
		expect(
			broken((g) => {
				g.negative.open_linked = "";
			}),
		).toContain(
			"the negative control's launch through open printed no refusal",
		);
	});

	test("a missing or failed self-test step fails", () => {
		expect(
			broken((g) => {
				(g.self_test.report as { steps: unknown[] }).steps =
					g.self_test.report?.steps.filter(
						(s) => s.name !== "paste",
					) as unknown[];
			}),
		).toContain("self-test step paste is missing");
		expect(
			broken((g) => {
				const s = g.self_test.report?.steps.find((x) => x.name === "selection");
				if (s) s.pass = false;
			}),
		).toContain("self-test step selection did not pass");
		expect(
			broken((g) => {
				g.self_test.report?.steps.push({
					name: "extra",
					pass: true,
					facts: {},
				});
			}),
		).toContain("unknown self-test step extra");
	});

	test("no report, a failing report or another library version fails", () => {
		expect(
			broken((g) => {
				g.self_test.report = null;
			}),
		).toContain("the self-test wrote no report");
		expect(
			broken((g) => {
				if (g.self_test.report) g.self_test.report.pass = false;
			}),
		).toContain("the self-test report does not pass");
		expect(
			broken((g) => {
				if (g.self_test.report) g.self_test.report.library.linked = "1.0.1";
			}),
		).toContain("the self-test ran another library version than the pin");
	});

	test("a window list without the app's window, or a clone left behind, fails", () => {
		expect(
			broken((g) => {
				g.self_test.app_windows_at_sample = 0;
			}),
		).toContain("the window list showed no window of the app");
		expect(
			broken((g) => {
				g.cleanup.deleted = false;
			}),
		).toContain("the guest clone was not deleted");
	});
});

describe("guest record rules, one field at a time", () => {
	function step(g: GuestRecord, name: string) {
		const s = g.self_test.report?.steps.find((x) => x.name === name);
		if (!s) throw new Error(`no step ${name}`);
		return s;
	}

	test("a direct refusal that names another linked version fails", () => {
		expect(
			broken((g) => {
				g.negative.linked = "1.0.1";
			}),
		).toEqual(["the negative control printed no refusal naming both versions"]);
	});

	test("a refusal through open that names another header fails", () => {
		expect(
			broken((g) => {
				g.negative.open_header = "";
			}),
		).toEqual([
			"the negative control's launch through open printed no refusal",
		]);
	});

	test("a report whose header is another version fails", () => {
		expect(
			broken((g) => {
				if (g.self_test.report) g.self_test.report.library.header = "1.0.1";
			}),
		).toEqual(["the self-test ran another library version than the pin"]);
	});

	test("a step reported twice fails", () => {
		expect(
			broken((g) => {
				g.self_test.report?.steps.push({ ...step(g, "paste") });
			}),
		).toEqual(["self-test step paste is missing"]);
	});

	test("a negative control archive that differs from the receipt fails", () => {
		expect(
			broken((g) => {
				g.negative.archive_sha256 = "f".repeat(64);
			}),
		).toEqual([
			"the negative control digest differs between the build receipt and the guest",
		]);
	});

	test("a run that recorded no pid of the app fails", () => {
		expect(
			broken((g) => {
				g.self_test.app_pid_recorded = false;
			}),
		).toEqual(["the window list showed no window of the app"]);
	});

	test("the match half needs equal versions in the report", () => {
		const g = record();
		if (g.self_test.report) g.self_test.report.library.header = "1.0.3";
		expect(appStartHalves(g)).toEqual({
			match_started: false,
			mismatch_refused: true,
		});
	});

	test("the mismatch half needs no window, no report and two different versions", () => {
		const edits: ((g: GuestRecord) => void)[] = [
			(g) => {
				g.negative.windows = 1;
			},
			(g) => {
				g.negative.report_written = true;
			},
			(g) => {
				g.negative.header = g.negative.linked;
			},
			(g) => {
				g.negative.header = "";
			},
		];
		for (const edit of edits) {
			const g = record();
			edit(g);
			expect(appStartHalves(g)).toEqual({
				match_started: true,
				mismatch_refused: false,
			});
		}
	});

	test("the routing row needs each of its four facts", () => {
		const edits: ((g: GuestRecord) => void)[] = [
			(g) => {
				step(g, "window").facts = {
					visible: true,
					key: false,
					app_active: true,
				};
			},
			(g) => {
				step(g, "window").facts = {
					visible: true,
					key: true,
					app_active: false,
				};
			},
			(g) => {
				step(g, "typed-command").facts = { key_events_through_window: 2 };
			},
			(g) => {
				step(g, "selection").facts = { route: "view" };
			},
		];
		for (const edit of edits) {
			const g = record();
			edit(g);
			const row = claimRows(receipt(), g).find(
				(r) => r.id === "VDA-guest.active-routing",
			);
			expect(row?.state).toBe("not-observed");
		}
	});

	test("each build row reads its own check", () => {
		const cases: [string, (r: BuildReceipt) => void][] = [
			[
				"VDA-build.direct-engine",
				(r) => {
					r.checks.linked_engines.problems = ["x: a second engine"];
				},
			],
			[
				"VDA-build.direct-engine",
				(r) => {
					r.checks.engine_files = 2;
				},
			],
			[
				"VDA-build.no-framework",
				(r) => {
					r.checks.frameworks = ["Contents/Frameworks/Other.framework"];
				},
			],
			[
				"VDA-build.arm64",
				(r) => {
					r.checks.non_arm64 = ["Contents/MacOS/Helper"];
				},
			],
			[
				"VDA-build.arm64",
				(r) => {
					for (const f of r.app.files) f.macho_archs = null;
				},
			],
			[
				"VDA-build.no-local-path",
				(r) => {
					r.checks.paths.findings = ["Contents/MacOS/YenDirect: work folder"];
				},
			],
		];
		for (const [id, edit] of cases) {
			const r = receipt();
			edit(r);
			const rows = claimRows(r, record());
			expect(rows.find((row) => row.id === id)?.state).toBe("not-observed");
			expect(rows.filter((row) => row.state === "not-observed").length).toBe(1);
		}
	});
});

describe("what the guest saw of the installed app and of its end", () => {
	test("an installed bundle that is not the receipt's signed bundle fails", () => {
		const reason =
			"the installed bundle is not the ad hoc signed bundle of the receipt";
		const edits: ((g: GuestRecord) => void)[] = [
			(g) => {
				g.app.installed.bundle_id = "com.example.other";
			},
			(g) => {
				g.app.installed.codesign = "failed";
			},
			(g) => {
				g.app.installed.signature = "other";
			},
			(g) => {
				g.app.installed = {};
			},
		];
		for (const edit of edits) expect(broken(edit)).toEqual([reason]);
	});

	test("an app that did not end by itself, or left a process, fails", () => {
		const reason = "the app did not end after its self-test";
		expect(
			broken((g) => {
				g.self_test.app_ended = false;
			}),
		).toEqual([reason]);
		expect(
			broken((g) => {
				g.self_test.app_processes_after = 1;
			}),
		).toEqual([reason]);
	});

	test("a crash report of the app in the guest fails", () => {
		expect(
			broken((g) => {
				g.self_test.crash_reports = 1;
			}),
		).toEqual(["the guest holds a crash report of the app"]);
		// A count the guest could not read is not zero.
		expect(
			broken((g) => {
				g.self_test.crash_reports = -1;
			}),
		).toEqual(["the guest holds a crash report of the app"]);
	});

	test("a pane error during the self-test fails, and so does a report that names no count", () => {
		const reason = "the pane reported an error during the self-test";
		expect(
			broken((g) => {
				const s = g.self_test.report?.steps.find((x) => x.name === "teardown");
				if (s) s.facts = { pane_errors: 2 };
			}),
		).toEqual([reason]);
		expect(
			broken((g) => {
				const s = g.self_test.report?.steps.find((x) => x.name === "teardown");
				if (s) s.facts = {};
			}),
		).toEqual([reason]);
	});

	test("a run with no report names the missing report once, not a pane error", () => {
		expect(
			broken((g) => {
				g.self_test.report = null;
			}),
		).toEqual(["the self-test wrote no report"]);
	});
});

describe("app-start halves and rows", () => {
	test("both halves hold on a passing record", () => {
		expect(appStartHalves(record())).toEqual({
			match_started: true,
			mismatch_refused: true,
		});
	});

	test("a negative control that started breaks the mismatch half only", () => {
		const g = record();
		g.negative.exit = 0;
		expect(appStartHalves(g)).toEqual({
			match_started: true,
			mismatch_refused: false,
		});
	});

	test("a window that was not visible breaks the match half only", () => {
		const g = record();
		const s = g.self_test.report?.steps.find((x) => x.name === "window");
		if (s) s.facts = { visible: false };
		expect(appStartHalves(g)).toEqual({
			match_started: false,
			mismatch_refused: true,
		});
	});

	test("one row per claim; the person row stays needs-person", () => {
		const rows = claimRows(receipt(), record());
		const ids = rows.map((r) => r.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const name of STEP_NAMES)
			expect(ids).toContain(`VDA-self-test.${name}`);
		const person = rows.find((r) => r.id === "VDA-person.window-seen");
		expect(person?.state).toBe("needs-person");
		expect(person?.evidence).toBe("unverified");
		expect(
			rows
				.filter((r) => r.id !== "VDA-person.window-seen")
				.every((r) => r.state === "observed"),
		).toBe(true);
	});

	test("a failed step's row is not observed", () => {
		const g = record();
		const s = g.self_test.report?.steps.find((x) => x.name === "bitmap");
		if (s) s.pass = false;
		const row = claimRows(receipt(), g).find(
			(r) => r.id === "VDA-self-test.bitmap",
		);
		expect(row?.state).toBe("not-observed");
	});

	test("a window that was never key leaves the routing row not observed while the steps pass", () => {
		const g = record();
		const w = g.self_test.report?.steps.find((x) => x.name === "window");
		if (w) w.facts = { visible: true, key: false, app_active: false };
		const sel = g.self_test.report?.steps.find((x) => x.name === "selection");
		if (sel) sel.facts = { route: "view" };
		expect(guestFindings(g, receipt(), inputs)).toEqual([]);
		const rows = claimRows(receipt(), g);
		expect(rows.find((r) => r.id === "VDA-guest.active-routing")?.state).toBe(
			"not-observed",
		);
		expect(rows.find((r) => r.id === "VDA-self-test.selection")?.state).toBe(
			"observed",
		);
	});

	test("a guest user or host name in a record is refused", () => {
		const text = JSON.stringify({ owner: "guestuser-xyz" });
		const findings = privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid: ["guestuser-xyz"],
		});
		expect(findings.map((f) => f.problem)).toContain("forbidden name");
	});
});

describe("guest scripts", () => {
	const scripts = [
		installScript("a".repeat(64), "b".repeat(64)),
		mismatchScript(),
		selfTestScript(),
	].join("\n");

	test("change no Gatekeeper, SIP or TCC setting and use no sudo or system pasteboard", () => {
		expect(scripts).not.toMatch(
			/\bsudo\b|spctl --(master|add|enable|disable)|csrutil|tccutil|sqlite3 .*(insert|update|delete)|pbcopy|pbpaste|cliclick|key code|keystroke/i,
		);
	});

	test("refuse an archive digest that is not hex", () => {
		expect(() => installScript("not-a-digest", "b".repeat(64))).toThrow(
			"bad archive digest",
		);
	});

	test("the negative control runs directly and through open, and checks the window list", () => {
		const m = mismatchScript();
		expect(m).toContain("direct_exit=$rc");
		expect(m).toContain("open -W -n -a");
		expect(m).toContain("mismatch_windows=");
		expect(m).toContain("mismatch_report=");
	});

	test("the install checks both archive digests and refuses an app that is already there", () => {
		const i = installScript("a".repeat(64), "b".repeat(64));
		expect(i).toContain(
			`test "$(shasum -a 256 "/Users/Shared/yen-run/app.tgz" | cut -d' ' -f1)" = "${"a".repeat(64)}"`,
		);
		expect(i).toContain(
			`test "$(shasum -a 256 "/Users/Shared/yen-run/mismatch.tgz" | cut -d' ' -f1)" = "${"b".repeat(64)}"`,
		);
		expect(i).toContain('test ! -e "/Applications/YenDirect.app"');
		expect(i.indexOf("test ! -e")).toBeLessThan(i.indexOf("ditto "));
	});

	test("the negative control's windows and processes, and the app's crash reports, are counted in the guest", () => {
		const m = mismatchScript();
		expect(m).toContain("mismatch_windows=$(grep -c ");
		expect(m).toContain("mismatch_processes=$(pgrep -x YenDirect | wc -l");
		expect(selfTestScript()).toContain(
			"crash_reports=$(find \"$HOME/Library/Logs/DiagnosticReports\" -type f -iname 'YenDirect*'",
		);
	});

	test("the self-test launches through open and samples the window list before the acknowledgment", () => {
		const s = selfTestScript();
		expect(s).toContain(
			'open -a "/Applications/YenDirect.app" --args --self-test',
		);
		expect(s.indexOf("app_windows=")).toBeGreaterThan(0);
		const ack = s.indexOf(': > "/Users/Shared/yen-run/report.json.ack"');
		expect(ack).toBeGreaterThan(0);
		expect(s.indexOf("app_windows=")).toBeLessThan(ack);
	});
});

describe("the committed record", () => {
	const path = join(ROOT, GUEST_RECORD);

	test("exists, passes every rule and matches the committed rows", () => {
		expect(existsSync(path)).toBe(true);
		const g = JSON.parse(readFileSync(path, "utf8")) as GuestRecord;
		const r = JSON.parse(
			readFileSync(join(ROOT, BUILD_RECEIPT), "utf8"),
		) as BuildReceipt;
		expect(guestFindings(g, r, inputs)).toEqual([]);
		expect(readFileSync(join(ROOT, ROWS_FILE), "utf8")).toBe(
			canonicalJsonl(claimRows(r, g)),
		);
	});
});
