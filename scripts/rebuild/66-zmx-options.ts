// Compare the engine dependencies zmx could use once the generated app tree
// is gone (`_docs/16-rebuild.md` → zmx and linked engines), one ZDP row each:
// the pinned Ghostty mirror (today), the signed release source tarball as a
// Zig module, the released C ABI, and zmx's own upstream pin.
//
// Facts come from fresh inputs: the pinned zmx archive (its engine call
// sites outside test code, counted from source, and its own engine pin), the
// verified release source tarball (the C headers each call site would need)
// and documentation zip (the stability and snapshot promises, quoted), the
// recipe's edits, and the committed experiment and replay records.
//
// Usage: bun scripts/rebuild/66-zmx-options.ts --work <empty scratch> [--check]

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { EXPERIMENT_RECORD } from "./67-zmx-experiment";
import { REPLAY_RECORD } from "./69-zmx-replay";
import { writeOrCheck } from "./lib/exit-data";
import {
	argValue,
	checkWorkDir,
	freshDir,
	mustRun,
	REPO_ROOT,
} from "./lib/host";
import { releasePin } from "./lib/official-release";
import { docsName, fetchRelease, sourceName, zonDeps } from "./lib/zmx-build";
import {
	type EditStatus,
	engineSites,
	type NeedFact,
	needFacts,
	pageText,
	quote,
	type Site,
	type SourceFile,
} from "./lib/zmx-options";
import {
	enginePin,
	fetchZmxSource,
	headerReasons,
	OWNER_DOC,
	RECIPE,
	recipeEdits,
	zmxPin,
} from "./lib/zmx-source";

export const ZDP_ROWS = "rebuild/rows/zmx-options.jsonl";
export const ZDP_RECORD = "rebuild/zmx/options.json";
const STABILITY_PAGE = "stability.html";
const SNAPSHOT_PAGE = "guide-snapshots.html";
const OWNER_ROLE = "the operator, through the /update-yen vendor phase";

type Option =
	| "mirror"
	| "release-zig-module"
	| "release-c-abi"
	| "zmx-upstream-pin";
const OPTIONS: Option[] = [
	"mirror",
	"release-zig-module",
	"release-c-abi",
	"zmx-upstream-pin",
];

/** Each recipe edit under each option, in OPTIONS order. */
const EDIT_STATUS: Record<
	string,
	[EditStatus, EditStatus, EditStatus, EditStatus]
> = {
	"zmx-patch:build.zig#1": ["applies", "applies", "rewritten", "applies"],
	"zmx-patch:build.zig#2": ["applies", "replaced", "not-needed", "not-needed"],
	"zmx-patch:build.zig#3": ["applies", "applies", "applies", "applies"],
	"zmx-patch:build.zig.zon#1": [
		"applies",
		"applies",
		"rewritten",
		"not-needed",
	],
	"zmx-patch:src/daemonize.zig#1": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/daemonize.zig#2": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/main.zig#1": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/terminal.zig#1": [
		"applies",
		"applies",
		"rewritten",
		"applies",
	],
	"zmx-patch:src/terminal.zig#2": [
		"applies",
		"applies",
		"rewritten",
		"applies",
	],
	// The output queue limit: its terminal.zig edits use the engine's Zig
	// formatter and modes, as #1 and #2 do; its loop.zig edits use no engine API.
	"zmx-patch:src/terminal.zig#3": [
		"applies",
		"applies",
		"rewritten",
		"applies",
	],
	"zmx-patch:src/terminal.zig#4": [
		"applies",
		"applies",
		"rewritten",
		"applies",
	],
	"zmx-patch:src/terminal.zig#5": [
		"applies",
		"applies",
		"rewritten",
		"applies",
	],
	"zmx-patch:src/loop.zig#1": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#2": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#3": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#4": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#5": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#6": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#7": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#8": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#9": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#10": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#11": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#12": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#13": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#14": ["applies", "applies", "applies", "applies"],
	"zmx-patch:src/loop.zig#15": ["applies", "applies", "applies", "applies"],
};

const STATUS_MEANING: Record<EditStatus, string> = {
	applies: "the recipe's edit applies unchanged",
	replaced:
		"replaced by rebuild/zmx/release-module-name.patch (the release names the module ghostty-vt)",
	"not-needed": "the option needs no such edit",
	rewritten:
		"the same intent is written against the C API (link the library; GHOSTTY_FORMATTER_OPT_UNWRAP; the version string from ghostty_version)",
};

function zmxFiles(tree: string): SourceFile[] {
	return readdirSync(join(tree, "src"))
		.filter((f) => f.endsWith(".zig"))
		.sort()
		.map((f) => ({
			path: `src/${f}`,
			text: readFileSync(join(tree, "src", f), "utf8"),
		}));
}

function headerText(work: string, tarball: string, version: string): string {
	const dir = freshDir(work, "vt-headers");
	mustRun("tar", [
		"-xzf",
		tarball,
		"-C",
		dir,
		`libghostty-vt-${version}/include`,
	]);
	const root = join(dir, `libghostty-vt-${version}/include`);
	const files = mustRun("find", [root, "-name", "*.h", "-type", "f"])
		.trim()
		.split("\n")
		.sort();
	if (files.length < 10)
		throw new Error(
			`only ${files.length} headers in the release include folder`,
		);
	return files.map((f) => readFileSync(f, "utf8")).join("\n");
}

function docsPage(zip: string, version: string, page: string): string {
	const members = mustRun("unzip", ["-Z1", zip]).split("\n");
	const member = members.find((m) => m.endsWith(`/${page}`) || m === page);
	if (!member) throw new Error(`${docsName(version)} has no ${page}`);
	return pageText(mustRun("unzip", ["-p", zip, member]));
}

interface Inputs {
	sites: Site[];
	needs: NeedFact[];
	stability: { abi: string; scope: string; mentions_zig: boolean };
	snapshot: string;
	upstream: { url: string; hash: string };
	edits: string[];
	headerItems: number;
	experiment: {
		exit_with_patch: number;
		failure_without: string;
		replay_equal: number;
		replay_streams: number;
	};
	release: { version: string; files: { name: string; sha256: string }[] };
	mirror: { commit: string };
}

function readRecords(): Inputs["experiment"] {
	const exp = JSON.parse(
		readFileSync(join(REPO_ROOT, EXPERIMENT_RECORD), "utf8"),
	) as {
		attempts: { exit: number; failure?: string }[];
		access: { outside: string[] };
	};
	const rep = JSON.parse(
		readFileSync(join(REPO_ROOT, REPLAY_RECORD), "utf8"),
	) as { streams: { equal: boolean }[] };
	if (exp.access.outside.length > 0)
		throw new Error(
			`${EXPERIMENT_RECORD} lists inputs outside the allowed roots`,
		);
	return {
		exit_with_patch: exp.attempts[1]?.exit ?? -1,
		failure_without: exp.attempts[0]?.failure ?? "",
		replay_equal: rep.streams.filter((s) => s.equal).length,
		replay_streams: rep.streams.length,
	};
}

function gather(work: string): Inputs {
	const pin = releasePin();
	const v = pin.version;
	const release = fetchRelease(work, pin, "minisign", [
		sourceName(v),
		docsName(v),
	]);
	const { tree } = fetchZmxSource(work, zmxPin());
	const sites = engineSites(zmxFiles(tree));
	const needs = needFacts(
		sites,
		headerText(work, release.paths[sourceName(v)] as string, v),
	);
	const stabilityText = docsPage(
		release.paths[docsName(v)] as string,
		v,
		STABILITY_PAGE,
	);
	const upstream = zonDeps(
		readFileSync(join(tree, "build.zig.zon"), "utf8"),
	).find((d) => d.name === "ghostty");
	if (!upstream)
		throw new Error("zmx build.zig.zon at the pin has no ghostty dependency");
	const recipe = readFileSync(join(REPO_ROOT, RECIPE), "utf8");
	return {
		sites,
		needs,
		stability: {
			abi: quote(stabilityText, "The C ABI is stable", STABILITY_PAGE),
			scope: quote(
				stabilityText,
				"keeps working with every later 1.x release",
				STABILITY_PAGE,
			),
			mentions_zig: /\bzig\b/i.test(stabilityText),
		},
		snapshot: quote(
			docsPage(release.paths[docsName(v)] as string, v, SNAPSHOT_PAGE),
			"binary-compatibility guarantee",
			SNAPSHOT_PAGE,
		),
		upstream: { url: upstream.url, hash: upstream.hash },
		edits: recipeEdits(recipe).map((e) => e.key),
		headerItems: headerReasons(recipe).length,
		experiment: readRecords(),
		release: {
			version: v,
			files: release.files.map(({ name, sha256: digest }) => ({
				name,
				sha256: digest,
			})),
		},
		mirror: { commit: enginePin().commit },
	};
}

function editFacts(edits: string[], index: number) {
	const known = Object.keys(EDIT_STATUS).sort();
	if (JSON.stringify(known) !== JSON.stringify([...edits].sort()))
		throw new Error(
			`the recipe's edits (${edits.join(", ")}) differ from the status table`,
		);
	const by_edit = Object.fromEntries(
		edits.map((e) => [
			e,
			(EDIT_STATUS[e] as EditStatus[])[index] as EditStatus,
		]),
	);
	const count = (s: EditStatus) =>
		Object.values(by_edit).filter((x) => x === s).length;
	return {
		applies: count("applies"),
		by_edit,
		not_needed: count("not-needed"),
		replaced: count("replaced"),
		rewritten: count("rewritten"),
	};
}

/** The recommendation follows from the evidence; a change in the evidence fails the run for review. */
function recommend(i: Inputs): Option {
	const gaps = i.needs.filter((n) => n.in_headers !== true).length;
	const built =
		i.experiment.exit_with_patch === 0 &&
		i.experiment.replay_equal === i.experiment.replay_streams;
	if (!built)
		throw new Error(
			"the release-module experiment or its replay no longer passes; review the recommendation",
		);
	if (gaps === 0)
		throw new Error(
			"every zmx need now has a C equivalent; review whether the C ABI should be recommended",
		);
	return "release-zig-module";
}

function rows(i: Inputs): Row[] {
	const pick = recommend(i);
	const gaps = i.needs.filter((n) => n.in_headers !== true).map((n) => n.need);
	const stable = {
		covers: "none",
		source: `${docsName(i.release.version)} ${STABILITY_PAGE}`,
		quote: i.stability.abi,
		page_mentions_zig: i.stability.mentions_zig,
	};
	const spec: Record<
		Option,
		Omit<Row, "id" | "owner" | "edits" | "recommended" | "owner_role">
	> = {
		mirror: {
			basis: `${RECIPE}; yen-terminal/.ghostty-baseline`,
			call_sites_changed: 0,
			engine: `the Ghostty app source at ${i.mirror.commit}, branded and copied from the generated tree`,
			evidence: "executed",
			promise: {
				covers: "none",
				source:
					"yen-terminal/.ghostty-baseline pins an upstream commit of the Ghostty app; no release covers its Zig module",
			},
			update_cost:
				"Update the mirror and its branding phases (scripts/10-update-ghostty.sh), then re-vendor zmx; needs the generated tree, which the rebuild removes.",
		},
		"release-zig-module": {
			basis: `${EXPERIMENT_RECORD}; ${REPLAY_RECORD}`,
			call_sites_changed: 0,
			engine: `the ghostty-vt Zig module of ${sourceName(i.release.version)}, signed and pinned`,
			evidence: "executed",
			promise: stable,
			update_cost:
				"Bump the release pin, run 67-zmx-experiment.ts and 69-zmx-replay.ts; adapt zmx when a Zig declaration it uses changes, and move Zig with the release.",
		},
		"release-c-abi": {
			basis: `release headers; ${STABILITY_PAGE}`,
			call_sites_changed: i.sites.length,
			call_sites_without_c: i.sites.filter((s) => gaps.includes(s.need)).length,
			engine: `libghostty-vt ${i.release.version} as a static library or XCFramework`,
			evidence: "source-inspected",
			needs_without_c: gaps,
			promise: {
				covers: "the C ABI across 1.x",
				source: `${docsName(i.release.version)} ${STABILITY_PAGE}`,
				quote: `${i.stability.abi} ${i.stability.scope}`,
			},
			update_cost: `A minor release only adds, so a bump is a pin change; first port ${i.sites.length} call sites to C and replace ${gaps.length} needs the headers lack.`,
		},
		"zmx-upstream-pin": {
			basis: "zmx build.zig.zon at the pin",
			call_sites_changed: 0,
			engine: `Ghostty ${i.upstream.url.split("#")[1]?.slice(0, 12)} (${i.upstream.hash.split("-").slice(1, 3).join("-")}), a development commit zmx chose`,
			evidence: "source-inspected",
			promise: {
				covers: "none",
				source: `zmx build.zig.zon: ${i.upstream.url}`,
			},
			update_cost:
				"Each zmx bump moves the engine to a Ghostty main-branch commit YEN does not choose, and the app and zmx then carry different engines.",
		},
	};
	return OPTIONS.map((o, index) => ({
		...spec[o],
		edits: editFacts(i.edits, index),
		id: `ZDP-${o}`,
		option: o,
		owner: OWNER_DOC,
		owner_role: OWNER_ROLE,
		recommended: o === pick ? "yes" : "no",
	}));
}

function record(i: Inputs, rowsText: string): string {
	return canonicalJson({
		edit_status_meaning: STATUS_MEANING,
		edits: { anchors: i.edits.length, header_items: i.headerItems },
		experiment: i.experiment,
		needs: i.needs,
		promises: {
			snapshot_format: { page: SNAPSHOT_PAGE, quote: i.snapshot },
			stability: {
				mentions_zig: i.stability.mentions_zig,
				page: STABILITY_PAGE,
				quotes: [i.stability.abi, i.stability.scope],
			},
		},
		recommended: recommend(i),
		release: i.release,
		set_digest: sha256(rowsText),
		sites: i.sites,
		upstream_pin: i.upstream,
		zmx_commit: zmxPin().source_commit,
	});
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const check = process.argv.includes("--check");
	const inputs = gather(work);
	const rowsText = canonicalJsonl(rows(inputs));
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[ZDP_ROWS, rowsText],
			[ZDP_RECORD, record(inputs, rowsText)],
		],
		check,
	);
	const gaps = inputs.needs.filter((n) => n.in_headers !== true).length;
	const receipt = `options=${OPTIONS.length} sites=${inputs.sites.length} needs=${inputs.needs.length} needs_without_c=${gaps} recommended=${recommend(inputs)}`;
	if (check && stale > 0) {
		console.error(`FAIL|zmx-options|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|zmx-options|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
