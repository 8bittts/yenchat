// Read the build description Xcode wrote for the reference build
// (`macos/build/XCBuildData/<id>.xcbuilddata/manifest.json`) and turn each
// task that reads project sources into the files it read, relative to the
// generated tree. The description lists every task of the build, not only the
// ones that ran, so it is the target build graph rather than a directory scan.

import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { join, relative } from "node:path";

export interface XcodeTaskInput {
	/** Path relative to the generated tree (`yen-terminal/ghostty`). */
	path: string;
	/** `<target>:<role>`, for example `YEN:swift` or `DockTilePlugin:asset-catalog`. */
	unit: string;
}

export interface XcodeGraph {
	buildDescription: string;
	/** Absolute root the build ran in; never written to a committed file. */
	buildRoot: string;
	targets: string[];
	configuration: string;
	inputs: XcodeTaskInput[];
	/** Task descriptions with paths made relative, one per non-trivial task. */
	tasks: string[];
	/** Paths outside the tree (SDK, Swift packages), counted but not listed. */
	outsideInputs: number;
	/** Sources the build generated in its own output folder, such as asset symbols. */
	generatedSources: string[];
}

interface Command {
	tool?: string;
	description?: string;
	inputs?: string[];
	outputs?: string[];
}

const BUILD_DATA = "macos/build/XCBuildData";

function descriptionDir(tree: string): string {
	const dir = join(tree, BUILD_DATA);
	const found = readdirSync(dir).filter((name) =>
		name.endsWith(".xcbuilddata"),
	);
	if (found.length !== 1) {
		throw new Error(
			`expected one build description in ${BUILD_DATA}, found ${found.length}`,
		);
	}
	return join(dir, found[0] as string);
}

/** Which target a task belongs to, read from the build-intermediates path or product. */
function targetOf(text: string): string {
	const match =
		/\/([A-Za-z]+)\.build\/Objects-normal\//.exec(text) ??
		/ReleaseLocal\/([A-Za-z]+)\.build\//.exec(text) ??
		/ReleaseLocal\/([A-Za-z]+)\.(?:app|plugin)\b/.exec(text);
	return match?.[1] ?? "unknown";
}

function roleOf(command: Command): string | null {
	const description = command.description ?? "";
	if (command.tool === "swift-driver-compilation") return "swift";
	if (command.tool === "ccompile") return "objc";
	if (description.startsWith("CompileXIB ")) return "xib";
	if (
		command.tool === "link-assetcatalog" &&
		description.startsWith("LinkAssetCatalog ")
	)
		return "asset-catalog";
	if (command.tool === "info-plist-processor") return "info-plist";
	if (command.tool === "process-product-entitlements") return "entitlements";
	if (description.startsWith("CpResource ")) return "resource";
	if (description.startsWith("PhaseScriptExecution ")) return "script-phase";
	return null;
}

function listTree(root: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(root)) {
		const path = join(root, name);
		if (statSync(path).isDirectory()) out.push(...listTree(path));
		else out.push(path);
	}
	return out;
}

/** A task input as tree-relative files; a directory input expands to its files. */
function expandInput(
	tree: string,
	buildRoot: string,
	input: string,
): string[] | null {
	if (input.startsWith("<")) return [];
	const clean = input.replace(/\/$/, "");
	if (!clean.startsWith(`${buildRoot}/`)) return null;
	const rel = clean.slice(buildRoot.length + 1);
	if (rel.startsWith("macos/build/") || rel.startsWith("zig-out/")) return [];
	const local = join(tree, rel);
	if (!existsSync(local))
		throw new Error(`build input missing from the tree: ${rel}`);
	if (!statSync(local).isDirectory()) return [rel];
	return listTree(local).map((path) => relative(tree, path));
}

function swiftFileList(
	tree: string,
	buildRoot: string,
	target: string,
): string[] {
	const list = join(
		tree,
		`macos/build/YEN.build/ReleaseLocal/${target}.build/Objects-normal/arm64/${target}.SwiftFileList`,
	);
	return readFileSync(list, "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => {
			if (!line.startsWith(`${buildRoot}/`))
				throw new Error(`${target}.SwiftFileList entry outside the tree`);
			return line.slice(buildRoot.length + 1).replace(/\\ /g, " ");
		});
}

function buildRootOf(dir: string): {
	buildRoot: string;
	configuration: string;
} {
	const request = JSON.parse(
		readFileSync(join(dir, "build-request.json"), "utf8"),
	) as {
		containerPath: string;
		parameters: { configurationName: string };
	};
	const buildRoot = request.containerPath.replace(
		/\/macos\/YEN\.xcodeproj$/,
		"",
	);
	if (buildRoot === request.containerPath)
		throw new Error("unexpected build container path");
	return { buildRoot, configuration: request.parameters.configurationName };
}

/** Record one task that reads project sources; returns its target. */
function addCommand(
	tree: string,
	graph: XcodeGraph,
	command: Command,
	role: string,
): string {
	const description = command.description ?? "";
	const target = targetOf(
		`${description} ${(command.outputs ?? []).join(" ")}`,
	);
	graph.tasks.push(
		`${target}:${role} ${description.split(graph.buildRoot).join("")}`.slice(
			0,
			200,
		),
	);
	const files =
		role === "swift" ? swiftFileList(tree, graph.buildRoot, target) : null;
	const inputs = files ?? collectInputs(tree, graph.buildRoot, command, graph);
	for (const path of inputs) {
		if (path.startsWith("macos/build/")) graph.generatedSources.push(path);
		else graph.inputs.push({ path, unit: `${target}:${role}` });
	}
	return target;
}

export function readXcodeGraph(tree: string): XcodeGraph {
	const dir = descriptionDir(tree);
	const { buildRoot, configuration } = buildRootOf(dir);
	const manifest = JSON.parse(
		readFileSync(join(dir, "manifest.json"), "utf8"),
	) as {
		commands: Record<string, Command>;
	};
	const graph: XcodeGraph = {
		buildDescription: relative(tree, dir),
		buildRoot,
		targets: [],
		configuration,
		inputs: [],
		tasks: [],
		outsideInputs: 0,
		generatedSources: [],
	};
	const targets = new Set<string>();
	for (const command of Object.values(manifest.commands)) {
		const role = roleOf(command);
		if (role) targets.add(addCommand(tree, graph, command, role));
	}
	for (const target of targets) {
		for (const path of dependencyInputs(tree, buildRoot, target)) {
			graph.inputs.push({
				path,
				unit: `${target}:${path.endsWith(".swift") ? "swift" : "header"}`,
			});
		}
	}
	graph.targets = [...targets].sort();
	graph.tasks.sort();
	graph.generatedSources = [...new Set(graph.generatedSources)].sort();
	return graph;
}

/**
 * Files the compilers reported reading (`Objects-normal/arm64/*.d`). Engine
 * headers arrive through the engine framework the build copied into
 * `macos/build/ReleaseLocal/include`; each maps to the `include/` file it is
 * a byte copy of, and a copy that differs fails.
 */
/**
 * The build root as Xcode recorded it and as the compilers record it: Zig and
 * clang's dependency files resolve symbolic links (`/var` is `/private/var`),
 * while Xcode keeps the path it was given.
 */
export function buildRootSpellings(buildRoot: string): string[] {
	const resolved = existsSync(buildRoot) ? realpathSync(buildRoot) : buildRoot;
	return [...new Set([buildRoot, resolved])];
}

export function dependencyInputs(
	tree: string,
	buildRoot: string,
	target: string,
): string[] {
	const dir = join(
		tree,
		`macos/build/YEN.build/ReleaseLocal/${target}.build/Objects-normal/arm64`,
	);
	if (!existsSync(dir)) return [];
	const found = new Set<string>();
	const roots = buildRootSpellings(buildRoot);
	for (const name of readdirSync(dir).filter((n) => n.endsWith(".d"))) {
		const text = readFileSync(join(dir, name), "utf8").replace(/\\\n/g, " ");
		for (const raw of text.split(/(?<!\\) /)) {
			const path = raw.trim().replace(/\\ /g, " ").replace(/:$/, "");
			const root = roots.find((r) => path.startsWith(`${r}/`));
			if (!root) continue;
			const rel = path.slice(root.length + 1);
			const copied = /^macos\/build\/ReleaseLocal\/include\/(.+)$/.exec(rel);
			if (copied) found.add(engineHeader(tree, rel, `include/${copied[1]}`));
			else if (!rel.startsWith("macos/build/")) found.add(rel);
		}
	}
	return [...found].sort();
}

function engineHeader(tree: string, copy: string, source: string): string {
	const a = readFileSync(join(tree, copy));
	const b = existsSync(join(tree, source))
		? readFileSync(join(tree, source))
		: null;
	if (!b || !a.equals(b))
		throw new Error(`${copy} is not a byte copy of ${source}`);
	return source;
}

function collectInputs(
	tree: string,
	buildRoot: string,
	command: Command,
	graph: XcodeGraph,
): string[] {
	const out: string[] = [];
	for (const input of command.inputs ?? []) {
		const files = expandInput(tree, buildRoot, input);
		if (files === null) graph.outsideInputs += 1;
		else out.push(...files);
	}
	return out;
}
