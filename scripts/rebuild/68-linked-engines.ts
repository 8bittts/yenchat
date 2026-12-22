// Which terminal engine each executable links (`_docs/16-rebuild.md` → zmx
// and linked engines). For every Mach-O file of an app bundle, read its
// external symbols (`nm -g`, arm64 slice), its linked libraries (`otool -L`)
// and the engine marker strings in its bytes, classify the engines it holds
// and apply the rules of `lib/linked-engines.ts`: one engine in the main
// executable, one in zmx, none elsewhere, never two in one file, and no
// imported engine symbol the released headers do not declare. `--direct`
// also fails on any internal-framework symbol.
//
// Reference mode mounts the verified 1.313 DMG read-only, requires every
// Mach-O file to match the captured manifest, judges it in both modes, judges
// the vendored zmx alone, and writes the LNK rows and the record. Candidate
// mode judges any bundle, writes nothing and exits 1 on a problem.
//
// Usage: bun scripts/rebuild/68-linked-engines.ts --work <scratch> [--dmg <yen-1313.dmg>] [--check]
//        bun scripts/rebuild/68-linked-engines.ts --bundle <App.app> [--direct]

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { setRows, writeOrCheck } from "./lib/exit-data";
import { requireGeneratedPath } from "./lib/generated-tree";
import {
	argValue,
	checkWorkDir,
	download,
	freshDir,
	mustRun,
	REPO_ROOT,
} from "./lib/host";
import {
	ENGINE_MARKERS,
	embedderNames,
	type FileFacts,
	judge,
	type Mode,
	markersIn,
	parseNm,
	parseOtoolL,
	type Role,
	roleOf,
	type Surfaces,
	type Verdict,
} from "./lib/linked-engines";

const OWNER_DOC = "_docs/16-rebuild.md";
const VENDORED_ZMX = "yen-terminal/customizations/vendor/zmx/zmx";
export const LNK_ROWS = "rebuild/rows/linked-engines.jsonl";
export const LNK_RECORD = "rebuild/zmx/linked-engines.json";
const CAPTURE = "rebuild/captures/reference-artifact.json";
const MANIFEST = "rebuild/captures/reference-artifact-files.jsonl";
const MACHO_MAGIC = new Set(["feedfacf", "cffaedfe", "cafebabe", "bebafeca"]);

/** The released functions and the embedder functions, from upstream's headers at the pin (`host-surface`). */
export function surfaces(root: string = REPO_ROOT): Surfaces {
	const rows = setRows(root, "host-surface");
	const names = (kind: string) =>
		rows.filter((r) => r.kind === kind).map((r) => String(r.name));
	const released = new Set(names("vt-function"));
	const embedder = embedderNames(
		names("app-function").map((name) => ({
			name,
			mirror_name: name.replace(/^ghostty_/, "yen_"),
		})),
		released,
	);
	if (released.size === 0 || embedder.size === 0)
		throw new Error("host-surface has no functions");
	return { embedder, released };
}

function isMachO(path: string): boolean {
	const st = lstatSync(path);
	if (!st.isFile() || st.size < 4) return false;
	return MACHO_MAGIC.has(readFileSync(path).subarray(0, 4).toString("hex"));
}

function walk(root: string, dir = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(join(root, dir)).sort()) {
		const rel = dir ? `${dir}/${name}` : name;
		const st = lstatSync(join(root, rel));
		if (st.isDirectory()) out.push(...walk(root, rel));
		else if (st.isFile()) out.push(rel);
	}
	return out;
}

/** The facts of one Mach-O file, read from its arm64 slice. */
export function factsOf(path: string, rel: string, role: Role): FileFacts {
	return {
		path: rel,
		role,
		symbols: parseNm(mustRun("nm", ["-g", "-arch", "arm64", path])),
		dylibs: parseOtoolL(mustRun("otool", ["-arch", "arm64", "-L", path])),
		markers: markersIn(new Uint8Array(readFileSync(path))),
	};
}

/** Every Mach-O file of a bundle with its facts. */
export function bundleFacts(app: string): FileFacts[] {
	const info = JSON.parse(
		mustRun("plutil", [
			"-convert",
			"json",
			"-o",
			"-",
			join(app, "Contents/Info.plist"),
		]),
	) as { CFBundleExecutable: string };
	const files = walk(app).filter((rel) => isMachO(join(app, rel)));
	if (files.length === 0) throw new Error(`${app} holds no Mach-O file`);
	return files.map((rel) =>
		factsOf(join(app, rel), rel, roleOf(rel, info.CFBundleExecutable)),
	);
}

function problems(verdicts: Verdict[]): string[] {
	return verdicts.flatMap((v) => v.problems.map((p) => `${v.path}: ${p}`));
}

/** Judge one bundle and print the verdict; exit 1 on a problem. */
function candidate(app: string, mode: Mode): void {
	const verdicts = judge(bundleFacts(app), surfaces(), mode);
	const found = problems(verdicts);
	for (const p of found) console.error(`FAIL ${p}`);
	for (const v of verdicts)
		console.log(`${v.path}\t${v.role}\t${v.families.join(",") || "-"}`);
	const receipt = `mode=${mode} files=${verdicts.length} problems=${found.length}`;
	if (found.length > 0) {
		console.error(`FAIL|linked-engines|${receipt}`);
		process.exit(1);
	}
	console.log(`RAN|linked-engines|${receipt}`);
}

interface Capture {
	dmg: { sha256: string };
	release: { url: string; version: string };
}

/** Mount the verified DMG read-only; require each Mach-O file to match the manifest. */
function withReference<T>(
	work: string,
	dmgArg: string | undefined,
	fn: (app: string) => T,
): T {
	const cap = JSON.parse(
		readFileSync(join(REPO_ROOT, CAPTURE), "utf8"),
	) as Capture;
	const dmg =
		dmgArg ?? download(cap.release.url, work, "lnk-dmg", cap.dmg.sha256).path;
	if (sha256(readFileSync(dmg)) !== cap.dmg.sha256)
		throw new Error(`${dmg} is not the captured release DMG`);
	const mount = freshDir(work, "lnk-mnt");
	mustRun("hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-noautoopen",
		"-mountpoint",
		mount,
		dmg,
	]);
	try {
		return fn(join(mount, "YEN.app"));
	} finally {
		mustRun("hdiutil", ["detach", mount]);
	}
}

function manifestDigests(): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of readFileSync(join(REPO_ROOT, MANIFEST), "utf8").split(
		"\n",
	)) {
		if (!line) continue;
		const r = JSON.parse(line) as { path: string; sha256?: string };
		if (r.sha256) out.set(r.path, r.sha256);
	}
	return out;
}

function toRow(f: FileFacts, digest: string, v: Verdict, s: Surfaces): Row {
	const imported = [...f.symbols.undefined].filter((n) =>
		/^(ghostty|yen)_/.test(n),
	);
	return {
		embedder_defined: [...f.symbols.defined].filter((n) => s.embedder.has(n))
			.length,
		engines: v.families,
		engine_imports: imported.sort(),
		evidence: "executed",
		id: `LNK-${f.path.replace(/[^A-Za-z0-9.-]+/g, "-")}`,
		markers: f.markers.length,
		owner: OWNER_DOC,
		path: f.path,
		problems: v.problems,
		released_defined: [...f.symbols.defined].filter((n) => s.released.has(n))
			.length,
		role: f.role,
		sha256: digest,
		verdict: v.problems.length === 0 ? "pass" : "fail",
	};
}

function reference(
	work: string,
	dmgArg: string | undefined,
	check: boolean,
): void {
	const s = surfaces();
	const digests = manifestDigests();
	const { files, bundleRows, refProblems, directProblems } = withReference(
		work,
		dmgArg,
		(app) => {
			const files = bundleFacts(app);
			const rows: Row[] = [];
			const ref = judge(files, s, "reference");
			for (const f of files) {
				const digest = sha256(readFileSync(join(app, f.path)));
				if (
					digests.get(`YEN.app/${f.path}`) !== digest &&
					digests.get(f.path) !== digest
				)
					throw new Error(`${f.path} does not match the captured manifest`);
				rows.push(
					toRow(f, digest, ref.find((v) => v.path === f.path) as Verdict, s),
				);
			}
			return {
				files,
				bundleRows: rows,
				refProblems: problems(ref),
				directProblems: problems(judge(files, s, "direct")),
			};
		},
	);
	const zmxPath = join(REPO_ROOT, VENDORED_ZMX);
	const rows = [...bundleRows];
	let zmxProblems: string[] = [];
	if (
		requireGeneratedPath(
			zmxPath,
			"the linked-engine check of the vendored zmx",
			"run scripts/48-vendor-zmx.sh",
		)
	) {
		const f = factsOf(zmxPath, VENDORED_ZMX, "separate-process");
		const v = judge([f], s, "reference").find(
			(x) => x.path === VENDORED_ZMX,
		) as Verdict;
		zmxProblems = v.problems;
		rows.push(toRow(f, sha256(readFileSync(zmxPath)), v, s));
	}
	const rowsText = canonicalJsonl(rows);
	const cap = JSON.parse(
		readFileSync(join(REPO_ROOT, CAPTURE), "utf8"),
	) as Capture;
	const recordText = canonicalJson({
		bundle: {
			dmg_sha256: cap.dmg.sha256,
			macho_files: files.length,
			macho_files_matching_manifest: bundleRows.length,
			release: cap.release.version,
		},
		direct_mode_problems: directProblems,
		markers: [...ENGINE_MARKERS],
		reference_mode_problems: refProblems,
		rows: rows.length,
		set_digest: sha256(rowsText),
		surfaces: {
			embedder_names: s.embedder.size,
			released_functions: s.released.size,
		},
		vendored_zmx_problems: zmxProblems,
	});
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[LNK_ROWS, rowsText],
			[LNK_RECORD, recordText],
		],
		check,
	);
	const receipt = `files=${files.length} rows=${rows.length} reference_problems=${refProblems.length} direct_problems=${directProblems.length} zmx_problems=${zmxProblems.length}`;
	if (check && stale > 0) {
		console.error(`FAIL|linked-engines|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|linked-engines|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

function main(): void {
	const bundle = argValue("--bundle");
	if (bundle) {
		candidate(
			bundle,
			process.argv.includes("--direct") ? "direct" : "reference",
		);
		return;
	}
	reference(
		checkWorkDir(argValue("--work")),
		argValue("--dmg"),
		process.argv.includes("--check"),
	);
}

if (import.meta.main) main();
