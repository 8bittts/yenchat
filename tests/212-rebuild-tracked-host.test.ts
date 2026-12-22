// The tracked host (`_docs/16-rebuild.md` → Tracked host): the committed
// project, copies and links agree with each other, and each check fails on
// the mistake it exists to catch. Offline: the
// only generated-tree predicate is guarded by requireGeneratedPath.

import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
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
import { dirname, join } from "node:path";
import {
	bundleModelFindings,
	catalogTargets,
	checkFindings,
	loadPlan,
} from "../scripts/rebuild/53-tracked-host";
import { targetFindings } from "../scripts/rebuild/54-tracked-build";
import { registeredUnder } from "../scripts/rebuild/lib/app-registration";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import {
	ASSET_SYMBOLS,
	agreementFindings,
	derivationPath,
	engineFindings,
	expectedSwift,
	type HostFile,
	linkTarget,
	REF_TREE,
} from "../scripts/rebuild/lib/tracked-host";
import { derivedName } from "../scripts/rebuild/lib/tracked-products";

const root = join(import.meta.dir, "..");
const loaded = loadPlan(root);
const scratch = mkdtempSync(join(tmpdir(), "yen-212-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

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
			mkdirSync(dirname(join(dir, p)), { recursive: true });
			writeFileSync(join(dir, p), data);
		}
	}
	return dir;
}

const inherited = loaded.plan.find((f) => f.cls === "inherited") as HostFile;
const patched = loaded.plan.find(
	(f) => f.cls === "inherited-patched",
) as HostFile;
describe("committed tracked host", () => {
	test("the record folder holds only the files its generators write", () => {
		// Upstream text belongs beside the copies in yen-app/, never under rebuild/.
		expect(readdirSync(join(root, "rebuild/tracked")).sort()).toEqual([
			"offline-matrix.json",
			"project-model.json",
		]);
	});

	test("the project is the model's render, and the copies and derivations agree with their pins", () => {
		expect(checkFindings(root, null).findings).toEqual([]);
	});

	test("the engine pin and the engine headers agree with the generated tree", () => {
		const tree = join(root, REF_TREE);
		if (
			!requireGeneratedPath(
				tree,
				"the tracked-host agreement check",
				"rebuild the generated tree with /update-yen",
			)
		)
			return;
		expect(checkFindings(root, tree).findings).toEqual([]);
	}, 60_000);
});

describe("negative controls", () => {
	test("an inherited copy with one byte changed fails", () => {
		const dir = fixture("byte", [inherited]);
		expect(
			agreementFindings({
				root: dir,
				plan: [inherited],
				tree: null,
			}),
		).toEqual([]);
		const p = join(dir, inherited.host);
		const data = readFileSync(p);
		data[0] = (data[0] as number) ^ 1;
		writeFileSync(p, data);
		expect(
			agreementFindings({
				root: dir,
				plan: [inherited],
				tree: null,
			}),
		).toEqual([
			`${inherited.path}: copy differs from its pinned upstream blob`,
		]);
	});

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

	test("an engine file that is missing, undeclared or unlisted fails", () => {
		const dir = join(scratch, "engine-files");
		mkdirSync(join(dir, "artifact"), { recursive: true });
		const data = Buffer.from("engine");
		writeFileSync(join(dir, "artifact/lib.a"), data);
		const file = {
			path: "lib.a",
			size: data.length,
			sha256: createHash("sha256").update(data).digest("hex"),
		};
		expect(
			engineFindings(dir, {
				artifact: "artifact",
				files: [file, { ...file, path: "other.a" }],
			}),
		).toEqual(["engine: missing file other.a"]);
		expect(engineFindings(dir, { artifact: "artifact", files: [] })).toEqual([
			"engine: the declaration lists no file",
		]);
		writeFileSync(join(dir, "artifact/extra.a"), data);
		expect(
			engineFindings(dir, { artifact: "artifact", files: [file] }),
		).toEqual(["engine: undeclared file extra.a"]);
	});

	test("a missing engine artifact and a wrong engine digest fail", () => {
		const dir = join(scratch, "engine");
		mkdirSync(join(dir, "artifact"), { recursive: true });
		const data = Buffer.from("engine");
		writeFileSync(join(dir, "artifact/lib.a"), data);
		const sha = createHash("sha256").update(data).digest("hex");
		const decl = {
			artifact: "artifact",
			files: [{ path: "lib.a", size: data.length, sha256: sha }],
		};
		expect(engineFindings(dir, decl)).toEqual([]);
		expect(engineFindings(dir, { ...decl, artifact: "absent" })).toEqual([
			"engine: artifact missing: absent",
		]);
		expect(
			engineFindings(dir, {
				...decl,
				files: [{ ...decl.files[0], sha256: "0".repeat(64) }],
			} as typeof decl),
		).toEqual(["engine: digest differs for lib.a"]);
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

	test("a target whose compiled list differs fails", () => {
		expect(
			targetFindings(
				new Map([["YEN", ["macos/Sources/App/main.swift"]]]),
				new Map([["YEN", ["macos/Sources/App/other.swift"]]]),
				["YEN"],
			).findings,
		).toEqual([
			"YEN: compiled and not tracked: macos/Sources/App/other.swift",
			"YEN: tracked and not compiled: macos/Sources/App/main.swift",
		]);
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
