// The direct pane as static libraries: YenVT, the signed libghostty-vt release
// and the shader translator. The comparison build also holds YENKit.
// Nothing here reads the engine tree.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { signedRelease } from "../../49-vendor-vt";
import { factsOf } from "../68-linked-engines";
import { shaderLibraryReady } from "../141-shader-library";
import { mustRun, REPO_ROOT } from "./host";
import {
	classify,
	type Family,
	type FileFacts,
	type Surfaces,
} from "./linked-engines";
import { vtConditions } from "./vt-debug";
import {
	assertCopy,
	headerDigest,
	headerFunctions,
	verifyInput,
} from "./vt-inputs";
import { releaseZip, SLICE, type VTPin, vtPin } from "./vt-pin";

/** The one framework that the app ships. */
const FRAMEWORKS = ["@rpath/Sparkle.framework/Versions/B/Sparkle"];
const TARGET = ["-target", "arm64-apple-macosx27.0"];
const SHA256SUMS = "SHA256SUMS";

export interface StaticLink {
	version: string;
	includes: string[];
	archives: string[];
	withEngine?: true;
}

/** Unpack the pinned release from the given folder, `VT_RELEASE` or the vendor cache, into `work/release` and return its macOS files. */
export function releaseSlice(
	pin: VTPin,
	work: string,
	release?: string,
): string {
	const zip = releaseZip(pin);
	const from =
		release ||
		process.env.VT_RELEASE ||
		signedRelease(pin.version, pin.publicKey, [zip, `${zip}.minisig`]);
	const copy = join(work, "release");
	mkdirSync(copy);
	for (const name of [SHA256SUMS, zip]) {
		const want = pin.signed[name];
		assert(want, `No pin for ${name}`);
		for (const [file, digest] of [
			[name, want.sha256],
			[`${name}.minisig`, want.signature],
		] as const) {
			cpSync(join(from, file), join(copy, file));
			verifyInput(join(copy, file), digest);
		}
	}
	mustRun("/usr/bin/unzip", ["-q", join(copy, zip), "-d", copy]);
	const slice = join(copy, SLICE);
	assertCopy(slice);
	verifyInput(join(slice, "libghostty-vt.a"), pin.macos.library);
	assert.equal(headerDigest(join(slice, "Headers")), pin.macos.headers);
	assert.deepEqual(
		headerFunctions(join(slice, "Headers")),
		pin.macos.functions,
	);
	return slice;
}

const LIBRARY = "libYenVT.a";

/** What an app links and includes from the static libraries in `work`. */
export function staticLink(
	work: string,
	version: string,
	shader: string,
): StaticLink {
	const slice = join(work, "release", SLICE);
	return {
		version,
		includes: [
			join(work, "modules"),
			join(work, "Sources/YenVTPTY/include"),
			join(slice, "Headers"),
			join(dirname(shader), "Headers"),
		],
		archives: [join(work, LIBRARY), join(slice, "libghostty-vt.a"), shader],
	};
}

/** Build libYenVT.a in the empty folder `work` and name what an app links and includes. */
export async function buildStatic(
	work: string,
	release?: string,
): Promise<StaticLink> {
	mkdirSync(work);
	const pin = vtPin();
	releaseSlice(pin, work, release);
	const shader = await shaderLibraryReady();
	const sources = join(work, "Sources");
	cpSync(join(REPO_ROOT, "yen-vt/Sources"), sources, { recursive: true });
	assertCopy(sources);
	const pane = join(sources, "YenVT");
	writeFileSync(
		join(pane, "VTRelease.generated.swift"),
		`enum VTRelease { static let version = "${pin.version}" }\n`,
		{ flag: "wx" },
	);
	const headers = join(sources, "YenVTPTY/include");
	writeFileSync(
		join(headers, "module.modulemap"),
		'module YenVTPTY { header "yen_vt_pty.h" export * }\n',
		{ flag: "wx" },
	);
	const object = join(work, "pty.o");
	mustRun("/usr/bin/clang", [
		...TARGET,
		"-O2",
		"-g",
		`-ffile-prefix-map=${work}=.`,
		"-I",
		headers,
		"-c",
		join(sources, "YenVTPTY/yen_vt_pty.c"),
		"-o",
		object,
	]);
	const modules = join(work, "modules");
	mkdirSync(modules);
	const link = staticLink(work, pin.version, shader);
	const files = readdirSync(pane)
		.filter((name) => name.endsWith(".swift"))
		.sort()
		.map((name) => join(pane, name));
	mustRun("/usr/bin/swiftc", [
		...TARGET,
		...["-swift-version", "6", "-O", "-whole-module-optimization", "-g"],
		...["-parse-as-library", "-emit-library", "-static"],
		...["-emit-module", "-emit-module-path"],
		join(modules, "YenVT.swiftmodule"),
		"-no-serialize-debugging-options",
		...["-module-name", "YenVT"],
		...["-file-prefix-map", `${work}=.`],
		...["-module-cache-path", join(work, "module-cache")],
		...link.includes.flatMap((path) => ["-I", path]),
		...files,
		object,
		"-o",
		join(work, LIBRARY),
	]);
	return link;
}

// The two Zig libraries share dependencies. Keep each one's definitions local
// so a call from one renderer cannot bind to the other's copy.
export function comparisonLink(link: StaticLink, work: string): StaticLink {
	const [swift, vt, shader] = link.archives;
	assert(swift && vt && shader && link.archives.length === 3);
	const object = join(work, "vt.o");
	mustRun("/usr/bin/ld", [
		"-r",
		"-arch",
		"arm64",
		"-platform_version",
		"macos",
		"27.0",
		"27.0",
		"-exported_symbol",
		"_ghostty_*",
		"-all_load",
		vt,
		"-o",
		object,
	]);
	const names = mustRun("/usr/bin/nm", ["-gjU", object]).trim().split("\n");
	assert(
		names.includes("_ghostty_terminal_new") &&
			names.every((n) => n.startsWith("_ghostty_")),
		"The comparison must isolate VT dependencies",
	);
	return { ...link, archives: [swift, object, shader], withEngine: true };
}

export function comparisonReady(facts: FileFacts): boolean {
	const { defined } = facts.symbols;
	return (
		defined.has("yen_init") &&
		defined.has("ghostty_terminal_new") &&
		[...defined].some((n) => n.startsWith("$s5YenVT8HostPaneC")) &&
		facts.dylibs.length > 0 &&
		facts.dylibs.every(systemOrBundled)
	);
}
function systemOrBundled(path: string): boolean {
	return (
		/^\/(?:usr\/lib|System\/Library)\//.test(path) || FRAMEWORKS.includes(path)
	);
}

/** The settings that link the app with the static libraries. */
export function staticSettings(link: StaticLink): string[] {
	for (const path of [...link.archives, ...link.includes])
		assert.match(path, /^\/[a-zA-Z0-9_./ -]+$/);
	const quoted = (paths: string[], flag = "") =>
		paths.map((path) => `${flag}"${path}"`).join(" ");
	return [
		"ENABLE_DEBUG_DYLIB=NO",
		`OTHER_SWIFT_FLAGS=$(inherited) ${vtConditions(true)}${link.withEngine ? "" : " -D YEN_WITHOUT_ENGINE"} ${quoted(link.includes, "-I ")}`,
		`OTHER_LDFLAGS=$(inherited) ${quoted(link.archives)} -lc++`,
	];
}

/** The facts of an app without the engine, whose hidden functions count. */
export const staticFacts = (path: string, name: string): FileFacts =>
	factsOf(path, name, "app-main", path, true);

/** The engines of a built app and why they are not the released library alone. */
export function staticApp(
	app: string,
	names: Surfaces,
): { engines: Family[]; findings: string[] } {
	const facts = staticFacts(join(app, "Contents/MacOS/yen"), "yen");
	return {
		engines: classify(facts, names).families,
		findings: staticFindings(facts, names, FRAMEWORKS),
	};
}

/** Why an executable does not hold the released library as its only engine; `own` names the frameworks its bundle ships. */
export function staticFindings(
	facts: FileFacts,
	surfaces: Surfaces,
	own: string[] = [],
): string[] {
	assert(
		surfaces.embedder.size > 0 && surfaces.released.size > 0,
		"No engine names to compare",
	);
	const { families, private_imports } = classify(facts, surfaces);
	const engines = families.filter((family) => family !== "release-static");
	return [
		...(families.includes("release-static")
			? []
			: ["the released library is not linked in"]),
		...engines.map((family) => `another engine is linked: ${family}`),
		...private_imports.map((name) => `private engine import: ${name}`),
		...facts.dylibs
			.filter(
				(path) =>
					!/^\/(?:usr\/lib|System\/Library)\//.test(path) &&
					!own.includes(path),
			)
			.map((path) => `library outside the system: ${path}`),
	];
}
