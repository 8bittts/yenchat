// The historical commit owns the fixtures and C driver. Read its blobs directly
// so neither a second checkout nor edits to the current mirror can change them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statfsSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { REPO_ROOT } from "./lib/host";
import { cellProbe, checkCellProbe, probeInput } from "./lib/vt-cell-probe";
import {
	checkReflowScreen,
	compareCases,
	compareReflow,
	type ExpectedCase,
	expectedReplies,
	type ReplayCase,
	reflowStreams,
} from "./lib/vt-comparison";
import {
	assertCopy,
	fileHashes,
	fixtureDigest,
	frameworkFiles,
	verifyInput,
} from "./lib/vt-inputs";

const baseline = "8ba80871670c233ae19ae80575c51e4eb945bbf4";
const patchedDriverDigest =
	"5c75449ef094f036bf3fbc8a5da0a8edf5f5169c9d19882bca1dbc93f99bc273";
const keyDigest =
	"6c7acb22f42289b35691979c9fc57a17acd36db0fa0f0a8a859b51d019561d14";
const operationsDigest =
	"d035b714940a841d8cea4644b6caf3fd6998a8f311133fac7e52beec0dd12142";
const pinPath = join(REPO_ROOT, "yen-vt/vt-inputs.json");
const pin = JSON.parse(readFileSync(pinPath, "utf8")) as {
	version: string;
	publicKey: string;
	signed: Record<string, { sha256: string; signature: string }>;
	source: Record<string, string>;
	macos: { library: string; headers: string };
};
assert.match(pin.version, /^\d+\.\d+\.\d+$/);
const archive = `ghostty-vt-${pin.version}.xcframework.zip`;
const snapshot = "rebuild/replay/run.json";
const sourceRows = "rebuild/rows/source-files.jsonl";
const driverSource = "scripts/rebuild/lib/replay-driver.c";
const modules = [
	"host",
	"zig-cache",
	"official-release",
	"replay-build",
	"replay-streams",
	"zmx-replay",
	"replay-keys",
	"replay-chunk",
	"replay-compare",
	"replay-run",
];
const files = [
	snapshot,
	sourceRows,
	driverSource,
	"rebuild/reference.json",
	"scripts/lib/rebuild-data.ts",
	"scripts/lib/rebuild-decisions.ts",
	...modules.map((m) => `scripts/rebuild/lib/${m}.ts`),
];

function exec(cmd: string, ...args: string[]) {
	return execFileSync(cmd, args, {
		cwd: REPO_ROOT,
		encoding: "utf8",
		maxBuffer: 32 * 1024 * 1024,
		timeout: 120000,
	}).trim();
}
function digest(path: string) {
	return sha256(readFileSync(path));
}
function historicalBlob(path: string) {
	const blob = execFileSync(
		"git",
		["--no-replace-objects", "cat-file", "blob", `${baseline}:${path}`],
		{ cwd: REPO_ROOT, maxBuffer: 32 * 1024 * 1024 },
	);
	assert(blob.length > 0, path);
	return blob;
}
function restore(root: string) {
	const hashes: Record<string, string> = {};
	for (const path of files) {
		const dest = join(root, path);
		const blob = historicalBlob(path);
		mkdirSync(dirname(dest), { recursive: true });
		writeFileSync(dest, blob, { flag: "wx" });
		hashes[path] = sha256(blob);
	}
	return hashes;
}
function headerDigest(base: string) {
	const hash = createHash("sha256");
	const paths = readdirSync(join(base, "ghostty"), { recursive: true })
		.map((n) => `ghostty/${n}`)
		.sort();
	for (const path of paths) {
		const f = join(base, path);
		const stat = lstatSync(f);
		if (stat.isDirectory()) continue;
		assert(stat.isFile(), path);
		hash.update(`${path}\0`).update(Buffer.from(digest(f), "hex"));
	}
	return hash.digest("hex");
}
async function load(root: string) {
	const lib = (name: string) =>
		import(join(root, "scripts/rebuild/lib", `${name}.ts`));
	return {
		release: await lib("official-release"),
		build: await lib("replay-build"),
		streams: await lib("replay-streams"),
		chunks: await lib("replay-chunk"),
		key: await lib("replay-keys"),
		run: await lib("replay-run"),
		compare: await lib("replay-compare"),
	};
}
type Harness = Awaited<ReturnType<typeof load>>;
function intake(root: string, input: string, { release }: Harness) {
	const tool = "/opt/homebrew/bin/minisign";
	release.requireMinisign(tool);
	const key = release.releasePin(root).public_key;
	assert.equal(key, pin.publicKey);
	for (const file of ["SHA256SUMS", archive]) {
		const expected = pin.signed[file];
		assert(expected, file);
		for (const suffix of ["", ".minisig"]) {
			const path = join(input, file + suffix);
			const st = lstatSync(path);
			assert(st.isFile() && st.size > 0, `Invalid ${file}${suffix}`);
			copyFileSync(path, join(root, file + suffix));
		}
		release.minisignVerify(tool, key, join(root, file));
		verifyInput(join(root, file), expected.sha256);
		verifyInput(join(root, `${file}.minisig`), expected.signature);
	}
	const sums = join(root, "SHA256SUMS");
	const zip = join(root, archive);
	const entries = release.parseSums(readFileSync(sums, "utf8"));
	assert.equal(digest(zip), entries.get(archive));
	for (const name of [
		`libghostty-vt-${pin.version}.tar.gz`,
		`libghostty-vt-${pin.version}-deps.tar.gz`,
	]) {
		assert(pin.source[name], name);
		assert.equal(entries.get(name), pin.source[name]);
	}
	const xc = release.unzipXcframework(zip, root);
	const facts = release.xcframeworkFacts(xc, pin.version);
	const mac = join(xc, "macos-arm64_x86_64");
	const headers = join(mac, "Headers");
	const lib = join(mac, "libghostty-vt.a");
	assert.equal(digest(lib), pin.macos.library);
	assert.equal(headerDigest(headers), pin.macos.headers);
	return { xc, headers, lib, facts, sums: digest(sums), zip: digest(zip) };
}
const driverPatch = join(import.meta.dir, "lib/vt-driver.patch");
const patch = join(import.meta.dir, "lib/vt-reference.patch");
function restoreMirror(root: string, src: string) {
	const app = "44849a16b55adeb85fdf7ef3fd8802f7babf747f";
	for (const path of [
		"src/build/main.zig",
		"src/build/YENCustomResources.zig",
		"src/termio/yen_session.zig",
	]) {
		const bytes = execFileSync(
			"git",
			[
				"--no-replace-objects",
				"cat-file",
				"blob",
				`${app}:yen-terminal/overlays/${path}`,
			],
			{ cwd: REPO_ROOT },
		);
		writeFileSync(join(src, path), bytes);
	}
	execFileSync("/usr/bin/patch", ["-f", "-F", "0", "-p1", "-i", patch], {
		cwd: src,
	});
	const rows = readFileSync(join(root, sourceRows), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	const targets = new Set([
		"build.zig",
		"src/build/main.zig",
		"src/build/YENCustomResources.zig",
	]);
	let verified = 0;
	for (const row of rows) {
		if (row.root !== "mirror") continue;
		if (
			!targets.has(row.path) &&
			!row.units.includes("zig:compile:src/main_c.zig")
		)
			continue;
		assert.equal(digest(join(src, row.path)), row.sha256, row.path);
		targets.delete(row.path);
		verified++;
	}
	assert.equal(targets.size, 0);
	assert.equal(verified, 708);
	console.log("Reference source hashes verified", verified);
	return rows;
}
function referenceBuild(root: string, zig: string, { build }: Harness) {
	const work = join(root, "reference");
	const src = join(work, "src");
	const out = join(work, "out");
	mkdirSync(src, { recursive: true });
	for (const part of build.MIRROR_ENTRIES)
		exec("/bin/cp", "-cRp", join(REPO_ROOT, "yen-terminal/ghostty", part), src);
	assertCopy(src);
	const rows = restoreMirror(root, src);
	const env = build.emptyEnv(work, dirname(zig));
	// Git discovery above the scratch tree appends the host checkout SHA to the library version.
	env.GIT_CEILING_DIRECTORIES = work;

	const local = join(work, "zig-local-cache");
	const args = [
		"build",
		"-Demit-lib-vt=true",
		"-Doptimize=ReleaseFast",
		"--prefix",
		out,
		"--cache-dir",
		local,
		"-j4",
	];
	execFileSync(zig, args, {
		cwd: src,
		env,
		stdio: "inherit",
		timeout: 1800000,
	});
	const provenance = build.provenance(
		src,
		[local, env.ZIG_GLOBAL_CACHE_DIR],
		rows,
	);
	writeFileSync(
		join(root, "provenance.json"),
		JSON.stringify(provenance, null, 2),
	);
	assert.deepEqual(provenance.digest_mismatch, []);
	assert.deepEqual(provenance.mismatched, []);
	const headers = build.debrandHeaders(
		join(out, "include"),
		join(work, "debranded"),
	);
	assert.equal(
		headerDigest(headers),
		"1d2b1fcceafe559d0333658977bf0cc60184e1c36b34ecb34017e4a3b1adeb84",
	);
	const lib = join(out, "lib/libyen-vt.a");
	const rename = build.renameHeader(lib, join(work, "rename.h")).path;
	return { lib, headers, rename, provenance };
}
interface Engine {
	lib: string;
	headers: string;
	rename?: string;
}
function driver(
	root: string,
	h: Harness,
	engine: Engine,
	side: "reference" | "candidate",
) {
	const d = h.build.compileDriver(
		join(root, `driver-${side}`),
		engine.headers,
		engine.lib,
		engine.rename,
	);
	const probe = join(root, "cell.yrp");
	verifyInput(probe, probeInput);
	const result = h.run.runDriver(d.binary, probe);
	assert.equal(result.exit, 0, result.crash ?? "Cell probe failed");
	verifyInput(probe, probeInput);
	const state = h.compare.normalizeState(result.stdout);
	checkCellProbe(state);
	const info = JSON.parse(exec(d.binary, "info"));
	const ref = side === "reference";
	assert.equal(info.version, ref ? "1.0.3-dev" : pin.version);
	assert.equal(ref ? d.defined_ghostty : d.defined_yen, 0);
	assert((ref ? d.defined_yen : d.defined_ghostty) > 0);
	const encoded = h.key.encodeKeys(
		h.key.keyValues(engine.headers),
		h.key.EVENTS,
		h.key.CONFIGS,
	);
	const path = join(root, `${side}.yrk`);
	assert.equal(sha256(encoded), keyDigest);
	writeFileSync(path, encoded, { flag: "wx" });
	verifyInput(path, keyDigest);
	const keys = JSON.parse(exec(d.binary, "keys", path)).configs;
	verifyInput(path, keyDigest);
	assert.equal(keys.length, 24);
	for (const row of keys) assert.equal(row.length, 28);
	return {
		binary: d.binary,
		keys,
		receipt: {
			info,
			library: digest(engine.lib),
			headers: headerDigest(engine.headers),
			driver: digest(d.binary),
			cell: { input: probeInput, state: h.compare.stateDigest(state) },
			keyInput: keyDigest,
			keyOutput: sha256(JSON.stringify(keys)),
			ghostty: d.defined_ghostty,
			yen: d.defined_yen,
		},
	};
}
type Driver = ReturnType<typeof driver>;
function screen(
	h: Harness,
	engine: Driver,
	path: string,
	input: string,
	reflow?: string,
) {
	assert.equal(digest(path), input);
	const run = h.run.runDriver(engine.binary, path);
	assert.equal(run.exit, 0, run.crash ?? "VT process failed");
	assert.equal(digest(path), input);
	const state = h.compare.normalizeState(run.stdout);
	if (reflow) checkReflowScreen(reflow, state);
	return {
		exit: run.exit,
		state: h.compare.stateDigest(state),
	};
}
function runPair(
	root: string,
	h: Harness,
	reference: Driver,
	candidate: Driver,
	index: number,
	name: string,
	bytes: Uint8Array,
	reflow?: string,
) {
	const path = join(root, `${index}.yrp`);
	const input = sha256(bytes);
	writeFileSync(path, bytes, { flag: "wx" });
	return {
		name,
		input,
		reference: screen(h, reference, path, input, reflow),
		candidate: screen(h, candidate, path, input, reflow),
	};
}
const reflowDigest =
	"14fc12b7ea1a870f44ffafeaea6c0c765ce4e3875a7c97824b40a4036a014e16";
function matrix(
	root: string,
	h: Harness,
	reference: Driver,
	candidate: Driver,
) {
	const saved = JSON.parse(readFileSync(join(root, snapshot), "utf8"));
	const expected: ExpectedCase[] = [];
	const actual: ReplayCase[] = [];
	const streamNames = h.streams.STREAMS.map((s: { name: string }) => s.name);
	assert.equal(streamNames.length, 39);
	assert.deepEqual(
		[...streamNames].sort(),
		Object.keys(saved.cores.reference).sort(),
	);
	assert.equal(h.chunks.CHUNKINGS.length, 10);
	assert.deepEqual(
		h.chunks.CHUNKINGS.map((c: { name: string }) => c.name),
		saved.chunkings,
	);
	for (const s of h.streams.STREAMS) {
		const recorded = saved.cores.reference[s.name];
		const next = {
			...recorded.state,
			replies: expectedReplies(s.name, recorded.state.replies),
		};
		const state = h.compare.stateDigest(recorded.state);
		const reviewed = h.compare.stateDigest(next);
		for (const c of h.chunks.CHUNKINGS) {
			const name = `${s.name}/${c.name}`;
			assert.equal(recorded.exits[c.name], 0);
			assert.equal(recorded.digests[c.name], state);
			const bytes = h.chunks.encodeOps(s.cols, s.rows, h.chunks.chunkOps(s, c));
			expected.push({ name, input: sha256(bytes), state, candidate: reviewed });
			actual.push(
				runPair(root, h, reference, candidate, actual.length, name, bytes),
			);
		}
	}
	assert.equal(
		fixtureDigest(actual),
		operationsDigest,
		"Unreviewed fixture bytes",
	);
	const runs = compareCases(expected, actual);
	assert.equal(runs, 390);
	const reflow: ReplayCase[] = [];
	for (const stream of reflowStreams) {
		for (const chunk of h.chunks.CHUNKINGS) {
			const bytes = h.chunks.encodeOps(
				stream.cols,
				stream.rows,
				h.chunks.chunkOps(stream, chunk),
			);
			reflow.push(
				runPair(
					root,
					h,
					reference,
					candidate,
					runs + reflow.length,
					`${stream.name}/${chunk.name}`,
					bytes,
					stream.name,
				),
			);
		}
	}
	assert.equal(compareReflow(saved.chunkings, reflow, reflowDigest), 20);
	return { cases: actual, reflow };
}
function workspace(parent: string) {
	const dir = realpathSync(parent);
	exec("git", "check-ignore", "--quiet", join(dir, "vt-replay-check"));
	const fs = statfsSync(dir);
	assert(
		fs.bavail * fs.bsize >= 12 * 1024 ** 3,
		"At least 12 GiB free required for replay",
	);
	return mkdtempSync(join(dir, "vt-replay-"));
}
export async function preparePane(input: string, parent: string) {
	const root = workspace(parent);
	restore(root);
	const release = intake(root, resolve(input), await load(root));
	return { root, xc: release.xc, version: pin.version, zip: release.zip };
}
/** Everything a comparison reads: its own files, the tools, the release and the engine mirror. */
export function comparisonInputs(release: string, mirror: string[]) {
	assert(mirror.length > 0, "Empty engine mirror list");
	const lib = (name: string) => join(import.meta.dir, "lib", name);
	const runner = [
		import.meta.path,
		pinPath,
		...["vt-comparison", "vt-inputs", "host", "vt-cell-probe"].map((name) =>
			lib(`${name}.ts`),
		),
		patch,
		driverPatch,
		join(REPO_ROOT, "scripts/lib/rebuild-data.ts"),
	].map((path) => path.slice(REPO_ROOT.length + 1));
	const engine = join(REPO_ROOT, "yen-terminal/ghostty");
	const sources = mirror.flatMap((part) =>
		lstatSync(join(engine, part)).isDirectory()
			? Object.entries(frameworkFiles(join(engine, part))).map(
					([name, hash]) => `${part}/${name} ${hash}`,
				)
			: `${part} ${digest(join(engine, part))}`,
	);
	return {
		runner: fileHashes(REPO_ROOT, runner),
		tools: {
			zig: digest(realpathSync(Bun.which("zig") ?? "")),
			clang: digest(exec("/usr/bin/xcrun", "--find", "clang")),
			bun: digest(process.execPath),
		},
		release: fileHashes(
			release,
			["SHA256SUMS", archive].flatMap((name) => [name, `${name}.minisig`]),
		),
		mirror,
		sources: sha256(sources.join("\n")),
	};
}

interface RecordedRun {
	chunkings: string[];
	cores: { reference: Record<string, { state: { replies: string } }> };
	keys: { reference: unknown[] };
	reference: { build_info: unknown };
}

/** The fixture pin binds every name to its input. Only the historical run supplies expected states. */
function checkSavedCases(
	run: RecordedRun,
	cases: ReplayCase[],
	reflow: ReplayCase[],
) {
	assert.equal(
		fixtureDigest(cases),
		operationsDigest,
		"Unreviewed comparison receipt inputs",
	);
	const inputs = new Map(cases.map(({ name, input }) => [name, input]));
	const expected = Object.entries(run.cores.reference).flatMap(
		([stream, recorded]) => {
			const state = sha256(canonicalJson(recorded.state));
			const replies = expectedReplies(stream, recorded.state.replies);
			const candidate = sha256(canonicalJson({ ...recorded.state, replies }));
			return run.chunkings.map((chunk) => {
				const name = `${stream}/${chunk}`;
				const input = inputs.get(name);
				assert(input, name);
				return { name, input, state, candidate };
			});
		},
	);
	assert.equal(compareCases(expected, cases), 390);
	assert.equal(compareReflow(run.chunkings, reflow, reflowDigest), 20);
}

function checkSavedDrivers(
	run: RecordedRun,
	reference: Driver["receipt"],
	candidate: Driver["receipt"],
) {
	assert.deepEqual(reference.info, run.reference.build_info);
	assert.equal(candidate.info.version, pin.version);
	assert.equal(candidate.library, pin.macos.library);
	assert.equal(candidate.headers, pin.macos.headers);
	assert.equal(reference.ghostty, 0);
	assert.equal(candidate.yen, 0);
	assert(reference.yen > 0 && candidate.ghostty > 0);
	for (const side of [reference, candidate]) {
		for (const digest of [side.driver, side.library, side.headers])
			assert.match(digest, /^[a-f0-9]{64}$/);
		assert.equal(side.keyInput, keyDigest);
		assert.equal(side.keyOutput, sha256(JSON.stringify(run.keys.reference)));
		assert.equal(side.cell.input, probeInput);
		assert.equal(
			side.cell.state,
			"798b1ad709ba8b82ec1602ea1ac105b86ebaa2c9f6e8ab0eb4826dad0dbffd98",
		);
	}
}

/** Whether a finished comparison read exactly what a new one would read. */
export function comparisonHolds(receipt: string, release: string) {
	const saved = JSON.parse(readFileSync(receipt, "utf8"));
	for (const [rows, count] of [
		[saved.cases, 390],
		[saved.reflow, 20],
	] as const) {
		assert(
			Array.isArray(rows) &&
				rows.length === count &&
				rows.every((row) => row?.reference && row.candidate),
			"Incomplete comparison receipt",
		);
	}
	// MIRROR_ENTRIES belongs to the historical build, never to the receipt under review.
	const mirror = [
		"build.zig",
		"build.zig.zon",
		"src",
		"include",
		"pkg",
		"vendor",
		"zig-pkg",
		"dist",
		"deps",
	];
	assert.deepEqual(
		saved.inputs?.mirror,
		mirror,
		"Incomplete comparison receipt mirror",
	);
	if (!isDeepStrictEqual(comparisonInputs(release, mirror), saved.inputs))
		return false;
	assert.equal(
		saved.operationsDigest,
		operationsDigest,
		"Wrong comparison receipt inputs",
	);
	assert.equal(
		saved.reflowDigest,
		reflowDigest,
		"Wrong comparison receipt reflow",
	);
	assert.equal(saved.baseline, baseline, "Wrong comparison receipt baseline");
	const blob = historicalBlob(snapshot);
	for (const path of files)
		assert.equal(
			saved.hashes[path],
			sha256(path === snapshot ? blob : historicalBlob(path)),
			path,
		);
	const run: RecordedRun = JSON.parse(blob.toString("utf8"));
	checkSavedCases(run, saved.cases, saved.reflow);
	checkSavedDrivers(run, saved.reference, saved.candidate);
	assert.equal(saved.sums, pin.signed.SHA256SUMS?.sha256);
	assert.equal(saved.zip, pin.signed[archive]?.sha256);
	assert.equal(saved.patchedDriver, patchedDriverDigest);
	assert.match(saved.provenance, /^[a-f0-9]{64}$/);
	return true;
}

async function main() {
	const [input, parent, ...extras] = process.argv.slice(2);
	assert(
		input && parent && !extras.length,
		"Expected release directory and ignored audit directory",
	);
	const root = workspace(parent);
	console.log("VT work", root);
	const hashes = restore(root);
	const h = await load(root);
	const inputs = comparisonInputs(resolve(input), h.build.MIRROR_ENTRIES);
	const release = intake(root, resolve(input), h);
	const saved = JSON.parse(readFileSync(join(root, snapshot), "utf8"));
	assert.equal(hashes[driverSource], saved.driver_sha256);
	const zig = realpathSync(Bun.which("zig") ?? "");
	assert.equal(exec(zig, "version"), saved.reference.zig);
	console.log(`Signed ${pin.version} inputs verified`);
	const built = referenceBuild(root, zig, h);
	const p = built.provenance;
	assert.equal(p.inputs, saved.reference.inputs);
	assert.equal(p.in_app_engine, saved.reference.inputs_in_app_engine);
	assert.deepEqual(p.library_only, saved.reference.library_only_inputs);
	assert.deepEqual(
		p.terminal_options
			.trim()
			.split("\n")
			.filter((l: string) => l.startsWith("pub const") && !l.includes("enum")),
		saved.reference.terminal_options,
	);
	execFileSync("/usr/bin/patch", ["-f", "-F", "0", "-p1", "-i", driverPatch], {
		cwd: root,
	});
	const patchedDriver = digest(join(root, driverSource));
	assert.equal(patchedDriver, patchedDriverDigest);
	writeFileSync(
		join(root, "cell.yrp"),
		h.chunks.encodeOps(20, 4, [{ write: cellProbe }]),
		{ flag: "wx" },
	);
	const reference = driver(root, h, built, "reference");
	const candidate = driver(root, h, release, "candidate");
	assert.deepEqual(reference.receipt.info, saved.reference.build_info);
	assert.deepEqual(reference.keys, saved.keys.reference);
	assert.deepEqual(candidate.keys, reference.keys);
	assert.deepEqual(candidate.receipt.cell, reference.receipt.cell);
	assert.equal(reference.receipt.keyInput, candidate.receipt.keyInput);
	const { cases, reflow } = matrix(root, h, reference, candidate);
	for (const [name, hash] of Object.entries(hashes))
		assert.equal(
			digest(join(root, name)),
			name === driverSource ? patchedDriver : hash,
			name,
		);
	assert.deepEqual(
		comparisonInputs(resolve(input), h.build.MIRROR_ENTRIES),
		inputs,
	);
	for (const driver of [reference, candidate])
		assert.equal(digest(driver.binary), driver.receipt.driver);
	verifyInput(join(root, "cell.yrp"), probeInput);
	verifyInput(join(root, "candidate.yrk"), keyDigest);
	verifyInput(join(root, "reference.yrk"), keyDigest);
	for (const [index, row] of [...cases, ...reflow].entries())
		verifyInput(join(root, `${index}.yrp`), row.input);
	const receipt = {
		operationsDigest,
		reflowDigest,
		reflow,
		inputs,
		baseline,
		hashes,
		patchedDriver,
		reference: reference.receipt,
		candidate: candidate.receipt,
		sums: release.sums,
		zip: release.zip,
		provenance: digest(join(root, "provenance.json")),
		cases,
	};
	writeFileSync(join(root, "verified.json"), JSON.stringify(receipt, null, 2), {
		flag: "wx",
	});
	console.log(
		"RAN|vt-replay|paired=" +
			cases.length +
			" key_cells=" +
			candidate.keys.flat().length +
			" cell=65 reviewed=printer-status reflow=" +
			reflow.length,
	);
}
if (import.meta.main) await main();
