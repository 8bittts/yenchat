// A candidate root is checked against candidate pins, a reference root against
// reference pins (`_docs/16-rebuild.md` → Candidate root): the candidate's
// vendored binaries must carry the digests the built commit's
// `yen-terminal/.<tool>-baseline` files pin, through the same mapping
// (`pinnedVendorDigests`) the reference root uses with rebuild/reference.json.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import {
	baselineVendors,
	type DeclaredFile,
	pinnedVendorDigests,
	pinnedVendoredFiles,
	vendoredPinFindings,
	vendoredPinsSha256,
} from "../scripts/rebuild/lib/build-root";
import { mustRun } from "../scripts/rebuild/lib/host";

const repoRoot = join(import.meta.dir, "..");
const reference = JSON.parse(
	readFileSync(join(repoRoot, "rebuild/reference.json"), "utf8"),
) as { vendors: Record<string, Record<string, string>> };

/** A baseline file's text from the fields a vendor's pin reads. */
const baselineText = (fields: Record<string, string>) =>
	`# fixture\n${Object.entries(fields)
		.map(([k, v]) => `${k}=${v}`)
		.join("\n")}\n`;

const fromVendors =
	(vendors: Record<string, Record<string, string>>) => (tool: string) =>
		vendors[tool] ? baselineText(vendors[tool]) : null;

describe("the candidate's vendored pins", () => {
	test("baseline files with the reference's fields give the reference's pins", () => {
		const vendors = baselineVendors(fromVendors(reference.vendors));
		expect(pinnedVendorDigests({ vendors })).toEqual(
			pinnedVendorDigests(reference),
		);
	});

	test("a missing baseline file fails before any build", () => {
		const { zmx: _gone, ...rest } = reference.vendors;
		expect(() => baselineVendors(fromVendors(rest))).toThrow(
			"yen-terminal/.zmx-baseline",
		);
	});

	test("a baseline without the pinned field fails", () => {
		const vendors = baselineVendors(
			fromVendors({
				...reference.vendors,
				zmx: { source_commit: "x" },
			}),
		);
		expect(() => pinnedVendorDigests({ vendors })).toThrow("zmx/zmx");
	});

	test("the pins at the commit this checkout builds name every pinned binary", () => {
		const head = mustRun("git", ["rev-parse", "HEAD"], {
			cwd: repoRoot,
		}).trim();
		const vendors = baselineVendors((tool) => {
			const r = Bun.spawnSync([
				"git",
				"-C",
				repoRoot,
				"show",
				`${head}:yen-terminal/.${tool}-baseline`,
			]);
			return r.exitCode === 0 ? r.stdout.toString() : null;
		});
		const pins = pinnedVendorDigests({ vendors });
		expect(pins.map(([p]) => p)).toEqual(
			pinnedVendorDigests(reference).map(([p]) => p),
		);
	});
});

describe("the vendored folder against its pins", () => {
	const pins = pinnedVendorDigests(reference);
	const provided = () => [
		...pins.map(([path, digest]) => ({ name: path, sha256: digest })),
		{ name: "zmx/.version", sha256: "1".repeat(64) },
	];

	test("a folder that carries every pin passes, whatever unpinned files it holds", () => {
		expect(vendoredPinFindings(pins, provided())).toEqual([]);
	});

	test("a changed digest, a missing binary or an unknown tool fails", () => {
		const changed = provided().map((p) =>
			p.name === "zmx/zmx" ? { ...p, sha256: "0".repeat(64) } : p,
		);
		expect(vendoredPinFindings(pins, changed)).toEqual([
			`vendored zmx/zmx has digest ${"0".repeat(64)}, its pin is ${pins.find(([p]) => p === "zmx/zmx")?.[1]}`,
		]);
		const missing = provided().filter((p) => p.name !== "fd/fd");
		expect(vendoredPinFindings(pins, missing)).toEqual([
			"vendored fd/fd is missing",
		]);
		const unknown = [...provided(), { name: "jq/jq", sha256: "2".repeat(64) }];
		expect(vendoredPinFindings(pins, unknown)).toEqual([
			"vendored tool jq has no pin",
		]);
		expect(vendoredPinFindings(pins, [])).toContain(
			"vendored btop/btop is missing",
		);
	});

	test("the pins' digest is of the path-to-digest pairs only", () => {
		expect(vendoredPinsSha256(pins)).toBe(
			sha256(canonicalJson(Object.fromEntries(pins))),
		);
		const other = pins.map(([p, d]): [string, string] =>
			p === "zmx/zmx" ? [p, "0".repeat(64)] : [p, d],
		);
		expect(vendoredPinsSha256(other)).not.toBe(vendoredPinsSha256(pins));
	});
});

describe("the vendored-inputs gate judges a candidate against its commit's pins", () => {
	const files = [
		{ name: "vendor/zmx/zmx", role: "vendored", sha256: "5".repeat(64) },
		{ name: "vendor/zmx/.version", role: "vendored", sha256: "9".repeat(64) },
		{ name: "engine.tar.gz", role: "engine-archive", sha256: "e".repeat(64) },
	] satisfies DeclaredFile[];
	const pins: [string, string][] = [["zmx/zmx", "2".repeat(64)]];

	test("each pinned binary takes its commit pin; every other file keeps its declared digest", () => {
		expect(pinnedVendoredFiles(files, pins)).toEqual([
			{ name: "vendor/zmx/zmx", role: "vendored", sha256: "2".repeat(64) },
			{ name: "vendor/zmx/.version", role: "vendored", sha256: "9".repeat(64) },
		]);
	});

	test("a pin the manifest does not declare fails closed", () => {
		expect(() =>
			pinnedVendoredFiles(files, [...pins, ["fd/fd", "1".repeat(64)]]),
		).toThrow("the manifest declares no vendored vendor/fd/fd");
	});
});
