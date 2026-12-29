// Which guest record each runtime row reads, and the notes and references the
// row generator writes.

import { describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	judgedRows,
	reconcileRow,
} from "../scripts/rebuild/13-runtime-capture-rows";
import { withFactsDigest } from "../scripts/rebuild/lib/capture-digest";
import {
	CAPTURE_FILES,
	PROVISIONAL_NOTE_GUEST,
	RUNTIME_CAPTURE_APPLY_SLICE_NOTES,
	RUNTIME_CAPTURE_JUDGES,
} from "../scripts/rebuild/lib/runtime-capture-judges";

const root = join(import.meta.dir, "..");
const GUEST_OFF = "rebuild/captures/guest/candidate-runtime.json";

describe("the rows and their records", () => {
	test("a row passes exactly when its committed record satisfies its judge", () => {
		const status = new Map(
			["entry-identity", "entry-sessions", "entry-shell-cli"].flatMap((set) =>
				readFileSync(join(root, `rebuild/rows/${set}.jsonl`), "utf8")
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line) as { id: string; status: string })
					.map((row) => [row.id, row.status] as const),
			),
		);
		for (const { id, findings, provisional } of judgedRows(root)) {
			expect(provisional).toBe(false);
			expect(`${id}: ${status.get(id)} ${findings.join("; ")}`).toBe(
				findings.length === 0
					? `${id}: pass `
					: `${id}: pending ${findings.join("; ")}`,
			);
		}
	});
});

describe("a record that is not the candidate's", () => {
	const SIGNED = "rebuild/build/candidate/signed.json";
	const BASH = "rebuild/captures/guest/candidate-runtime-bash.json";
	const ids = Object.keys(RUNTIME_CAPTURE_JUDGES).sort();

	/** The findings of each row, over a copy of the records that `change` edits; a row judged twice fails. */
	function judged(change?: (root: string) => void): Map<string, string[]> {
		const copy = mkdtempSync(join(tmpdir(), "yen-291-"));
		try {
			for (const path of [...CAPTURE_FILES, SIGNED])
				cpSync(join(root, path), join(copy, path), { recursive: true });
			change?.(copy);
			const rows = judgedRows(copy);
			expect(rows.map((j) => j.id).sort()).toEqual(ids);
			return new Map(rows.map((j) => [j.id, j.findings]));
		} finally {
			rmSync(copy, { recursive: true, force: true });
		}
	}
	test("the kept records judge every row, and find nothing", () => {
		expect([...judged().values()].flat()).toEqual([]);
	});

	test("a record that is not there fails its rows, and no row is left out", () => {
		const kept = judged((copy) => rmSync(join(copy, BASH)));
		expect(kept.get("ECA-shell-entry-bash")).toEqual([
			`${BASH} does not exist`,
		]);
	});

	test("a record of another build fails its rows", () => {
		const kept = judged((copy) => {
			const signed = JSON.parse(readFileSync(join(copy, SIGNED), "utf8"));
			signed.source.commit = "f".repeat(40);
			writeFileSync(join(copy, SIGNED), JSON.stringify(signed));
		});
		for (const id of ids)
			expect(kept.get(id)?.join()).toMatch(
				/the copy carries commit \w{7}, not fffffff$/,
			);
	});
});

describe("checking the three guest captures offline", () => {
	const bash = "rebuild/captures/guest/candidate-runtime-bash.json";
	const signed = "rebuild/build/candidate/signed.json";

	function check(change?: (root: string) => void) {
		const copy = mkdtempSync(join(tmpdir(), "yen-guest-records-"));
		try {
			for (const file of [
				"scripts/lib",
				"scripts/rebuild",
				...CAPTURE_FILES,
				signed,
			])
				cpSync(join(root, file), join(copy, file), { recursive: true });
			change?.(copy);
			const result = Bun.spawnSync(
				[
					process.execPath,
					"--no-env-file",
					"scripts/rebuild/102-guest-runtime-capture.ts",
					"--check",
				],
				{ cwd: copy },
			);
			return {
				exit: result.exitCode,
				output: result.stdout.toString(),
				error: result.stderr.toString(),
				rows: judgedRows(copy).filter((row) => row.evidencePath === bash),
			};
		} finally {
			rmSync(copy, { recursive: true, force: true });
		}
	}

	test("all three records match", () => {
		const result = check();
		expect(result.exit).toBe(0);
		expect(result.output).toContain("records=3 findings=0");
	});

	test("a signed build cannot inherit the previous build's captures", () => {
		const result = check((dir) => {
			const path = join(dir, signed);
			const record = JSON.parse(readFileSync(path, "utf8"));
			record.source.commit = "f".repeat(40);
			writeFileSync(path, JSON.stringify(record));
		});
		expect(result.exit).toBe(1);
		for (const path of CAPTURE_FILES)
			expect(result.error).toContain(path.split("/").at(-1) as string);
	});

	test("the Bash capture is required even though only zsh sends query replies", () => {
		const result = check((dir) => rmSync(join(dir, bash)));
		expect(result.exit).toBe(1);
		expect(result.error).toContain("candidate-runtime-bash.json");
	});

	type Trial = {
		cleanup: { yenverify_left: number };
		copy: { source: { yen_commit: string; manifest_sha256: string } };
		guest: {
			copy: { commit: string; exe_sha256: string };
			clone: string;
			cleanup: { deleted: boolean };
			steps: { name: string; markers: Record<string, string> }[];
		};
		fixture: { entry_shell: string; persistent_sessions: string };
		capture: { provisional: boolean; run_problems: string[] };
	};

	function markers(r: Trial, name: string) {
		const step = r.guest.steps.find((s) => s.name === name);
		if (!step) throw new Error(`missing ${name} step in fixture`);
		return step.markers;
	}

	function edit(dir: string, file: string, change: (record: Trial) => void) {
		const path = join(dir, file);
		const record = JSON.parse(readFileSync(path, "utf8"));
		change(record);
		writeFileSync(path, JSON.stringify(withFactsDigest(record)));
	}

	function stamp(record: Trial, commit: string) {
		record.copy.source.yen_commit = commit;
		record.guest.copy.commit = commit;
		markers(record, "rc-app").verify_commit = commit;
	}

	test("a longer unambiguous bundle stamp can name the signed commit", () => {
		const result = check((dir) => {
			const commit = JSON.parse(readFileSync(join(dir, signed), "utf8")).source
				.commit;
			for (const file of CAPTURE_FILES)
				edit(dir, file, (r) => stamp(r, commit.slice(0, 12)));
		});
		expect(result.error).toBe("");
		expect(result.exit).toBe(0);
		expect(result.rows.flatMap((row) => row.findings)).toEqual([]);
	});

	test("a row cannot use an edited capture with a stale digest", () => {
		const result = check((dir) => {
			const path = join(dir, bash);
			const record = JSON.parse(readFileSync(path, "utf8"));
			record.facts_sha256 = "0".repeat(64);
			writeFileSync(path, JSON.stringify(record));
		});
		expect(result.exit).toBe(1);
		expect(result.error).toContain("facts_sha256 differs");
		expect(result.rows.length).toBeGreaterThan(0);
		for (const row of result.rows)
			expect(row.findings.length).toBeGreaterThan(0);
	});

	const edits: Record<string, (r: Trial) => void> = {
		"source commit": (r) => {
			r.copy.source.yen_commit = "abcdef0";
		},
		"guest commit": (r) => {
			r.guest.copy.commit = "abcdef0";
		},
		"short stamp": (r) => stamp(r, r.guest.copy.commit.slice(0, 6)),
		"malformed stamp": (r) => stamp(r, `${r.guest.copy.commit}!`),
		"undeleted guest": (r) => {
			r.guest.cleanup.deleted = false;
		},
		"provisional result": (r) => {
			r.capture.provisional = true;
		},
		"reported problem": (r) => {
			r.capture.run_problems = ["capture interrupted"];
			r.capture.provisional = true;
		},
		"wrong shell": (r) => {
			r.fixture.entry_shell = "zsh: login";
		},
		"wrong session mode": (r) => {
			r.fixture.persistent_sessions = "on: enabled";
		},
		"wrong clone": (r) => {
			r.guest.clone = "rc-off";
		},
		"wrong manifest": (r) => {
			r.copy.source.manifest_sha256 = "a".repeat(64);
		},
		"different executable": (r) => {
			r.guest.copy.exe_sha256 = "a".repeat(64);
			markers(r, "rc-app").verify_exe_sha256 = r.guest.copy.exe_sha256;
		},
		"existing guest state": (r) => {
			markers(r, "rc-tools").yen_before = "present";
		},
		"surviving verification process": (r) => {
			markers(r, "rc-logs").yenverify_left = "1";
		},
		"contradictory cleanup summary": (r) => {
			r.cleanup.yenverify_left = 1;
		},
		"repeated app step": (r) => {
			r.guest.steps.push({ name: "rc-app", markers: markers(r, "rc-app") });
		},
		"failed step": (r) => {
			markers(r, "rc-capture").capture_exit = "1";
		},
		"wrong app": (r) => {
			markers(r, "rc-app").verify_id = "example.other";
		},
		"missing step": (r) => {
			r.guest.steps = r.guest.steps.filter((s) => s.name !== "rc-capture");
		},
	};
	for (const [problem, alter] of Object.entries(edits)) {
		test(`rejects a correctly hashed capture with a mismatch in its facts (${problem})`, () => {
			const result = check((dir) => edit(dir, bash, alter));
			expect(result.exit).toBe(1);
			expect(result.error).toContain("candidate-runtime-bash.json");
			expect(result.error).not.toContain("facts_sha256 differs");
			expect(result.rows.length).toBeGreaterThan(0);
			for (const row of result.rows)
				expect(row.findings.length).toBeGreaterThan(0);
		});
	}
});

describe("a judged row", () => {
	const SLICE = RUNTIME_CAPTURE_APPLY_SLICE_NOTES["ECA-reload"] as string;
	const pending = (over: Record<string, unknown> = {}) => ({
		id: "ECA-reload",
		status: "pending",
		evidence: "executed",
		check: "signed-app",
		candidate_evidence: GUEST_OFF,
		reference_evidence: null,
		notes: `Own note. ${SLICE} ${PROVISIONAL_NOTE_GUEST}`,
		...over,
	});
	const clean = {
		id: "ECA-reload",
		findings: [],
		evidencePath: GUEST_OFF,
		provisional: false,
	};

	test("cites the guest record, with no provisional note and its method note once", () => {
		const next = reconcileRow(pending(), clean);
		expect(next?.status).toBe("pass");
		expect(next?.candidate_evidence).toBe(GUEST_OFF);
		const notes = String(next?.notes);
		expect(notes).not.toContain("Provisional:");
		expect(notes.split(SLICE).length - 1).toBe(1);
		expect(notes.startsWith("Own note.")).toBe(true);
		expect(next && reconcileRow(next, clean)).toBeNull();
	});

	test("drops the reason it was pending, also from a row that passed with it", () => {
		const failed = reconcileRow(
			{ ...pending(), status: "pass" },
			{ ...clean, findings: ["operator state changed (1 paths)"] },
		) as ReturnType<typeof pending>;
		expect(failed.notes).toStartWith("Pending: ");
		for (const status of ["pending", "pass"]) {
			const next = reconcileRow({ ...failed, status }, clean);
			expect(next).toMatchObject({ status: "pass", notes: SLICE });
			expect(next && reconcileRow(next, clean)).toBeNull();
		}
	});

	test("keeps a reference of its own", () => {
		const next = reconcileRow(
			pending({ reference_evidence: "tests/194-rebuild-entry-points.test.ts" }),
			clean,
		);
		expect(next?.reference_evidence).toBe(
			"tests/194-rebuild-entry-points.test.ts",
		);
	});

	test("carries the guest note while its record's mark is true", () => {
		const next = reconcileRow(pending(), { ...clean, provisional: true });
		expect(String(next?.notes)).toContain(PROVISIONAL_NOTE_GUEST);
		const cleared = next && reconcileRow(next, clean);
		expect(String(cleared?.notes)).not.toContain("Provisional:");
	});
});
