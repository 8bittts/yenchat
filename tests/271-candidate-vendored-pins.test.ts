// The vendored binaries a candidate must carry (`_docs/16-rebuild.md` →
// Candidate root). The roster in `scripts/lib/vendor-manifest.sh` names each
// tool and its binary, and the tool's `yen-terminal/.<tool>-baseline` pins the
// bytes. Both are read at the commit the candidate was built from, so a tool
// that leaves the roster leaves this check with it.

import { describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import {
	commitVendorPins,
	digestTree,
	VENDOR_ROSTER,
	vendoredPinFindings,
	vendoredPinsSha256,
	vendorPins,
} from "../scripts/rebuild/lib/build-root";
import { mustRun } from "../scripts/rebuild/lib/host";

const repoRoot = join(import.meta.dir, "..");
const VENDOR = join(repoRoot, "yen-terminal/customizations/vendor");
const A = "a".repeat(64);
const B = "b".repeat(64);

const ROSTER = `YEN_VENDOR_MANIFEST=(
    "engine|source|Engine|Terminal Engine|||"
    "files|binary|Files|File Manager|owner/files|fm|15-files.sh"
    "keeper|source-built|Keeper|Sessions|owner/keeper|keeper|48-keeper.sh"
)
`;
const TREE: Record<string, string> = {
	[VENDOR_ROSTER]: ROSTER,
	"yen-terminal/.files-baseline": `# fixture\noutput_sha256=${A}\n`,
	"yen-terminal/.keeper-baseline": `# fixture\noutput_sha256=${B}\n`,
};
const pinsOf = (change: Record<string, string | null> = {}) =>
	vendorPins((path) => ({ ...TREE, ...change })[path] ?? null);

describe("the candidate's vendored pins", () => {
	test("each rostered binary takes the digest its baseline pins; the engine source has none", () => {
		expect(pinsOf()).toEqual([
			["files/fm", A],
			["keeper/keeper", B],
		]);
	});

	test("a missing baseline, a baseline without a digest and an unreadable roster fail", () => {
		expect(() => pinsOf({ "yen-terminal/.keeper-baseline": null })).toThrow(
			"the commit has no yen-terminal/.keeper-baseline",
		);
		expect(() =>
			pinsOf({ "yen-terminal/.files-baseline": "source_commit=x\n" }),
		).toThrow("yen-terminal/.files-baseline pins no digest for files/fm");
		expect(() => pinsOf({ [VENDOR_ROSTER]: null })).toThrow(VENDOR_ROSTER);
		expect(() =>
			pinsOf({ [VENDOR_ROSTER]: "YEN_VENDOR_MANIFEST=()\n" }),
		).toThrow("names no vendored binary");
	});

	test("the pins at this checkout's commit are the digests its baseline files hold", () => {
		const head = mustRun("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
		const pins = commitVendorPins(repoRoot, head.trim());
		const digests = readdirSync(join(repoRoot, "yen-terminal"))
			.filter((name) => /^\..+-baseline$/.test(name))
			.flatMap(
				(name) =>
					/^output_sha256=([0-9a-f]{64})$/m.exec(
						readFileSync(join(repoRoot, "yen-terminal", name), "utf8"),
					)?.[1] ?? [],
			);
		expect(digests.length).toBeGreaterThan(0);
		expect(pins.map(([, digest]) => digest).sort()).toEqual(digests.sort());
	});
});

describe("the vendored folder against its pins", () => {
	const pins = pinsOf();
	const provided = () => [
		...pins.map(([name, digest]) => ({ name, sha256: digest })),
		{ name: "keeper/.version", sha256: "1".repeat(64) },
	];

	test("a folder that carries every pin passes, with the version file a tool keeps", () => {
		expect(vendoredPinFindings(pins, provided())).toEqual([]);
	});

	test("a changed digest and a missing binary fail", () => {
		const changed = provided().map((p) =>
			p.name === "keeper/keeper" ? { ...p, sha256: "0".repeat(64) } : p,
		);
		expect(vendoredPinFindings(pins, changed)).toEqual([
			`vendored keeper/keeper has digest ${"0".repeat(64)}, its pin is ${B}`,
		]);
		const missing = provided().filter((p) => p.name !== "files/fm");
		expect(vendoredPinFindings(pins, missing)).toEqual([
			"vendored files/fm is missing",
		]);
	});

	test("a tool off the roster and an unpinned file of a rostered tool fail", () => {
		expect(
			vendoredPinFindings(pins, [
				...provided(),
				{ name: "gone/gone", sha256: "2".repeat(64) },
				{ name: "gone/.version", sha256: "2".repeat(64) },
				{ name: "files/helper", sha256: "2".repeat(64) },
			]),
		).toEqual([
			"vendored files/helper has no pin",
			"vendored gone/.version has no pin",
			"vendored gone/gone has no pin",
		]);
	});

	test("the vendored binaries on this disk pass, and one changed byte in any of them fails", () => {
		const real = commitVendorPins(repoRoot, "HEAD");
		const dir = mkdtempSync(join(tmpdir(), "yen-vendored-"));
		try {
			for (const [path] of real) {
				mkdirSync(dirname(join(dir, path)), { recursive: true });
				copyFileSync(join(VENDOR, path), join(dir, path));
			}
			expect(vendoredPinFindings(real, digestTree(dir))).toEqual([]);
			for (const [path, digest] of real) {
				const file = join(dir, path);
				const bytes = readFileSync(file);
				const changed = Buffer.from(bytes);
				changed.writeUInt8(
					changed.readUInt8(changed.length - 1) ^ 1,
					changed.length - 1,
				);
				writeFileSync(file, changed);
				expect(vendoredPinFindings(real, digestTree(dir))).toEqual([
					`vendored ${path} has digest ${sha256(changed)}, its pin is ${digest}`,
				]);
				writeFileSync(file, bytes);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the pins' digest is of the path-to-digest pairs only", () => {
		expect(vendoredPinsSha256(pins)).toBe(
			sha256(canonicalJson(Object.fromEntries(pins))),
		);
		const other = pins.map(([p]): [string, string] => [p, "0".repeat(64)]);
		expect(vendoredPinsSha256(other)).not.toBe(vendoredPinsSha256(pins));
	});
});
