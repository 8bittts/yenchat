// Which terminal engine each executable of an app bundle links
// (`_docs/16-rebuild.md` → zmx and linked engines). For every Mach-O file, read
// its external symbols (`nm -g`, arm64 slice), its linked libraries (`otool -L`)
// and the engine marker strings in its bytes, classify the engines it holds
// and apply the rules of `lib/linked-engines.ts`: one engine in the main
// executable, one in zmx, none elsewhere, never two in one file, and no
// imported engine symbol the released headers do not declare.
//
// It writes nothing and executes no file of the bundle. `08-candidate-gates.ts`
// runs it as the `linked-engines` gate and records what it says.
//
// Usage: bun scripts/rebuild/68-linked-engines.ts --bundle <App.app> [--built <App.app>]
// `--built` is the same app before the release stripped the names of its main
// executable, which say which engine that file links.
// Prints RAN|linked-engines|..., or a FAIL line for each problem and exits 1.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { machoFiles } from "./lib/build-maps";
import { setRows } from "./lib/exit-data";
import { mustRun, REPO_ROOT } from "./lib/host";
import {
	embedderNames,
	type FileFacts,
	judge,
	markersIn,
	parseNm,
	parseOtoolL,
	type Role,
	roleOf,
	type Surfaces,
} from "./lib/linked-engines";
import { vtPin } from "./lib/vt-pin";

/** The engine and the released library have independent pins. */
export function surfaces(root: string = REPO_ROOT): Surfaces {
	const rows = setRows(root, "host-surface");
	const { functions } = vtPin(root).macos;
	if (
		!Array.isArray(functions) ||
		!functions.length ||
		functions.some(
			(name, i) =>
				typeof name !== "string" ||
				!/^ghostty_[a-z0-9_]+$/.test(name) ||
				(i > 0 && name <= (functions[i - 1] as string)),
		)
	)
		throw new Error("Invalid released function list");
	const released = new Set<string>(functions);
	const embedder = embedderNames(
		rows
			.filter((r) => r.kind === "app-function")
			.map(({ name }) => ({
				name: String(name),
				mirror_name: String(name).replace(/^ghostty_/, "yen_"),
			})),
		released,
	);
	if (embedder.size === 0) throw new Error("host-surface has no functions");
	return { embedder, released };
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

/** The build that a Mach-O file is of. */
export function arm64UUID(output: string): string {
	const uuid =
		/^UUID: ([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}) \(arm64\) /.exec(
			output,
		)?.[1];
	if (!uuid || !/[1-9A-F]/.test(uuid) || output.trimEnd().includes("\n"))
		throw new Error("expected one arm64 UUID for the app executable");
	return uuid;
}

const uuidOf = (path: string): string =>
	arm64UUID(mustRun("dwarfdump", ["--uuid", "--arch=arm64", path]));

/** The facts of one Mach-O file, read from its arm64 slice; `named` is the same file with its names, and `hidden` reads its private functions too. */
export function factsOf(
	path: string,
	rel: string,
	role: Role,
	named = path,
	hidden = false,
): FileFacts {
	if (named !== path && uuidOf(named) !== uuidOf(path))
		throw new Error(`${rel}: the app as built is of another build`);
	return {
		path: rel,
		role,
		symbols: parseNm(
			mustRun("nm", [...(hidden ? [] : ["-g"]), "-arch", "arm64", named]),
			hidden,
		),
		dylibs: parseOtoolL(mustRun("otool", ["-arch", "arm64", "-L", path])),
		markers: markersIn(new Uint8Array(readFileSync(path))),
	};
}

/** Every Mach-O file of a bundle with its facts. */
function bundleFacts(app: string, built: string): FileFacts[] {
	const info = JSON.parse(
		mustRun("plutil", [
			"-convert",
			"json",
			"-o",
			"-",
			join(app, "Contents/Info.plist"),
		]),
	) as { CFBundleExecutable: string };
	const files = machoFiles(app, walk(app));
	if (files.length === 0) throw new Error(`${app} holds no Mach-O file`);
	return files.map((rel) => {
		const role = roleOf(rel, info.CFBundleExecutable);
		const named = join(role === "app-main" ? built : app, rel);
		return factsOf(join(app, rel), rel, role, named);
	});
}

function main(): void {
	const { values } = parseArgs({
		args: process.argv.slice(2),
		options: {
			bundle: { type: "string", multiple: true },
			built: { type: "string", multiple: true },
		},
	});
	const [app] = values.bundle ?? [];
	if (!app || values.bundle?.length !== 1)
		throw new Error("expected one --bundle <App.app>");
	if (values.built && (values.built.length !== 1 || !values.built[0]))
		throw new Error("expected one --built <App.app> when supplied");
	const built = values.built?.[0] ?? app;
	const files = bundleFacts(app, built);
	const verdicts = judge(files, surfaces());
	const found = verdicts.flatMap((v) =>
		v.problems.map((p) => `${v.path}: ${p}`),
	);
	for (const p of found) console.error(`FAIL ${p}`);
	for (const v of verdicts)
		console.log(`${v.path}\t${v.role}\t${v.families.join(",") || "-"}`);
	const receipt = `files=${files.length} problems=${found.length}`;
	if (found.length > 0) {
		console.error(`FAIL|linked-engines|${receipt}`);
		process.exit(1);
	}
	console.log(`RAN|linked-engines|${receipt}`);
}

if (import.meta.main) main();
