import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Row, sha256 } from "../scripts/lib/rebuild-data";
import {
	ISO_RECORD,
	ISO_ROWS,
	type IsoData,
	isolate,
	readIsoData,
} from "../scripts/rebuild/14-state-isolation";
import {
	type Cell,
	PROFILES,
	type Profile,
} from "../scripts/rebuild/lib/isolation-data";
import {
	diffSnapshots,
	OPERATOR_ROOTS,
	snapshotOperatorState,
} from "../scripts/rebuild/lib/operator-state";

// The Phase 2 state isolation design (_docs/16-rebuild.md → State
// isolation): every persisted location of the 1.313 reference and every other
// state class the plan names has one ISO row saying how a macOS guest, a
// second user and a shared Mac isolate it. The set must regenerate to the
// committed bytes, and each negative control below must fail for its own
// reason, so a generator that passes everything cannot hide here. No test
// launches an app or touches the network.

const root = process.cwd();
const data = readIsoData(root);

function committed(path: string): string {
	return readFileSync(join(root, path), "utf8");
}

function problems(
	input: IsoData = data,
	profiles: Profile[] = PROFILES,
): string[] {
	return isolate(input, profiles).findings.map(
		(f) => `${f.where}: ${f.problem}`,
	);
}

function profile(key: string): Profile {
	const found = PROFILES.find((p) => p.key === key);
	if (!found) throw new Error(`no profile ${key}`);
	return found;
}

/** The profiles with one profile's shared-Mac cell replaced. */
function withSharedMac(key: string, cell: Cell | undefined): Profile[] {
	return PROFILES.map((p) =>
		p.key === key
			? { ...p, cells: { ...p.cells, shared_mac: cell as Cell } }
			: p,
	);
}

describe("the committed state isolation set regenerates", () => {
	test("rows and record, byte for byte, with every citation re-checked", () => {
		const result = isolate(data);
		expect(result.findings).toEqual([]);
		expect(result.rowsText).toBe(committed(ISO_ROWS));
		expect(result.recordText).toBe(committed(ISO_RECORD));
		const record = JSON.parse(committed(ISO_RECORD)) as Row;
		expect(record.set_digest).toBe(sha256(committed(ISO_ROWS)));
	});

	test("every UPS row has exactly one ISO row", () => {
		const ids = isolate(data).rows.flatMap((row) => row.ups as string[]);
		expect(data.ups.length).toBeGreaterThan(0);
		expect(ids.sort()).toEqual(data.ups.map((row) => String(row.id)).sort());
	});

	test("every hash root the rows name is one the operator-state snapshot hashes", () => {
		const record = JSON.parse(committed(ISO_RECORD)) as {
			hash_list: { root: string; covered_by: string | null }[];
		};
		expect(record.hash_list.length).toBeGreaterThan(0);
		for (const entry of record.hash_list)
			expect(OPERATOR_ROOTS).toContain(entry.covered_by as string);
	});
});

describe("the generator fails closed", () => {
	test("a UPS row without an ISO row", () => {
		const input = {
			...data,
			ups: [
				...data.ups,
				{ id: "UPS-home.new-file", identity: "fixed: a new location" },
			],
		};
		expect(problems(input)).toContain("UPS-home.new-file: no ISO row");
	});

	test("a new preference of the running domain is covered, one of another identity is not", () => {
		const running = data.ups.find((row) => row.id === "UPS-pref.SecureInput");
		const input = {
			...data,
			ups: [
				...data.ups,
				{ ...running, id: "UPS-pref.NewRunningKey" },
				{ ...running, id: "UPS-pref.NewFixedKey", identity: "fixed: other" },
			],
		};
		const found = problems(input);
		expect(found).not.toContain("UPS-pref.NewRunningKey: no ISO row");
		expect(found).toContain("UPS-pref.NewFixedKey: no ISO row");
	});

	test("a profile that names an unknown UPS row", () => {
		const profiles = PROFILES.map((p) =>
			p.key === "keychain" ? { ...p, ups: [...p.ups, "UPS-keychain.gone"] } : p,
		);
		expect(problems(data, profiles)).toContain(
			"profile keychain: names unknown row UPS-keychain.gone",
		);
	});

	test("a citation whose line no longer holds the quoted text", () => {
		const cell = profile("app-support-swift").cells.shared_mac;
		const moved = {
			...cell,
			cites: [
				{
					kind: "line" as const,
					root: "app" as const,
					path: "yen-terminal/overlays/macos/Sources/Features/Scratchpad/ScratchpadStorage.swift",
					line: 25,
					text: "fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first",
				},
			],
		};
		const found = problems(data, withSharedMac("app-support-swift", moved));
		expect(
			found.some(
				(p) =>
					p.startsWith("ISO-app-support.scratchpad: shared_mac:") &&
					p.includes("ScratchpadStorage.swift:25 does not hold"),
			),
		).toBe(true);
	});

	test("an empty cell, a missing cell, and an override with no citation", () => {
		const base = profile("keychain").cells.shared_mac;
		expect(
			problems(data, withSharedMac("keychain", { ...base, how: "" })),
		).toContain("ISO-keychain.cursor-plan: empty cell shared_mac");
		expect(problems(data, withSharedMac("keychain", undefined))).toContain(
			"ISO-keychain.cursor-plan: empty cell shared_mac",
		);
		const bare = {
			mode: "override" as const,
			how: "Claimed without a source.",
			overrides: [
				{ kind: "env" as const, name: "SOME_DIR", value: "<fixture-home>" },
			],
		};
		expect(problems(data, withSharedMac("keychain", bare))).toContain(
			"ISO-keychain.cursor-plan: shared_mac: override cites no source",
		);
		const silent = { mode: "not-isolated" as const, how: "Reachable." };
		expect(problems(data, withSharedMac("keychain", silent))).toContain(
			"ISO-keychain.cursor-plan: shared_mac: not-isolated without a reason",
		);
	});

	test("a shared-Mac path missing from the operator-state hash list", () => {
		const input = {
			...data,
			operatorRoots: data.operatorRoots.filter((r) => r !== ".ssh/config"),
		};
		expect(problems(input)).toContain(
			"profile ssh-config: shared-Mac path .ssh/config is missing from the operator-state hash list",
		);
	});

	test("a fixed com.yenchat.yen folder isolated by the bundle identifier alone", () => {
		const cell = profile("app-support-swift").cells.shared_mac;
		const idOnly = {
			...cell,
			overrides: [
				{
					kind: "bundle-id" as const,
					name: "CFBundleIdentifier",
					value: "com.yenchat.yenverify",
				},
			],
		};
		expect(
			problems(data, withSharedMac("app-support-swift", idOnly)),
		).toContain(
			"ISO-app-support.scratchpad: shared_mac: a fixed com.yenchat.yen name is isolated by the bundle identifier alone",
		);
	});

	test("a plan class with no row, and an empty UPS input", () => {
		const profiles = PROFILES.filter((p) => p.key !== "class.clipboard");
		expect(problems(data, profiles)).toContain(
			"class clipboard: a plan class with no ISO row",
		);
		expect(problems({ ...data, ups: [] })).toContain(
			"upgrade-state: no UPS rows to isolate",
		);
	});
});

describe("the operator-state snapshot hashes the extended roots", () => {
	test("a byte written under each new root is detected", () => {
		const home = mkdtempSync(join(tmpdir(), "iso-home-"));
		try {
			const added = [
				".ssh/config",
				".zshrc",
				".local/state/yen/ssh_cache/host",
				"Library/Preferences/com.yenchat.yen.debug.plist",
			];
			for (const rel of added) {
				mkdirSync(join(home, rel, ".."), { recursive: true });
				writeFileSync(join(home, rel), "fixture\n");
			}
			const before = snapshotOperatorState(home);
			expect(before.get(".bashrc")).toBe("absent");
			for (const rel of added) {
				writeFileSync(join(home, rel), "fixture!\n");
				expect(diffSnapshots(before, snapshotOperatorState(home))).toEqual([
					rel,
				]);
				writeFileSync(join(home, rel), "fixture\n");
			}
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});
