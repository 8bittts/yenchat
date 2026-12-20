// The committed records of the rollback archive and their offline judgment
// (`07-rollback-archive.ts --check`, `_docs/16-rebuild.md` → Rollback archive).
// A record is evidence only for the manifest, the declared inputs and the pins
// the tree holds now.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, type Row, sha256 } from "../../lib/rebuild-data";
import {
	checkToolchain,
	type IsolationRow,
	isolationFailures,
	UNREDIRECTABLE,
} from "../24-clean-root";
import { SNAPSHOT_FILE, type Snapshot } from "../57-host-bundle";
import { BUILD_DIR, watchedLocations } from "./build-root";
import type { StepRecord } from "./build-steps";
import { REPO_ROOT } from "./host";
import {
	type ArchiveManifest,
	type ArchivePins,
	manifestFindings,
	ROLLBACK_DIR,
} from "./rollback-archive";
import type { CacheFacts } from "./rollback-build";
import {
	type AuditedMacho,
	BUNDLE_RECORD,
	type BundleRecord,
	type Comparison,
	checkoutSide,
	compareWith,
	compareWithRoot,
	linkFindings,
	NOT_PROVEN,
} from "./rollback-compare";
import {
	archivePins,
	auditedPackages,
	committedManifest,
} from "./rollback-pins";
import {
	type FetchControl,
	fetchFindings,
	type HiddenControl,
	hiddenFindings,
	labelPaths,
	profileText,
} from "./rollback-sandbox";

export const ROOT_RECORD = `${ROLLBACK_DIR}/offline-root.json`;
export const CONTROLS_RECORD = `${ROLLBACK_DIR}/controls.json`;

export interface RootRecord {
	archive_sha256: string;
	caches: CacheFacts;
	declared_inputs_sha256: string;
	deviations: string[];
	disk: { free_after_kb: number; free_before_kb: number; root_kb: number };
	env_names: string[];
	evidence: "executed";
	fetch_controls: FetchControl[];
	hidden_controls: HiddenControl[];
	isolation: IsolationRow[];
	profile: string;
	steps: StepRecord[];
	tool_locations: Row;
	toolchain: Record<string, string>;
	unregistered: string;
}

/**
 * Each folder a root build must not touch is listed before and after, and a
 * control shows that the profile hid it. The per-user cache folder has no
 * control, because Xcode needs it and the profile leaves it readable.
 */
function folderFindings(r: RootRecord): string[] {
	if (r.isolation.length === 0) return ["no operator folder was listed"];
	const listed = new Set(r.isolation.map((i) => i.location));
	const hidden = new Set(r.hidden_controls.map((c) => c.label));
	return watchedLocations("", "", "").flatMap(({ label }) => [
		...(listed.has(label) ? [] : [`${label} was not listed`]),
		...(label === UNREDIRECTABLE || hidden.has(label)
			? []
			: [`no control shows that ${label} was hidden`]),
	]);
}

/** The steps of an offline build in order, each with the marker it must leave. */
export const STEP_MARKERS: [string, RegExp][] = [
	["host-tools", /^\d+ declared host tools on PATH; \d+ other Homebrew/],
	["source", /^HEAD=[0-9a-f]{40}$/],
	["inputs", /^inputs=[1-9]\d* findings=0$/],
	["mirror", /^MIRROR_READY$/],
	["empty-caches", /^[1-9]\d* package caches of the root hold no entry$/],
	["swift-package", /^Sparkle \S+ at [0-9a-f]{40} from the archive$/],
	["tool-locations", /^every tool location is inside the root/],
	["engine-packages", /^[1-9]\d* packages from the archive$/],
	["engine-fetch", /^exit=0$/],
	["app-build", /^BUILD COMPLETE \(build-only\)$/],
	["zmx-patch", /^ZMX_PATCHED$/],
	["zmx-packages", /^[1-9]\d* packages from the archive$/],
	["zmx-fetch", /^exit=0$/],
	["zmx-build", /^exit=0$/],
];

const PRODUCT_STEPS = ["app-build", "zmx-build"];

export function stepFindings(steps: StepRecord[]): string[] {
	const names = steps.map((s) => s.step).join();
	if (names !== STEP_MARKERS.map(([n]) => n).join())
		return [`the steps are not the offline build's: ${names}`];
	return steps.flatMap((s, i) => {
		const out: string[] = [];
		if (!STEP_MARKERS[i]?.[1].test(s.marker))
			out.push(`${s.step}: the marker is "${s.marker}"`);
		if (
			PRODUCT_STEPS.includes(s.step) &&
			!/^[0-9a-f]{64}$/.test(s.sha256 ?? "")
		)
			out.push(`${s.step}: no product digest`);
		return out;
	});
}

/** The profile an offline build must have run under, with labels for this machine's paths. */
export function expectedProfile(): string {
	const at = {
		archive: "/a/archive",
		bun: "/a/bun",
		checkout: "/a/checkout",
		home: "/a/operator",
		work: "/a/work",
	};
	return labelPaths(
		profileText({
			hidden: [at.home, "/private/tmp", "/Users/Shared"],
			readable: [
				at.archive,
				`${at.checkout}/scripts`,
				`${at.checkout}/rebuild`,
				`${at.checkout}/package.json`,
				`${at.checkout}/tsconfig.json`,
				at.bun,
			],
			listable: [at.checkout],
			work: at.work,
		}),
		{
			[at.archive]: "<archive>",
			[at.bun]: "<bun>",
			[at.checkout]: "<checkout>",
			[at.home]: "<operator home>",
			[at.work]: "<work>",
		},
	);
}

function cacheFindings(
	caches: CacheFacts,
	audited: { engine: string[]; zmx: string[] },
): string[] {
	const out: string[] = [];
	const before = Object.entries(caches.before);
	if (before.length === 0) out.push("no cache was listed before the build");
	for (const [label, n] of before)
		if (n !== 0) out.push(`${label} held ${n} entries before the build`);
	for (const key of ["engine", "zmx"] as const)
		if (caches.zig_packages[key].join() !== audited[key].join())
			out.push(
				`the ${key} build unpacked other Zig packages than the audited root`,
			);
	return out;
}

/** The offline build's record against the manifest, the declared inputs and the audited root. */
export function rootFindings(
	r: RootRecord,
	tree: {
		manifestText: string;
		pins: ArchivePins;
		audited: { engine: string[]; zmx: string[] };
	},
): string[] {
	const out: string[] = [];
	if (r.archive_sha256 !== sha256(tree.manifestText))
		out.push("the offline build used another archive manifest");
	if (r.declared_inputs_sha256 !== sha256(canonicalJson(tree.pins.declared)))
		out.push("the offline build used other declared inputs");
	if (r.profile !== expectedProfile())
		out.push("the offline build ran under another profile");
	try {
		checkToolchain(r.toolchain, tree.pins.declared);
	} catch (error) {
		out.push((error as Error).message);
	}
	out.push(...folderFindings(r));
	if (!/^unregistered=[1-9]\d* remaining=0$/.test(r.unregistered))
		out.push(`the LaunchServices receipt is "${r.unregistered}"`);
	return [
		...out,
		...stepFindings(r.steps),
		...fetchFindings(r.fetch_controls),
		...hiddenFindings(r.hidden_controls),
		...cacheFindings(r.caches, tree.audited),
		...isolationFailures(r.isolation),
	];
}

// ---------------------------------------------------------------- controls

/** One changed copy of the archive and what --build said about it. */
export interface Control {
	name: string;
	change: string;
	exit: number | null;
	/** The FAIL line without its prefix. */
	reason: string;
	/** Whether the run left a root, so a build had begun. */
	root_created: boolean;
}

/** The changes, and the one reason each must fail for. */
export const CONTROL_REASONS: Record<string, RegExp> = {
	"changed-byte": /^archive: \S+ does not have the manifest's digest$/,
	"removed-input": /^archive: the archive lacks \S+$/,
	"undeclared-input":
		/^archive: \S+ is in the archive but not in the manifest$/,
};

export function controlFindings(controls: Control[]): string[] {
	const out: string[] = [];
	const ran = new Map(controls.map((c) => [c.name, c]));
	for (const [name, reason] of Object.entries(CONTROL_REASONS)) {
		const c = ran.get(name);
		if (!c) out.push(`control ${name} did not run`);
		else if (c.exit === 0 || c.exit === null)
			out.push(`control ${name} did not fail`);
		else if (!reason.test(c.reason))
			out.push(`control ${name} failed for another reason: ${c.reason}`);
		else if (c.root_created)
			out.push(`control ${name} failed only after a root was created`);
	}
	return out;
}

// ---------------------------------------------------------------- check

/** A record counts only when its script ran and wrote it. */
export function evidenceFindings(
	records: Record<string, { evidence: string }>,
): string[] {
	return Object.entries(records)
		.filter(([, r]) => r.evidence !== "executed")
		.map(([name]) => `the ${name} record is not of an executed run`);
}

/** The paths that differ between the two recorded networked roots. */
export function knownDifferences(compare: {
	differing: { path: string }[];
}): Set<string> {
	if (compare.differing.length === 0)
		throw new Error("root-compare.json records no difference");
	return new Set(compare.differing.map((d) => d.path));
}

function digestOf(steps: StepRecord[], step: string): string | null {
	return steps.find((s) => s.step === step)?.sha256 ?? null;
}

/** The recorded offline bundle must be the one the offline build left. */
export function bundleBindingFindings(
	bundles: BundleRecord,
	steps: StepRecord[],
): string[] {
	const out: string[] = [];
	if (bundles.app_sha256 !== digestOf(steps, "app-build"))
		out.push("the recorded offline bundle is not the offline build's");
	if (bundles.zmx.offline_sha256 !== digestOf(steps, "zmx-build"))
		out.push("the recorded offline zmx is not the offline build's");
	return out;
}

/** The facts outside the path lists: the roots' path count, the pinned zmx and what stays unproven. */
export function recordedFactFindings(
	bundles: BundleRecord,
	tree: { paths: number; zmx: string | undefined },
): string[] {
	const out: string[] = [];
	if (bundles.offline.length !== tree.paths)
		out.push(
			`the offline bundle has ${bundles.offline.length} paths, the recorded roots ${tree.paths}`,
		);
	if (bundles.zmx.pinned_sha256 !== tree.zmx)
		out.push("zmx was not compared with the pinned vendored file");
	if (bundles.not_proven.join("\n") !== NOT_PROVEN.join("\n"))
		out.push("the record does not say what stays unproven");
	return out;
}

export interface Judged {
	findings: string[];
	manifest: ArchiveManifest;
	comparisons: Record<"checkout" | "release", Comparison>;
	links: BundleRecord["links"];
}

/** Judge every committed record of the rollback archive. */
export function judge(root: string = REPO_ROOT): Judged {
	const read = <T>(path: string) =>
		JSON.parse(readFileSync(join(root, path), "utf8")) as T;
	const pins = archivePins(root);
	const { manifest, text } = committedManifest(root);
	const record = read<RootRecord>(ROOT_RECORD);
	const bundles = read<BundleRecord>(BUNDLE_RECORD);
	const controls = read<{ controls: Control[]; evidence: string }>(
		CONTROLS_RECORD,
	);
	const roots = read<{ differing: { path: string }[]; paths: number }>(
		`${BUILD_DIR}/root-compare.json`,
	);
	const known = knownDifferences(roots);
	const against = (other: BundleRecord["offline"]) =>
		compareWith(bundles.offline, other, known, bundles.release_record);
	const comparisons = {
		checkout: against(
			checkoutSide(
				read<Snapshot>(SNAPSHOT_FILE).reference,
				bundles.offline,
				bundles.release,
			),
		),
		release: against(bundles.release),
	};
	return {
		manifest,
		comparisons,
		links: bundles.links,
		findings: [
			...manifestFindings(manifest, pins),
			...rootFindings(record, {
				manifestText: text,
				pins,
				audited: auditedPackages(root),
			}),
			...bundleBindingFindings(bundles, record.steps),
			...Object.entries(comparisons).flatMap(([name, c]) =>
				c.findings.map((f) => `${name}: ${f}`),
			),
			...["a", "b"].flatMap((name) => {
				const audit = read<{ link_map: AuditedMacho[] }>(
					`${BUILD_DIR}/audit-${name}.json`,
				);
				return compareWithRoot(
					bundles.offline,
					audit.link_map,
					known,
				).findings.map((f) => `root ${name}: ${f}`);
			}),
			...recordedFactFindings(bundles, {
				paths: roots.paths,
				zmx: pins.declared.files.find((f) => f.name === "vendor/zmx/zmx")
					?.sha256,
			}),
			...linkFindings(
				bundles.links,
				comparisons.release.by_rule["macho-structure"] ?? [],
			),
			...controlFindings(controls.controls),
			...evidenceFindings({
				"offline build": record,
				comparison: bundles,
				controls,
			}),
		],
	};
}

export function checkMode(): void {
	const { findings, manifest, comparisons, links } = judge();
	if (findings.length > 0) {
		for (const f of findings) console.error(`FINDING|${f}`);
		throw new Error(`findings=${findings.length}; first: ${findings[0]}`);
	}
	const counts = Object.entries(comparisons)
		.map(([name, c]) => `${name}_equal=${c.equal}/${c.paths}`)
		.join(" ");
	console.log(
		`RAN|rollback-check|files=${manifest.files.length} named=${manifest.named.length} ${counts} links=${links.length} unexplained_bytes=${links.reduce((n, l) => n + l.unexplained, 0)} not_proven=${NOT_PROVEN.length} controls=${Object.keys(CONTROL_REASONS).length} findings=0`,
	);
}
