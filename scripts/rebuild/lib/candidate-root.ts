// The candidate clean root (`_docs/16-rebuild.md` → Clean-root builds and
// maps → Candidate root): the rule that admits an engine library rebuilt in
// a clean root, and the files the candidate records live in.
//
// The tracked build declares the engine artifact by size and SHA-256
// (`yen-app/engine.json`). An engine built in another folder holds that
// folder's path in its debug and file-name strings, so its library cannot
// carry the declared digest. `54-tracked-build.ts --admit-rebuilt-engine`
// accepts such a library only when every other artifact file is byte-equal
// to the declaration and the library holds the same archive members with the
// same symbol names and kinds as the declared one, whose facts
// `86-candidate-root.ts --engine-structure` records beside the declaration.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { ENGINE_FILE, type EngineDecl, engineOnDisk } from "./tracked-host";

export const CANDIDATE_DIR = "rebuild/build/candidate";
/** The declared library's member and symbol facts. */
export const ENGINE_STRUCTURE = `${CANDIDATE_DIR}/engine-structure.json`;
/** The library inside the engine artifact. */
export const ENGINE_LIBRARY = "macos-arm64/libyen-internal.a";

/** What the admission rule compares of one static library. */
export interface LibraryStructure {
	/** The file the facts were read from, by size and SHA-256. */
	size: number;
	sha256: string;
	/** Archive member names in archive order. */
	members: number;
	members_sha256: string;
	/** `nm -A -P` lines as `[member]: name kind`, without values, sizes and local label numbers. */
	symbols: number;
	symbols_sha256: string;
}

/**
 * One `nm -A -P` line without the archive path and the trailing value and
 * size: `lib.a[x.o]: _sym T 1f0 20` gives `[x.o]: _sym T`. Names may hold
 * spaces; the name is the shortest text before a kind letter that only hex
 * values follow, because a value such as `c` is also a kind letter. Null for
 * a line that is not a symbol line.
 */
export function symbolLine(line: string): string | null {
	const m =
		/^.*?(\[[^\]]+\]): (.+?) ([A-Za-z?-])(?: [0-9a-f]+)?(?: [0-9a-f]+)?$/.exec(
			line,
		);
	return m ? `${m[1]}: ${m[2]} ${m[3]}` : null;
}

/**
 * A symbol line with each assembler-local anonymous label (`l___anon_<n>`)
 * renamed `l___anon_#`: Zig numbers these per build (measured: the engine's
 * `compiler_rt.o` labels shift by 2^25 between two builds of one source), so
 * they are compared by count per member and kind, not by number.
 */
export function withoutLabelNumbers(line: string): string {
	return line.replace(/\bl___anon_\d+\b/g, "l___anon_#");
}

function run(cmd: string, args: string[]): string {
	const r = spawnSync(cmd, args, {
		encoding: "utf8",
		maxBuffer: 512 * 1024 * 1024,
	});
	if (r.status !== 0)
		throw new Error(`${cmd} exited ${r.status}: ${(r.stderr ?? "").trim()}`);
	return r.stdout ?? "";
}

/** The member and symbol facts of a static library, read with `ar` and `nm`. */
export function libraryStructure(path: string): LibraryStructure {
	const members = run("/usr/bin/ar", ["-t", path])
		.split("\n")
		.filter((l) => l.length > 0);
	const symbols = run("/usr/bin/nm", ["-A", "-P", path])
		.split("\n")
		.filter((l) => l.length > 0)
		.map(symbolLine);
	const unread = symbols.filter((s) => s === null).length;
	if (unread > 0) throw new Error(`nm: ${unread} lines were not symbol lines`);
	const lines = (symbols as string[]).map(withoutLabelNumbers).sort();
	if (members.length === 0 || lines.length === 0)
		throw new Error(`${path}: no member or no symbol was read`);
	return {
		size: statSync(path).size,
		sha256: sha256(readFileSync(path)),
		members: members.length,
		members_sha256: sha256(members.join("\n")),
		symbols: lines.length,
		symbols_sha256: sha256(lines.join("\n")),
	};
}

/**
 * Why the checkout does not hold the library its `yen-app/engine.json`
 * declares, or an empty list. `86` compares the library the root builds with
 * these bytes, so without them the receipt is no evidence.
 */
export function declaredLibraryFindings(
	root: string,
	decl: EngineDecl,
): string[] {
	const path = join(decl.artifact, ENGINE_LIBRARY);
	const want = decl.files.find((f) => f.path === ENGINE_LIBRARY)?.sha256;
	const full = join(root, path);
	const have = existsSync(full) ? sha256(readFileSync(full)) : null;
	if (want !== undefined && have === want) return [];
	return [
		`this checkout does not hold the engine library ${ENGINE_FILE} declares (${path} ${have ? `has digest ${have}` : "is missing"}): build the engine, declare it and commit the declaration first`,
	];
}

/** How the library was admitted, with every finding that refuses the artifact. */
export interface Admission {
	library: "equal" | "structure" | "refused";
	findings: string[];
}

function fileFindings(decl: EngineDecl, disk: EngineDecl): string[] {
	const want = new Map(decl.files.map((f) => [f.path, f]));
	const have = new Map(disk.files.map((f) => [f.path, f]));
	const out: string[] = [];
	for (const [path, f] of want) {
		const h = have.get(path);
		if (!h) out.push(`engine: missing file ${path}`);
		else if (
			path !== ENGINE_LIBRARY &&
			(h.sha256 !== f.sha256 || h.size !== f.size)
		)
			out.push(`engine: digest differs for ${path}, and only the library may`);
	}
	for (const path of have.keys())
		if (!want.has(path)) out.push(`engine: undeclared file ${path}`);
	return out;
}

function structureFindings(
	declaredLib: { size: number; sha256: string },
	builtLib: { size: number; sha256: string },
	declared: LibraryStructure | null,
	rebuilt: LibraryStructure | null,
): string[] {
	if (!declared) return ["engine: no structure record of the declared library"];
	if (!rebuilt) return ["engine: the rebuilt library's structure was not read"];
	const out: string[] = [];
	if (
		declared.sha256 !== declaredLib.sha256 ||
		declared.size !== declaredLib.size
	)
		out.push("engine: the structure record is not of the declared library");
	if (rebuilt.sha256 !== builtLib.sha256 || rebuilt.size !== builtLib.size)
		out.push("engine: the rebuilt structure is not of the library on disk");
	if (declared.members === 0 || declared.symbols === 0)
		out.push("engine: the structure record holds no member or no symbol");
	if (
		declared.members !== rebuilt.members ||
		declared.members_sha256 !== rebuilt.members_sha256
	)
		out.push("engine: the library's archive members differ");
	if (
		declared.symbols !== rebuilt.symbols ||
		declared.symbols_sha256 !== rebuilt.symbols_sha256
	)
		out.push("engine: the library's symbols differ");
	return out;
}

/**
 * Admit an engine artifact against its declaration: every file but the
 * library byte-equal, no file missing or added, and a library that is equal
 * or, when it differs, has the declared library's members and symbols.
 * `rebuilt` is read only when the library differs; pass a reader.
 */
export function engineAdmission(
	decl: EngineDecl,
	disk: EngineDecl,
	declared: LibraryStructure | null,
	rebuilt: () => LibraryStructure | null,
): Admission {
	if (decl.files.length === 0)
		return {
			library: "refused",
			findings: ["engine: the declaration lists no file"],
		};
	const findings = fileFindings(decl, disk);
	const want = decl.files.find((f) => f.path === ENGINE_LIBRARY);
	const have = disk.files.find((f) => f.path === ENGINE_LIBRARY);
	if (!want)
		findings.push(`engine: the declaration lists no ${ENGINE_LIBRARY}`);
	if (!want || !have) return { library: "refused", findings };
	if (want.sha256 === have.sha256 && want.size === have.size)
		return { library: findings.length > 0 ? "refused" : "equal", findings };
	findings.push(...structureFindings(want, have, declared, rebuilt()));
	return { library: findings.length > 0 ? "refused" : "structure", findings };
}

/** The structure record's shape: the declared library's facts, read from a tree whose library carries the declared digest. */
export interface StructureRecord {
	declaration: string;
	evidence: "executed";
	library: LibraryStructure;
}

/**
 * Admit the engine artifact under `inputs` (the tree itself, or a staged copy
 * of its inputs) against the tree's `yen-app/engine.json` and structure record
 * (`54-tracked-build.ts --admit-rebuilt-engine`).
 */
export function admitEngine(root: string, inputs = root): Admission {
	const decl = JSON.parse(
		readFileSync(join(root, ENGINE_FILE), "utf8"),
	) as EngineDecl;
	if (!existsSync(join(inputs, decl.artifact)))
		return {
			library: "refused",
			findings: [`engine: artifact missing: ${decl.artifact}`],
		};
	const record = join(root, ENGINE_STRUCTURE);
	const declared = existsSync(record)
		? (JSON.parse(readFileSync(record, "utf8")) as StructureRecord).library
		: null;
	return engineAdmission(
		decl,
		engineOnDisk(inputs, decl.artifact),
		declared,
		() => libraryStructure(join(inputs, decl.artifact, ENGINE_LIBRARY)),
	);
}
