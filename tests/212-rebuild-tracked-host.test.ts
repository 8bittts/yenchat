// The tracked host (`_docs/16-rebuild.md` → Tracked host): the committed
// project, copies and links agree with each other, and each check fails on
// the mistake it exists to catch. Offline: the
// only generated-tree predicate is guarded by requireGeneratedPath.

import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import {
	bundleModelFindings,
	catalogTargets,
	checkFindings,
	loadPlan,
	staleDerivations,
	upstreamBytes,
	writeHost,
} from "../scripts/rebuild/53-tracked-host";
import {
	compiledSwift,
	projectProblem,
	targetFindings,
} from "../scripts/rebuild/54-tracked-build";
import { registeredUnder } from "../scripts/rebuild/lib/app-registration";
import {
	ENGINE_LIBRARY,
	ENGINE_STRUCTURE,
	libraryStructure,
} from "../scripts/rebuild/lib/candidate-root";
import { sourceListFindings } from "../scripts/rebuild/lib/candidate-root-audit";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import {
	editEntries,
	MANIFEST_TSV,
	type ManifestEntry,
	parseManifestTsv,
	refreshManifest,
	renderManifestTsv,
} from "../scripts/rebuild/lib/host-inherited";
import { applyDiff, gitBlobId } from "../scripts/rebuild/lib/tracked-diff";
import {
	ASSET_SYMBOLS,
	agreementFindings,
	derivationPath,
	ENGINE_ARTIFACT,
	ENGINE_FILE,
	ENGINE_SHARE,
	ENGINE_SHARE_FILE,
	type EngineDecl,
	engineFindings,
	engineOnDisk,
	expectedSwift,
	GROUPS,
	HOST_DIR,
	type HostFile,
	hostPlan,
	INHERITED_DIR,
	linkTarget,
	OVERLAYS,
	PBXPROJ,
	REF_TREE,
	trackedSources,
} from "../scripts/rebuild/lib/tracked-host";
import { derivedName } from "../scripts/rebuild/lib/tracked-products";

const root = join(import.meta.dir, "..");
const loaded = loadPlan(root);
const scratch = mkdtempSync(join(tmpdir(), "yen-212-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function put(dir: string, path: string, data: string | Buffer = "// test\n") {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), data);
}

function git(dir: string, args: string[]): void {
	const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** Make `dir` a repository whose one commit holds everything in it. */
function commitAll(dir: string): void {
	git(dir, ["init", "-q"]);
	git(dir, ["add", "-A"]);
	git(dir, [
		"-c",
		"user.name=fixture",
		"-c",
		"user.email=fixture@localhost",
		"commit",
		"-q",
		"-m",
		"fixture",
	]);
}

/** A fixture root holding copies of the named host files. */
function fixture(name: string, files: HostFile[]): string {
	const dir = join(scratch, name);
	for (const f of files) {
		for (const p of [f.host, derivationPath(f.path)]) {
			let data: Buffer;
			try {
				data = readFileSync(join(root, p));
			} catch {
				continue;
			}
			put(dir, p, data);
		}
	}
	return dir;
}

test("the committed host agrees with its pins, its model and the engine headers", () => {
	const r = spawnSync(
		"bun",
		[join(root, "scripts/rebuild/53-tracked-host.ts"), "--check"],
		{
			cwd: root,
			encoding: "utf8",
			// The command has no opt-out: it passes without the generated tree too.
			env: { ...process.env, YEN_ALLOW_MISSING_VENDOR_TREE: "" },
		},
	);
	expect(`${r.status} ${r.stdout}${r.stderr}`).toMatch(
		/^0 [\s\S]*RAN\|tracked-host\|check files=\d+ .* findings=0\n$/,
	);
	const compared = requireGeneratedPath(
		join(root, REF_TREE),
		"the tracked-host agreement check",
		"rebuild the generated tree with /update-yen",
	);
	expect(r.stdout).toContain(` engine=${compared ? "compared" : "absent"} `);
}, 60_000);

describe.skipIf(process.platform !== "darwin")(
	"a rebuilt engine library",
	() => {
		const dir = join(scratch, "rebuilt-engine");
		const tree = join(dir, REF_TREE);
		const library = join(dir, ENGINE_ARTIFACT, ENGINE_LIBRARY);
		const must = (cmd: string, args: string[]) => {
			const r = spawnSync(cmd, args, { encoding: "utf8" });
			if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
		};

		/** The bytes of a library with one member, which defines `name` and holds the path of its build. */
		function build(from: string, name: string): Buffer {
			const work = mkdtempSync(join(scratch, "lib-"));
			const source = join(work, "engine.c");
			writeFileSync(
				source,
				`const char *${name}(void) { return "${from}"; }\n`,
			);
			const object = join(work, "engine.o");
			must("/usr/bin/clang", ["-c", source, "-o", object]);
			must("/usr/bin/ar", ["-rcs", join(work, "lib.a"), object]);
			return readFileSync(join(work, "lib.a"));
		}
		const findings = () => checkFindings(dir, tree).findings;
		let declared: Buffer;

		beforeAll(() => {
			for (const path of [
				"yen-app",
				"yen-terminal/overlays",
				"yen-terminal/customizations",
				"rebuild/host",
				"rebuild/tracked",
			]) {
				mkdirSync(dirname(join(dir, path)), { recursive: true });
				must("/bin/cp", ["-cRp", join(root, path), join(dir, path)]);
			}
			// The check asks only that each path of the bundle view exists.
			for (const v of loaded.model.bundle.scripts.flatMap((x) => x.view))
				if (!v.from.startsWith(REF_TREE) && !existsSync(join(dir, v.from)))
					put(dir, v.from, "x\n");
			for (const f of loaded.plan.filter((x) => x.cls === "engine-header"))
				for (const path of [`${REF_TREE}/${f.path}`, f.host])
					put(dir, path, "x\n");
			put(dir, `${ENGINE_ARTIFACT}/Info.plist`, "x\n");
			declared = build("/build/a", "yen_init");
			writeFileSync(library, declared);
			const share = JSON.parse(
				readFileSync(join(root, ENGINE_SHARE_FILE), "utf8"),
			) as EngineDecl;
			for (const f of share.files) put(dir, `${ENGINE_SHARE}/${f.path}`, "x\n");
			put(dir, ENGINE_FILE, canonicalJson(engineOnDisk(dir)));
			put(
				dir,
				ENGINE_SHARE_FILE,
				canonicalJson(engineOnDisk(dir, ENGINE_SHARE)),
			);
			put(
				dir,
				ENGINE_STRUCTURE,
				canonicalJson({
					declaration: ENGINE_FILE,
					evidence: "executed",
					library: libraryStructure(library),
				}),
			);
		}, 120_000);
		afterEach(() => writeFileSync(library, declared));

		test("the declared bytes pass", () => {
			expect(findings()).toEqual([]);
		});

		test("other bytes with the declared members and symbols pass", () => {
			const rebuilt = build("/build/b", "yen_init");
			expect(rebuilt.equals(declared)).toBe(false);
			writeFileSync(library, rebuilt);
			expect(findings()).toEqual([]);
		});

		test("a changed symbol fails", () => {
			writeFileSync(library, build("/build/a", "yen_start"));
			expect(findings()).toEqual(["engine: the library's symbols differ"]);
		});

		test("every other file of the artifact stays byte-equal", () => {
			writeFileSync(library, build("/build/b", "yen_init"));
			const path = "macos-arm64/Headers/module.modulemap";
			const file = join(dir, ENGINE_ARTIFACT, path);
			const data = readFileSync(file);
			writeFileSync(file, "y\n");
			const found = findings();
			writeFileSync(file, data);
			expect(found).toContain(`${ENGINE_FILE}: stale`);
			expect(found).toContain(
				`engine: digest differs for ${path}, and only the library may`,
			);
		});

		test("a declaration that is not the text --write gives fails", () => {
			const text = readFileSync(join(dir, ENGINE_FILE), "utf8");
			put(dir, ENGINE_FILE, `${text}\n`);
			const found = findings();
			put(dir, ENGINE_FILE, text);
			expect(found).toEqual([`${ENGINE_FILE}: stale`]);
		});

		test("--write records the bytes on disk, not the declared ones", () => {
			const text = readFileSync(join(dir, ENGINE_FILE), "utf8");
			writeFileSync(library, build("/build/b", "yen_init"));
			writeHost(dir, null);
			const written = readFileSync(join(dir, ENGINE_FILE), "utf8");
			put(dir, ENGINE_FILE, text);
			expect(written).not.toBe(text);
			expect(written).toBe(canonicalJson(engineOnDisk(dir)));
		});
	},
);

describe("negative controls", () => {
	const patched = loaded.plan.find(
		(f) => f.cls === "inherited-patched",
	) as HostFile;

	test("a patched copy whose derivation no longer applies fails", () => {
		const dir = fixture("derivation", [patched]);
		expect(
			agreementFindings({
				root: dir,
				plan: [patched],
				tree: null,
			}),
		).toEqual([]);
		const diff = join(dir, derivationPath(patched.path));
		const lines = readFileSync(diff, "utf8").split("\n");
		const i = lines.findIndex((l) => l.startsWith("+") && !l.startsWith("+++"));
		lines[i] = "+a line the copy does not hold";
		writeFileSync(diff, lines.join("\n"));
		const found = agreementFindings({
			root: dir,
			plan: [patched],
			tree: null,
		});
		expect(found.length).toBe(1);
		expect(found[0]).toStartWith(`${patched.path}: derivation`);
	});

	test("a patched copy whose derivation reverses to another blob fails", () => {
		const dir = fixture("reverse", [patched]);
		const p = join(dir, patched.host);
		writeFileSync(p, `${readFileSync(p, "utf8")}\n// one more line\n`);
		expect(
			agreementFindings({
				root: dir,
				plan: [patched],
				tree: null,
			}),
		).toEqual([
			`${patched.path}: derivation does not reverse to the pinned upstream blob`,
		]);
	});

	test("an engine artifact that is missing, or whose files are not the declared ones, fails", () => {
		const dir = join(scratch, "engine");
		const data = Buffer.from("engine");
		put(dir, "artifact/lib.a", data);
		const file = {
			path: "lib.a",
			size: data.length,
			sha256: createHash("sha256").update(data).digest("hex"),
		};
		const against = (files: EngineDecl["files"], artifact = "artifact") =>
			engineFindings(dir, { artifact, files });
		expect(against([file])).toEqual([]);
		expect(against([file], "absent")).toEqual([
			"engine: artifact missing: absent",
		]);
		expect(against([])).toEqual(["engine: the declaration lists no file"]);
		expect(against([{ ...file, sha256: "0".repeat(64) }])).toEqual([
			"engine: digest differs for lib.a",
		]);
		expect(against([file, { ...file, path: "other.a" }])).toEqual([
			"engine: missing file other.a",
		]);
		put(dir, "artifact/extra.a", data);
		expect(against([file])).toEqual(["engine: undeclared file extra.a"]);
	});

	test("a target with zero sources fails", () => {
		const want = new Map([["YEN", ["macos/Sources/App/main.swift"]]]);
		expect(
			targetFindings(
				want,
				new Map([["YEN", ["macos/Sources/App/main.swift"]]]),
				["YEN"],
			).findings,
		).toEqual([]);
		expect(
			targetFindings(want, new Map([["YEN", []]]), ["YEN"]).findings,
		).toEqual(["YEN: compiled zero sources with 1 tracked"]);
	});
});

describe("app products", () => {
	test("the registered bundles under a work folder are read from the database dump", () => {
		const dump = [
			"path:                       /Applications/YEN.app (0x9a64)",
			"path:                       /work/a/dd/Build/Products/Debug/YEN.app (0x1f0c)",
			"path:                       /work/a/dd/Build/Products/Debug/YEN.app/Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app (0x1f10)",
			"path:                       /work/a/dd/Build/Products/Debug/YEN.app (0x2a00)",
			"path:                       /work/a-other/YEN.app (0x1f14)",
			"path:                       /work/a/name (0x1) in it/YEN.app (0x1f18)",
			"name:                       /work/a/not-a-path-line.app",
		].join("\n");
		expect(registeredUnder(dump, "/work/a")).toEqual([
			"/work/a/dd/Build/Products/Debug/YEN.app",
			"/work/a/dd/Build/Products/Debug/YEN.app/Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app",
			"/work/a/name (0x1) in it/YEN.app",
		]);
		expect(registeredUnder(dump, "/work/absent")).toEqual([]);
		// The app itself, with what lies in it, and no other app beside it.
		const app = "/work/a/dd/Build/Products/Debug/YEN.app";
		expect(registeredUnder(dump, app)).toEqual([
			app,
			`${app}/Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app`,
		]);
	});
});

describe("bundle file controls", () => {
	const linked = loaded.plan.find((f) => f.link && !f.regular) as HostFile;
	const regular = loaded.plan.find((f) => f.regular) as HostFile;
	const unlinked = loaded.plan.find(
		(f) => f.cls === "tracked" && !f.link,
	) as HostFile;

	/** A fixture root with the composed entry and its authority. */
	function composed(name: string, f: HostFile, form: "link" | "copy"): string {
		const dir = fixture(name, [f]);
		const at = join(dir, f.link as string);
		mkdirSync(dirname(at), { recursive: true });
		if (form === "link") symlinkSync(linkTarget(f.link as string, f.host), at);
		else writeFileSync(at, readFileSync(join(root, f.host)));
		return dir;
	}
	const agree = (dir: string, f: HostFile) =>
		agreementFindings({ root: dir, plan: [f], tree: null });

	test("the plan holds each composed entry once, with its authority", () => {
		expect(linked && regular && unlinked).toBeTruthy();
		expect(loaded.plan.filter((f) => f.link).length).toBe(8);
	});

	test("a composed link that is a copy, names another file or is missing fails", () => {
		expect(agree(composed("link-ok", linked, "link"), linked)).toEqual([]);
		expect(agree(composed("link-copy", linked, "copy"), linked)).toEqual([
			`${linked.path}: ${linked.link} is a copy, not a link to ${linked.host}`,
		]);
		const dir = composed("link-other", linked, "link");
		const at = join(dir, linked.link as string);
		unlinkSync(at);
		symlinkSync("elsewhere.json", at);
		expect(agree(dir, linked)[0]).toContain(
			`${linked.link} names elsewhere.json`,
		);
		unlinkSync(at);
		expect(agree(dir, linked)).toEqual([
			`${linked.path}: composed entry missing at ${linked.link}`,
		]);
	});

	test("an icon entry that is a link or differs from its authority fails", () => {
		expect(agree(composed("icon-ok", regular, "copy"), regular)).toEqual([]);
		expect(agree(composed("icon-link", regular, "link"), regular)).toEqual([
			`${regular.path}: ${regular.link} is a link, not a copy of ${regular.host}`,
		]);
		const dir = composed("icon-byte", regular, "copy");
		writeFileSync(join(dir, regular.link as string), "{}\n");
		expect(agree(dir, regular)).toEqual([
			`${regular.path}: ${regular.link} differs from ${regular.host}`,
		]);
	});

	test("a listed file outside the inherited folder that is missing fails", () => {
		expect(agree(fixture("source-ok", [unlinked]), unlinked)).toEqual([]);
		expect(agree(join(scratch, "source-none"), unlinked)).toEqual([
			`${unlinked.path}: tracked source missing at ${unlinked.host}`,
		]);
	});

	test("a resource or view entry outside its authority fails", () => {
		expect(bundleModelFindings(root, loaded)).toEqual([]);
		const model = structuredClone(loaded.model);
		const script = model.bundle.scripts[0] as (typeof model.bundle.scripts)[0];
		script.view.push(
			{ at: "x", from: "../outside" },
			{
				at: "yen-terminal/ghostty/macos/YEN.sdef",
				from: "public/stable/version.json",
			},
			{ at: "y", from: "yen-terminal/ghostty/macos/Sources" },
			{ at: "x", from: "no/such/file" },
		);
		script.edits.push("$(SRCROOT)/Info.plist");
		(model.bundle.resources[0] as { path: string }).path =
			"../yen-terminal/ghostty/zig-out/share/none";
		const out = bundleModelFindings(root, { ...loaded, model });
		const M = "rebuild/tracked/project-model.json";
		expect(out).toEqual([
			`${M}: resource bash-completion: yen-terminal/ghostty/zig-out/share/none is not in yen-app/engine-share.json`,
			`${M}: Bundle YEN resources view x: leaves the repository`,
			`${M}: Bundle YEN resources view x: ../outside is missing`,
			`${M}: Bundle YEN resources view yen-terminal/ghostty/macos/YEN.sdef: names public/stable/version.json, not the file the reference step copies there`,
			`${M}: Bundle YEN resources view y: yen-terminal/ghostty/macos/Sources reads the generated tree outside the engine artifact`,
			`${M}: Bundle YEN resources view x: listed twice`,
			`${M}: Bundle YEN resources view x: no/such/file is missing`,
			`${M}: Bundle YEN resources edits $(SRCROOT)/Info.plist, which is not a product of the target`,
		]);
	});

	test("the asset catalog's target, and no other, expects the generated asset symbols", () => {
		expect(catalogTargets(loaded.model)).toEqual(["YEN"]);
		const lists = expectedSwift([], catalogTargets(loaded.model));
		expect(lists.get("YEN")).toEqual([ASSET_SYMBOLS]);
		expect(lists.get("YENTests")).toEqual([]);
		expect(expectedSwift([], []).get("YEN")).toEqual([]);
		expect(
			derivedName(
				"/w/dd/Build/Intermediates.noindex/x/DerivedSources/GeneratedAssetSymbols.swift",
			),
		).toBe(ASSET_SYMBOLS);
	});
});

/** The shipped link and focus functions with stand-ins that print what they would do. */
const swiftProgram = (
	shipped: (path: string, head: string) => string,
	unsafe: string,
) => `import Foundation
enum YEN { enum Action { struct OpenURL {
    enum Kind { case unknown, text, html, osc8 }
    let kind: Kind, url: String
    init(c: OpenURL) { self = c }
    init(_ kind: Kind, _ url: String) { (self.kind, self.url) = (kind, url) }
} } }
typealias yen_action_open_url_s = YEN.Action.OpenURL
var outcome = "nothing"
final class NSWorkspace {
    static let shared = NSWorkspace()
    struct OpenConfiguration {}
    let defaultTextEditor: URL? = URL(filePath: "/editor")
    func defaultApplicationURL(forExtension: String) -> URL? { nil }
    @discardableResult func open(_ url: URL) -> Bool { outcome = "opened"; return true }
    func open(_ urls: [URL], withApplicationAt: URL, configuration: OpenConfiguration) { outcome = "opened in the editor" }
}
enum UntrustedURLAlert {
    static func presentConfirmation(for: URL, displayString: String) { outcome = "asked" }
    static func presentBlock(reason: UntrustedURL.DenialReason, displayString: String) { outcome = "blocked" }
}
enum Links {
${shipped("YEN/Ghostty.App.swift", "private static func openURL(").replace("private ", "")}
${shipped("YEN/Ghostty.App.swift", "private static func openUntrustedURL(")}
}
final class Controller {
    func syncFocusToSurfaceTree() { print("focus synced") }
${shipped("Features/Terminal/BaseTerminalController.swift", "func windowDidResignKey(")}
}
func link(_ name: String, _ kind: YEN.Action.OpenURL.Kind, _ url: String) {
    outcome = "nothing"
    _ = Links.openURL(.init(kind, url))
    print("link \\(name): \\(outcome)")
}
let unsafe = "${unsafe}"
link("osc8 web", .osc8, "https://example.com/")
link("osc8 unsafe file", .osc8, "file://" + unsafe)
link("osc8 custom scheme", .osc8, "example-app://x")
link("unknown web", .unknown, "https://example.com/")
link("unknown unsafe path", .unknown, unsafe)
link("html", .html, "https://example.com/a.html")
link("text", .text, "/tmp/notes.txt")
Controller().windowDidResignKey(Notification(name: Notification.Name("resigned")))
print("focus returned")
RunLoop.main.run(until: Date().addingTimeInterval(0.05))
`;

describe.skipIf(process.platform !== "darwin")(
	"the upstream code that YEN once changed runs as upstream wrote it",
	() => {
		const sources = join(root, "yen-app/inherited/macos/Sources");
		/** A function of a shipped Swift file, whole. */
		function shipped(path: string, head: string): string {
			const text = readFileSync(join(sources, path), "utf8");
			const at = text.indexOf(head);
			expect(at, `${head} in ${path}`).toBeGreaterThan(0);
			const start = text.lastIndexOf("\n", at) + 1;
			const indent = text.slice(start, at).match(/^ */)?.[0] ?? "";
			return `${text.slice(start, text.indexOf(`\n${indent}}\n`, at))}\n}\n`;
		}
		let said: string[] = [];

		beforeAll(() => {
			const dir = join(scratch, "swift");
			const unsafe = join(dir, "run-me.command");
			put(dir, "run-me.command", "#!/bin/sh\n");
			chmodSync(unsafe, 0o755);
			put(dir, "main.swift", swiftProgram(shipped, unsafe));
			const binary = join(dir, "run");
			const built = spawnSync(
				"/usr/bin/xcrun",
				[
					"swiftc",
					"-swift-version",
					"5",
					"-suppress-warnings",
					"-module-cache-path",
					join(dir, "modules"),
					"-o",
					binary,
					join(dir, "main.swift"),
					join(sources, "Helpers/UntrustedURL.swift"),
				],
				{ encoding: "utf8" },
			);
			expect(built.status, built.stderr).toBe(0);
			const ran = spawnSync(binary, [], { encoding: "utf8" });
			expect(ran.status, ran.stderr).toBe(0);
			said = ran.stdout.trim().split("\n");
		}, 120_000);

		test("a link of the program in the terminal never opens a file that can run, and other links open with the default application", () => {
			expect(said.filter((l) => l.startsWith("link "))).toEqual([
				"link osc8 web: opened",
				"link osc8 unsafe file: blocked",
				"link osc8 custom scheme: asked",
				"link unknown web: opened",
				"link unknown unsafe path: blocked",
				"link html: opened",
				"link text: opened in the editor",
			]);
		});

		test("a window that resigns key tells its surfaces before it returns", () => {
			expect(said.filter((l) => l.startsWith("focus "))).toEqual([
				"focus synced",
				"focus returned",
			]);
		});
	},
);

// The tracked host is its own source (`_docs/16-rebuild.md` → Tracked host):
// the engine build writes the 2 engine headers, so only they are compared with
// the generated tree.
describe("the tracked host is its own source", () => {
	const UPSTREAM = "let upstream = 1\n";

	/** A line of the host list, pinned at `UPSTREAM`. */
	const listed = (path: string, host: string) => ({
		path,
		blob: gitBlobId(Buffer.from(UPSTREAM)),
		host,
	});

	test("an engine header that differs from the tree's include file fails", () => {
		const dir = join(scratch, "header");
		const tree = join(scratch, "header-tree");
		const header: HostFile = {
			path: "include/yen.h",
			cls: "engine-header",
			host: `${ENGINE_ARTIFACT}/macos-arm64/Headers/yen.h`,
			upstreamBlob: null,
			upstreamPath: null,
			link: null,
			regular: false,
		};
		put(dir, header.host, "int a;\n");
		put(tree, header.path, "int b;\n");
		expect(agreementFindings({ root: dir, plan: [header], tree })).toEqual([
			`${header.path}: ${header.host} differs from the file the reference pipeline generated`,
		]);
	});

	describe("the plan holds what the host holds", () => {
		test("the class of an inherited file is read from its copy", () => {
			const dir = join(scratch, "class");
			put(dir, `${INHERITED_DIR}/macos/Same.swift`, UPSTREAM);
			put(dir, `${INHERITED_DIR}/macos/Edited.swift`, "let edited = 2\n");
			const plan = hostPlan(
				dir,
				["macos/Same.swift", "macos/Edited.swift"].map((p) =>
					listed(p, `${INHERITED_DIR}/${p}`),
				),
				[],
			);
			expect(plan.map((f) => `${f.path} ${f.cls}`)).toEqual([
				"macos/Edited.swift inherited-patched",
				"macos/Same.swift inherited",
			]);
			expect(agreementFindings({ root: dir, plan, tree: null })).toEqual([
				`macos/Edited.swift: derivation missing at ${derivationPath("macos/Edited.swift")}`,
			]);
		});

		test("a derivation left behind by a removed copy fails the check", () => {
			const dir = join(scratch, "left-behind");
			put(dir, derivationPath("macos/Gone.swift"), "-a\n+b\n");
			expect(staleDerivations(dir, [])).toEqual([
				`${derivationPath("macos/Gone.swift")}: derivation with no patched copy`,
			]);
		});
	});
});

// `53-tracked-host.ts --write` writes each derivation from the tracked copy
// and the upstream blob at the engine pin, with no generated tree
// (`_docs/16-rebuild.md` → Tracked host). The upstream bytes come from the
// committed copy and derivation, verified by the blob id the row pins, so an
// unchanged copy gives a byte-identical derivation and an edited copy needs
// only the edit and `--write`.
describe("53 --write", () => {
	function files(dir: string): string[] {
		const out: string[] = [];
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const p = join(dir, e.name);
			if (e.isDirectory()) out.push(...files(p));
			else out.push(p);
		}
		return out.sort();
	}

	const UPSTREAM = "import GhosttyKit\nlet a = 1\n";
	const BRANDED = "import YENKit\nlet a = 1\n";
	const PATH = "macos/Sources/A.swift";
	const HOST = `${INHERITED_DIR}/${PATH}`;

	function patchedFile(): HostFile {
		return {
			path: PATH,
			cls: "inherited-patched",
			host: HOST,
			upstreamBlob: gitBlobId(Buffer.from(UPSTREAM)),
			upstreamPath: PATH,
			link: null,
			regular: false,
		};
	}

	describe("derivations come from the copy and the pinned blob", () => {
		test("a copy edited for the first time takes its upstream bytes from its committed self", () => {
			const dir = join(scratch, "first-edit");
			put(dir, HOST, UPSTREAM);
			commitAll(dir);
			writeFileSync(join(dir, HOST), BRANDED);
			expect(upstreamBytes(dir, patchedFile(), null).toString("utf8")).toBe(
				UPSTREAM,
			);
		});

		test("an upstream blob no source holds fails closed and names the clone flag", () => {
			const dir = join(scratch, "no-source");
			put(dir, HOST, "let unrelated = 3\n");
			expect(() => upstreamBytes(dir, patchedFile(), null)).toThrow(
				/--ghostty-repo/,
			);
		});
	});

	describe("--write needs no generated tree", () => {
		const copy = join(scratch, "repo");
		for (const top of [
			"rebuild",
			"yen-app",
			"yen-terminal/overlays",
			"yen-terminal/customizations",
		])
			cpSync(join(root, top), join(copy, top), {
				recursive: true,
				verbatimSymlinks: true,
			});
		// The copy is a repository with the committed host, as a checkout is.
		commitAll(copy);

		test("a write over the committed host changes no byte", () => {
			expect(existsSync(join(copy, "yen-terminal/ghostty"))).toBe(false);
			writeHost(copy, null);
			for (const p of files(join(root, "yen-app")))
				expect(`${relative(root, p)} same`).toBe(
					`${relative(root, p)} ${readFileSync(p).equals(readFileSync(join(copy, relative(root, p)))) ? "same" : "differs"}`,
				);
			expect(files(join(copy, "yen-app")).length).toBe(
				files(join(root, "yen-app")).length,
			);
		}, 60_000);

		test("an edit of a patched copy needs only --write, and its derivation reverses to the pin", () => {
			const f = loadPlan(copy).plan.find(
				(x) => x.cls === "inherited-patched" && x.path.endsWith(".swift"),
			) as HostFile;
			const host = join(copy, f.host);
			writeFileSync(host, `${readFileSync(host, "utf8")}// one native edit\n`);
			writeHost(copy, null);
			const diff = readFileSync(join(copy, derivationPath(f.path)), "utf8");
			expect(diff).toContain("+// one native edit");
			expect(
				gitBlobId(
					Buffer.from(applyDiff(readFileSync(host, "utf8"), diff, true)),
				),
			).toBe(f.upstreamBlob as string);
		}, 60_000);
	});
});

// The host's expected Swift lists come from git's tracked files under the
// project's synchronized roots, because Xcode compiles every Swift file it
// finds there. A hand-kept list would fail a correct build after a file is
// added.
describe("the host's expected Swift lists", () => {
	const APP = "yen-terminal/overlays/macos/Sources";
	const UNIT = "yen-terminal/overlays/macos/Tests";

	/** A git tree with one Swift file per synchronized root, all tracked. */
	function tree(name: string): string {
		const root = join(scratch, name);
		for (const g of GROUPS) put(root, `${g.folder}/${g.key}.swift`);
		put(root, `${APP}/notes.txt`);
		git(root, ["init", "-q"]);
		git(root, ["add", "-A"]);
		return root;
	}

	/** Write the file lists Xcode writes, from every Swift file on disk under the roots. */
	function build(root: string): string {
		const work = join(root, "../work", root.split("/").pop() as string);
		for (const target of new Set(GROUPS.map((g) => g.owner))) {
			const files = GROUPS.filter((g) => g.owner === target).flatMap((g) =>
				[...new Bun.Glob("**/*.swift").scanSync(join(root, g.folder))].map(
					(p) => join(root, g.folder, p),
				),
			);
			const list = `dd/Build/Intermediates.noindex/YEN.build/Debug/${target}.build/Objects-normal/arm64/${target}.SwiftFileList`;
			mkdirSync(dirname(join(work, list)), { recursive: true });
			writeFileSync(join(work, list), `${files.join("\n")}\n`);
		}
		return work;
	}

	function findings(root: string): string[] {
		return targetFindings(
			expectedSwift(trackedSources(root), []),
			compiledSwift(build(root), "Debug", root),
		).findings;
	}

	describe("the expected Swift list of each target", () => {
		test("a tracked file is expected and compiled with no list entry", () => {
			const root = tree("equal");
			put(root, `${APP}/Added.swift`);
			put(root, `${UNIT}/AddedTests.swift`);
			git(root, ["add", "-A"]);
			const lists = expectedSwift(trackedSources(root), []);
			expect(lists.get("YEN")).toContain(`${APP}/Added.swift`);
			expect(lists.get("YENTests")).toContain(`${UNIT}/AddedTests.swift`);
			expect(findings(root)).toEqual([]);
		});

		test("control: a file that is compiled and not tracked fails, named", () => {
			const root = tree("untracked");
			put(root, `${APP}/Stray.swift`);
			expect(findings(root)).toEqual([
				`YEN: compiled and not tracked: ${APP}/Stray.swift`,
			]);
		});

		test("control: a file that is tracked and not compiled fails, named", () => {
			const root = tree("absent");
			put(root, `${UNIT}/Gone.swift`);
			git(root, ["add", "-A"]);
			rmSync(join(root, UNIT, "Gone.swift"));
			expect(findings(root)).toEqual([
				`YENTests: tracked and not compiled: ${UNIT}/Gone.swift`,
			]);
		});

		test("a synchronized root with no tracked file fails", () => {
			const root = tree("empty");
			git(root, ["rm", "-rq", "--cached", UNIT]);
			expect(() => trackedSources(root)).toThrow(
				`${UNIT}: the synchronized root holds no tracked file`,
			);
			expect(() => trackedSources(join(scratch, "none"))).toThrow();
		});
	});

	describe("the candidate audit's compiled sources", () => {
		const expected = [`${APP}/A.swift`, ASSET_SYMBOLS];
		test("a source that is not expected is stale, and an expected one that no list holds is missing", () => {
			const derived =
				"host/dd/YEN.build/DerivedSources/GeneratedAssetSymbols.swift";
			expect(
				sourceListFindings([`src/${APP}/A.swift`, derived], expected),
			).toEqual([]);
			expect(
				sourceListFindings([derived, `src/${APP}/B.swift`], expected).map(
					(f) => `${f.where}: ${f.detail}`,
				),
			).toEqual([
				`src/${APP}/B.swift: compiled, but git tracks no such source for a built target`,
				`src/${APP}/A.swift: tracked for a built target, but not compiled`,
			]);
		});
	});

	describe("the committed tree", () => {
		test("the project's synchronized roots are the ones the lists use, with no membership exception", () => {
			const text = readFileSync(join(root, PBXPROJ), "utf8");
			const roots = [
				...text.matchAll(
					/isa = PBXFileSystemSynchronizedRootGroup;.* path = "?([^";]+)"?;/g,
				),
			].map((m) => join(HOST_DIR, m[1] as string));
			expect(roots.sort()).toEqual(GROUPS.map((g) => g.folder).sort());
			expect(text).not.toContain(
				"PBXFileSystemSynchronizedBuildFileExceptionSet",
			);
		});

		test("every tracked Swift file under a root is expected once, in the root's target", () => {
			const catalogs = catalogTargets(loadPlan(root).model);
			const tracked = trackedSources(root).filter((p) => p.endsWith(".swift"));
			const lists = expectedSwift(tracked, catalogs);
			const all = [...lists.values()].flat().filter((p) => p !== ASSET_SYMBOLS);
			expect(all.sort()).toEqual(tracked.sort());
			expect(lists.get("YEN")).toContain(
				"yen-app/inherited/macos/Sources/App/main.swift",
			);
		});
	});
});

// The tracked host has one list of the files it took from upstream,
// `rebuild/host/inherited-files.tsv` (`_docs/16-rebuild.md` → Upstream
// tracking for the tracked host): each line pins an upstream file and names
// the file YEN keeps for it. The Xcode project compiles whole folders, so
// git's tracked files are the list of what it builds, and no step order, no
// second list and no build record says it again.
describe("the list of files taken from upstream", () => {
	const read = (p: string) => readFileSync(join(root, p), "utf8");
	const TEXT = "let upstream = 1\n";
	const PATH = "macos/Sources/A.swift";
	const entry = (path: string, host: string): ManifestEntry => ({
		path,
		blob: gitBlobId(Buffer.from(TEXT)),
		host,
	});
	const COPY = entry(PATH, `${INHERITED_DIR}/${PATH}`);

	/** The findings of a small host that lists `entries` and holds `files`. */
	function findings(
		name: string,
		entries: ManifestEntry[],
		files: string[],
	): string[] {
		const dir = join(scratch, name);
		mkdirSync(dir, { recursive: true });
		for (const f of files) put(dir, f, TEXT);
		const plan: HostFile[] = hostPlan(dir, entries, []);
		return agreementFindings({ root: dir, plan, tree: null });
	}

	describe("the committed list", () => {
		const list = parseManifestTsv(read(MANIFEST_TSV));

		test("is at the engine pin", () => {
			const { engine } = JSON.parse(read("rebuild/reference.json")) as {
				engine: { commit: string };
			};
			expect(list.revision).toBe(engine.commit);
			expect(list.entries.length).toBeGreaterThan(200);
		});
	});

	describe("the host check reads the list", () => {
		test("control: a listed copy that exists passes", () => {
			expect(findings("good", [COPY], [COPY.host])).toEqual([]);
		});

		test("a listed file that the host does not hold fails", () => {
			expect(findings("missing", [COPY], [])).toEqual([
				`${PATH}: host copy missing at ${COPY.host}`,
			]);
		});

		test("a copy that no line lists fails", () => {
			const stray = `${INHERITED_DIR}/macos/Sources/Stray.swift`;
			expect(findings("stray", [COPY], [COPY.host, stray])).toEqual([
				`${stray}: file in the inherited folder that ${MANIFEST_TSV} does not list`,
			]);
		});

		test("two lines that name one host file fail", () => {
			const twice = { ...COPY, path: "macos/Sources/B.swift" };
			expect(findings("twice", [COPY, twice], [COPY.host])).toEqual([
				`${COPY.host}: listed 2 times`,
			]);
		});

		test("an inherited copy beside an overlay of the same path fails", () => {
			const overlay = `${OVERLAYS}/${PATH}`;
			expect(findings("both", [COPY], [COPY.host, overlay])).toEqual([
				`${PATH}: present at two paths (${COPY.host} and ${overlay})`,
			]);
		});
	});

	describe("the build takes the committed project or nothing", () => {
		test("a project that is not the model's render stops the build", () => {
			const { model } = loadPlan(root);
			expect(projectProblem(read(PBXPROJ), model)).toBeNull();
			expect(projectProblem(`${read(PBXPROJ)}\n`, model)).toContain("is stale");
		});
	});

	describe("the list's generator", () => {
		const REV = "a".repeat(40);
		const upstream = new Map([[PATH, "1".repeat(40)]]);

		test("pins each listed file at the revision and keeps the host path", () => {
			const r = refreshManifest([COPY], upstream);
			expect(r.findings).toEqual([]);
			expect(r.entries).toEqual([{ ...COPY, blob: "1".repeat(40) }]);
			const text = renderManifestTsv(REV, r.entries);
			expect(parseManifestTsv(text)).toMatchObject({
				revision: REV,
				entries: r.entries,
			});
		});

		test("a listed file that upstream does not have at the revision fails", () => {
			expect(refreshManifest([COPY], new Map()).findings).toEqual([
				`${PATH}: not in the upstream tree at the revision`,
			]);
		});

		test("--set adds or moves a line, --drop removes one, and a wrong edit throws", () => {
			const other = "macos/Sources/B.swift";
			const set = `${other}=${INHERITED_DIR}/${other}`;
			const added = editEntries([COPY], [set], []);
			expect(added.map((e) => e.path)).toEqual([PATH, other]);
			expect(editEntries(added, [], [other])).toEqual([COPY]);
			expect(() => editEntries([COPY], ["no-host"], [])).toThrow("--set");
			expect(() => editEntries([COPY], [], [other])).toThrow("--drop");
			expect(() => editEntries([COPY], ["yen/none.txt=x"], [])).toThrow(
				"scope",
			);
		});

		test("the command fails without an upstream clone", () => {
			const r = spawnSync(
				"bun",
				[join(root, "scripts/rebuild/34-inherited-manifest.ts"), "--check"],
				{ cwd: root, encoding: "utf8" },
			);
			expect(r.status).not.toBe(0);
			expect(`${r.stdout}${r.stderr}`).toContain("--ghostty-repo");
		});
	});
});
