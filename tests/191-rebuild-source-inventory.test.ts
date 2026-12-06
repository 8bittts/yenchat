import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalLine, type Row } from "../scripts/lib/rebuild-data";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import {
	bundleProblems,
	type CapturedPath,
	inputCoverageProblems,
	keyProblems,
	mechanismProblems,
	mirrorProblems,
	originProblems,
	type PipelineInputs,
	type Summary,
	usageProblems,
} from "../scripts/rebuild/lib/inventory-checks";
import {
	isBuildOutput,
	listingSha256,
	treeDigests,
} from "../scripts/rebuild/lib/tree";

// The source and bundle inventories (_docs/16-rebuild.md -> Source
// inventory, Bundle inventory) are generated, so these checks prove they
// still reconcile: every compiled file has an origin, every difference has a
// mechanism, every pipeline input at the reference commit has a row and is
// used or reported unused, and every bundle path has a producer. The offline
// checks read only committed files and git objects. The generated-tree check
// runs when that tree is present at the reference engine pin with unchanged
// pipeline inputs, and then a drifted tree fails.

const repoRoot = process.cwd();

function sha256(data: string | Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(join(repoRoot, path), "utf8")) as T;
}

function readRows(name: string): Row[] {
	return readFileSync(join(repoRoot, "rebuild/rows", `${name}.jsonl`), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

function git(args: string[], input?: string): Buffer {
	const result = spawnSync("git", args, {
		cwd: repoRoot,
		input,
		maxBuffer: 1 << 28,
	});
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed`);
	return result.stdout;
}

const reference = readJson<{
	app: { commit: string };
	engine: { commit: string };
	release: { record_commit: string; record_path: string };
}>("rebuild/reference.json");
const summary = readJson<Summary>("rebuild/source-inventory.json");
const sources = readRows("source-files");
const changes = readRows("change-inputs");
const paths = readRows("bundle-paths");
const plist = readRows("bundle-info-plist");
const entitlements = readRows("bundle-entitlements");
const capture = readJson<{
	app: {
		info_plist: Record<string, unknown>;
		entitlements: Record<string, unknown>;
		macho: { path: string; archs: string[] }[];
	};
}>("rebuild/captures/reference-artifact.json");
const captured = readFileSync(
	join(repoRoot, "rebuild/captures/reference-artifact-files.jsonl"),
	"utf8",
)
	.split("\n")
	.filter((line) => line.length > 0)
	.map((line) => JSON.parse(line) as CapturedPath);
const archs = new Map(capture.app.macho.map((m) => [m.path, m.archs]));
const valueDigest = (value: unknown) => sha256(canonicalLine(value));

/** Overlay blobs at the reference commit, read in one `git cat-file --batch`. */
function overlaysAt(commit: string): Map<string, string> {
	const names = git([
		"ls-tree",
		"-r",
		"--name-only",
		commit,
		"yen-terminal/overlays",
	])
		.toString()
		.split("\n")
		.filter((line) => line.length > 0);
	const out = git(
		["cat-file", "--batch"],
		names.map((n) => `${commit}:${n}\n`).join(""),
	);
	const result = new Map<string, string>();
	let offset = 0;
	for (const name of names) {
		const headerEnd = out.indexOf(10, offset);
		const size = Number(
			out.subarray(offset, headerEnd).toString().split(" ")[2],
		);
		const body = out.subarray(headerEnd + 1, headerEnd + 1 + size);
		result.set(name.slice("yen-terminal/overlays/".length), sha256(body));
		offset = headerEnd + 1 + size + 1;
	}
	return result;
}

function inputsAt(commit: string): PipelineInputs {
	const pairs = git([
		"show",
		`${commit}:yen-terminal/.overlay-upstream-pairs.txt`,
	])
		.toString()
		.split("\n")
		.filter((line) => line.length > 0 && !line.startsWith("#"))
		.map((line) => line.split("\t")[0] as string);
	const plan = JSON.parse(
		git(["show", `${commit}:scripts/lib/overlay-patch-plan.json`]).toString(),
	) as Record<string, unknown>;
	return { overlays: overlaysAt(commit), pairs, planKeys: Object.keys(plan) };
}

const inputs = inputsAt(reference.app.commit);

describe("source inventory reconciles with its sources", () => {
	test("the pipeline inputs are counted from the reference commit, not typed", () => {
		expect(inputs.overlays.size).toBeGreaterThan(0);
		expect(changes.filter((r) => r.kind === "overlay-file")).toHaveLength(
			inputs.overlays.size,
		);
		expect(changes.filter((r) => r.kind === "replacement-pair")).toHaveLength(
			inputs.pairs.length,
		);
		expect(changes.filter((r) => r.kind === "patch-plan")).toHaveLength(
			inputs.planKeys.length,
		);
	});

	test("every file has an origin and every difference has a mechanism", () => {
		expect(originProblems(sources)).toEqual([]);
		expect(summary.unattributed).toEqual([]);
	});

	test("every mechanism is a change-input row", () => {
		expect(mechanismProblems(sources, changes)).toEqual([]);
	});

	test("every overlay, pair and plan entry has one row", () => {
		expect(inputCoverageProblems(changes, inputs)).toEqual([]);
	});

	test("use counts match the source rows and unused inputs are reported", () => {
		expect(usageProblems(sources, changes, summary)).toEqual([]);
	});

	test("the summary records the digest of each committed set", () => {
		for (const [path, digest] of Object.entries(summary.sets)) {
			expect(sha256(readFileSync(join(repoRoot, path)))).toBe(digest);
		}
		expect(Object.keys(summary.sets).length).toBe(3);
	});
});

describe("bundle inventory reconciles with the capture", () => {
	test("the bundle summary records the digest of each committed set", () => {
		const bundle = readJson<{ sets: Record<string, string> }>(
			"rebuild/bundle-inventory.json",
		);
		expect(Object.keys(bundle.sets).sort()).toEqual([
			"rebuild/rows/bundle-entitlements.jsonl",
			"rebuild/rows/bundle-info-plist.jsonl",
			"rebuild/rows/bundle-paths.jsonl",
		]);
		for (const [path, digest] of Object.entries(bundle.sets)) {
			expect(sha256(readFileSync(join(repoRoot, path)))).toBe(digest);
		}
	});

	test("every captured path has a producer and the captured architectures", () => {
		expect(bundleProblems(paths, captured, archs)).toEqual([]);
	});

	test("every Info.plist key and entitlement matches the capture", () => {
		expect(keyProblems(plist, capture.app.info_plist, valueDigest)).toEqual([]);
		expect(
			keyProblems(entitlements, capture.app.entitlements, valueDigest),
		).toEqual([]);
	});

	test("the Sparkle binaries are the only multi-architecture Mach-O files, and no arm64 gate covers them", () => {
		const mixed = paths.filter(
			(r) => Array.isArray(r.archs) && (r.archs as string[]).length > 1,
		);
		expect(
			mixed
				.map((r) => String(r.path))
				.every((p) => p.startsWith("Contents/Frameworks/Sparkle.framework/")),
		).toBe(true);
		expect(mixed).toHaveLength(5);
		expect(mixed.every((r) => r.arm64_only_gate === false)).toBe(true);
	});
});

describe("negative controls: each check fails on a broken copy", () => {
	test("a removed source row breaks the use counts", () => {
		const victim = sources.findIndex((r) =>
			(r.mechanisms as string[]).some((m) => m.startsWith("overlay:")),
		);
		const broken = sources.filter((_, i) => i !== victim);
		expect(usageProblems(broken, changes, summary).length).toBeGreaterThan(0);
	});

	test("a removed compiled source row breaks the compiled count", () => {
		const victim = sources.findIndex(
			(r) => r.origin === "inherited" && (r.units as string[]).length > 0,
		);
		const broken = sources.filter((_, i) => i !== victim);
		expect(usageProblems(broken, changes, summary)).toContain(
			`compiled source rows ${summary.build_graph.compiled_mirror_files - 1}, build graph ${summary.build_graph.compiled_mirror_files}`,
		);
	});

	test("an unattributed difference fails", () => {
		const broken = [
			...sources,
			{
				...sources[0],
				path: "src/extra.zig",
				origin: "patched",
				mechanisms: [],
			} as Row,
		];
		expect(originProblems(broken)).toContain(
			"src/extra.zig: unattributed difference",
		);
	});

	test("a renamed file without a mechanism fails, though its bytes are upstream's", () => {
		const renamed = sources.find(
			(r) => r.origin === "inherited" && r.upstream_path !== r.path,
		) as Row;
		expect(renamed).toBeDefined();
		expect((renamed.mechanisms as string[]).length).toBeGreaterThan(0);
		const broken = sources.map((r) =>
			r === renamed ? { ...r, mechanisms: [] } : r,
		);
		expect(originProblems(broken)).toEqual([
			`${renamed.path}: unattributed difference`,
		]);
	});

	test("a mechanism without a change-input row fails", () => {
		const broken = [
			...sources,
			{ ...sources[0], mechanisms: ["patch:no-such-key"] } as Row,
		];
		expect(mechanismProblems(broken, changes)).toContain(
			"unknown mechanism patch:no-such-key",
		);
	});

	test("a dropped plan key fails", () => {
		const key = `patch:${inputs.planKeys[0]}`;
		const broken = changes.filter((r) => r.key !== key);
		expect(inputCoverageProblems(broken, inputs)).toContain(
			`patch ${key} has no row`,
		);
	});

	test("a new overlay without a row fails, and so does a changed overlay", () => {
		const added: PipelineInputs = {
			...inputs,
			overlays: new Map([...inputs.overlays, ["macos/New.swift", "0"]]),
		};
		expect(inputCoverageProblems(changes, added)).toContain(
			"overlay overlay:macos/New.swift has no row",
		);
		const [first] = inputs.overlays.keys();
		const changed: PipelineInputs = {
			...inputs,
			overlays: new Map([...inputs.overlays, [first as string, "0"]]),
		};
		expect(inputCoverageProblems(changes, changed)).toContain(
			`overlay ${first} changed since generation`,
		);
	});

	test("an unused input that is not reported fails", () => {
		const quiet: Summary = {
			...summary,
			unused: { overlay_files: [], patch_plan: [], replacement_pairs: [] },
		};
		const idle = changes.some((r) => r.kind === "patch-plan" && r.files === 0);
		expect(idle).toBe(true);
		expect(
			usageProblems(sources, changes, quiet).some((p) =>
				p.endsWith("unused but not reported"),
			),
		).toBe(true);
	});

	test("a bundle path without a producer fails", () => {
		const broken = paths.map((r, i) =>
			i === 0 ? { ...r, producer: null } : r,
		);
		expect(bundleProblems(broken, captured, archs)).toContain(
			`${paths[0]?.path}: no producer`,
		);
	});

	test("a plist row whose value differs from the capture fails", () => {
		const broken = plist.map((r, i) =>
			i === 0 ? { ...r, value_sha256: "0" } : r,
		);
		expect(
			keyProblems(broken, capture.app.info_plist, valueDigest).length,
		).toBeGreaterThan(0);
	});

	test("a drifted generated tree fails", () => {
		const row = sources.find(
			(r) => r.root === "mirror" && r.origin === "patched",
		) as Row;
		const tree = new Map([[String(row.path), "0"]]);
		expect(
			mirrorProblems(tree, "x", summary.tree.listing_sha256, [row]),
		).toEqual([
			`${row.path}: differs in the generated tree`,
			"generated tree listing differs from the inventory",
		]);
	});
});

// The generated tree is untracked. It is the inventory's input only at the
// reference engine pin, with the pipeline inputs and the release record as the
// replay read them; then it must match.
const mirror = join(repoRoot, "yen-terminal/ghostty");
// The replay runs the overlay pipeline, which loads its shared scripts from
// scripts/lib. The whole folder counts, so a new helper cannot be missed; the
// rebuild's own libraries live there too and are not pipeline inputs.
const PIPELINE = [
	"yen-terminal",
	"scripts/lib",
	":(exclude,glob)scripts/lib/rebuild-*.ts",
	"scripts/10-update-ghostty.sh",
	"scripts/02-sync-versions.sh",
];

function changedSince(commit: string, paths: string[]): boolean {
	const diff = spawnSync(
		"git",
		["diff", "--quiet", commit, "HEAD", "--", ...paths],
		{ cwd: repoRoot },
	);
	if (diff.status !== 0 && diff.status !== 1)
		throw new Error(`git diff of ${paths[0]} since ${commit} failed`);
	return diff.status === 1;
}

function mirrorState(): string {
	if (!existsSync(mirror)) return "absent";
	const baseline = readFileSync(
		join(repoRoot, "yen-terminal/.ghostty-baseline"),
		"utf8",
	);
	if (!baseline.includes(`upstream_commit=${reference.engine.commit}\n`))
		return "other pin";
	if (changedSince(reference.app.commit, PIPELINE)) return "pipeline changed";
	// The version sync stamps the release record into the generated project.
	if (
		changedSince(reference.release.record_commit, [
			reference.release.record_path,
		])
	)
		return "other release";
	return "reference";
}

const state = mirrorState();

describe(`the generated tree is the one the inventory read (state: ${state})`, () => {
	// Another pin or a changed pipeline skips the comparison below; an absent
	// tree fails unless the opt-out is set, and then it is printed.
	test("the generated tree is present", () => {
		requireGeneratedPath(
			mirror,
			"the generated-tree comparison",
			"run scripts/10-update-ghostty.sh",
		);
	});

	test.skipIf(state !== "reference")(
		"generated tree matches the source rows and the listing digest",
		() => {
			const tree = treeDigests(mirror, isBuildOutput);
			expect(
				mirrorProblems(
					tree,
					listingSha256(tree),
					summary.tree.listing_sha256,
					sources,
				),
			).toEqual([]);
		},
	);
});
