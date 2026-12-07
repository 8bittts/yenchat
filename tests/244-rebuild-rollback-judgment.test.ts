import { describe, expect, test } from "bun:test";
import { sha256 } from "../scripts/lib/rebuild-data";
import type { SnapEntry } from "../scripts/rebuild/57-host-bundle";
import type { RootLayout } from "../scripts/rebuild/lib/build-root";
import { layoutOf } from "../scripts/rebuild/lib/build-root";
import type { StepRecord } from "../scripts/rebuild/lib/build-steps";
import {
	artifactCacheName,
	offlineShim,
	zmxPatchScript,
} from "../scripts/rebuild/lib/rollback-build";
import { declaredChecksum } from "../scripts/rebuild/lib/rollback-collect";
import {
	compareWith,
	compareWithRoot,
	linkFindings,
	NOT_PROVEN,
	RELEASE_RECORD_PATH,
} from "../scripts/rebuild/lib/rollback-compare";
import type { BinaryFacts } from "../scripts/rebuild/lib/rollback-executables";
import {
	bundleBindingFindings,
	CONTROL_REASONS,
	type Control,
	controlFindings,
	knownDifferences,
	recordedFactFindings,
	STEP_MARKERS,
	stepFindings,
} from "../scripts/rebuild/lib/rollback-record";
import {
	type FetchControl,
	fetchFindings,
	fetchReason,
	type HiddenControl,
	hiddenFindings,
	profileText,
} from "../scripts/rebuild/lib/rollback-sandbox";

const A = "a".repeat(64);
const B = "b".repeat(64);

describe("the profile", () => {
	const paths = {
		hidden: ["/h/operator"],
		readable: ["/h/operator/archive"],
		listable: ["/h/operator/checkout"],
		work: "/h/operator/work",
	};
	const lines = profileText(paths).split("\n");

	test("denies the network and never allows it again", () => {
		expect(lines).toContain("(deny network*)");
		expect(lines.filter((l) => l.startsWith("(allow network"))).toEqual([]);
	});

	test("refuses the services that could fetch from outside the process tree", () => {
		const lookup = lines.find((l) => l.startsWith("(deny mach-lookup"));
		expect(lookup).toContain("com.apple.nsurlsessiond");
		expect(lookup).toContain("com.apple.dt.Xcode.sourcecontrol.");
	});

	test("hides the operator's folders before it opens the archive and the work folder", () => {
		const at = (start: string) => lines.findIndex((l) => l.startsWith(start));
		const hide = at("(deny file-read-data file-write*");
		expect(hide).toBeGreaterThan(0);
		expect(at("(allow file-read-data (subpath")).toBeGreaterThan(hide);
		expect(at("(allow file-read-data file-write*")).toBeGreaterThan(hide);
	});

	test("lets the build write only in the work folder", () => {
		expect(lines.filter((l) => /^\(allow .*file-write/.test(l))).toEqual([
			'(allow file-read-data file-write* (subpath "/h/operator/work"))',
		]);
	});

	test("must hide something", () => {
		expect(() => profileText({ ...paths, hidden: [] })).toThrow(
			"the profile hides no folder",
		);
	});

	test("refuses a path that would end its string", () => {
		expect(() =>
			profileText({ ...paths, work: '/w") (allow network*' }),
		).toThrow("a profile cannot name the path");
	});

	test("refuses a relative path", () => {
		expect(() => profileText({ ...paths, work: "work" })).toThrow(
			"a profile cannot name the path",
		);
	});
});

describe("the fetch controls", () => {
	const denied = (): FetchControl[] => [
		{
			name: "curl",
			inside_exit: 6,
			inside_reason: "curl: (6) Could not resolve host: example.com",
			outside_exit: 0,
		},
		{
			name: "swift-package",
			inside_exit: 1,
			inside_reason: "fatal: unable to access: Could not resolve host",
			outside_exit: 0,
		},
		{
			name: "zig-fetch",
			inside_exit: 1,
			inside_reason: "error: server connection failed: UnknownHostName",
			outside_exit: 0,
		},
	];
	const edited = (edit: Partial<FetchControl>) =>
		fetchFindings(
			denied().map((c) => (c.name === "swift-package" ? { ...c, ...edit } : c)),
		);

	test("three denied fetches that work outside have no finding", () => {
		expect(fetchFindings(denied())).toEqual([]);
	});

	test("a control that did not run", () => {
		expect(fetchFindings(denied().slice(1))).toEqual([
			"curl: the control did not run",
		]);
	});

	test("a fetch that succeeds inside", () => {
		expect(edited({ inside_exit: 0 })).toEqual([
			"swift-package: the fetch succeeded inside the profile",
		]);
	});

	test("a fetch that fails because a sandbox cannot nest proves nothing", () => {
		expect(
			edited({
				inside_reason: "sandbox-exec: sandbox_apply: Operation not permitted",
			}),
		).toEqual([
			"swift-package: the fetch failed for another reason than the network",
		]);
	});

	test("a fetch that a signal ended proves nothing", () => {
		expect(edited({ inside_exit: null })).toEqual([
			"swift-package: the fetch failed for another reason than the network",
		]);
	});

	test("a fetch that does not work outside either proves nothing", () => {
		expect(edited({ outside_exit: 1 })).toEqual([
			"swift-package: the same fetch does not work outside the profile",
		]);
	});

	test("the reason is the line that names the host lookup, without paths", () => {
		expect(
			fetchReason(
				"Cloning into '/h/w/x'...\nfatal: '/h/w': Could not resolve host: h\nlast\n",
			),
		).toBe("fatal: '<path>': Could not resolve host: h");
		expect(fetchReason("first\nlast\n")).toBe("last");
	});
});

describe("the hidden folders", () => {
	const hidden: HiddenControl[] = [
		{ label: "Zig cache", inside: "EPERM", outside_entries: 6 },
		{ label: "absent cache", inside: "ENOENT", outside_entries: null },
	];

	test("a folder the build cannot list and an absent one have no finding", () => {
		expect(hiddenFindings(hidden)).toEqual([]);
	});

	test("a folder the build can list", () => {
		expect(
			hiddenFindings([
				{ label: "Zig cache", inside: "listed", outside_entries: 6 },
			]),
		).toEqual(["Zig cache: the build could list it (listed)"]);
	});

	test("controls on empty folders prove nothing", () => {
		expect(
			hiddenFindings([
				{ label: "Zig cache", inside: "EPERM", outside_entries: 0 },
			]),
		).toEqual(["no hidden folder has an entry, so the controls prove nothing"]);
	});
});

describe("the steps of the record", () => {
	const sample: Record<string, string> = {
		"host-tools": "5 declared host tools on PATH; 9 other Homebrew tools do",
		source: `HEAD=${"c".repeat(40)}`,
		inputs: "inputs=19 findings=0",
		mirror: "MIRROR_READY",
		"empty-caches": "7 package caches of the root hold no entry",
		"swift-package": `Sparkle 2.9.6 at ${"d".repeat(40)} from the archive`,
		"tool-locations": "every tool location is inside the root or the cache",
		"engine-packages": "42 packages from the archive",
		"engine-fetch": "exit=0",
		"app-build": "BUILD COMPLETE (build-only)",
		"zmx-patch": "ZMX_PATCHED",
		"zmx-packages": "42 packages from the archive",
		"zmx-fetch": "exit=0",
		"zmx-build": "exit=0",
	};
	const steps = (): StepRecord[] =>
		STEP_MARKERS.map(([step]) => ({
			step,
			marker: sample[step] ?? "",
			product: null,
			sha256: step === "app-build" ? A : step === "zmx-build" ? B : null,
		}));

	test("a whole build has no finding", () => {
		expect(stepFindings(steps())).toEqual([]);
	});

	test("a step that is missing", () => {
		expect(stepFindings(steps().slice(1))[0]).toStartWith(
			"the steps are not the offline build's",
		);
	});

	test("a marker that is not the step's", () => {
		const s = steps().map((x) =>
			x.step === "app-build" ? { ...x, marker: "exit=0" } : x,
		);
		expect(stepFindings(s)).toEqual(['app-build: the marker is "exit=0"']);
	});

	test("a product without a digest", () => {
		const s = steps().map((x) =>
			x.step === "zmx-build" ? { ...x, sha256: null } : x,
		);
		expect(stepFindings(s)).toEqual(["zmx-build: no product digest"]);
	});

	test("a bundle of another build", () => {
		const bundles = {
			evidence: "executed" as const,
			app_sha256: A,
			offline: [],
			release_record: "",
			release: [],
			zmx: { offline_sha256: B, pinned_sha256: B },
			links: [],
			not_proven: [],
		};
		expect(bundleBindingFindings(bundles, steps())).toEqual([]);
		expect(
			bundleBindingFindings({ ...bundles, app_sha256: B }, steps()),
		).toEqual(["the recorded offline bundle is not the offline build's"]);
		expect(
			bundleBindingFindings(
				{ ...bundles, zmx: { offline_sha256: A, pinned_sha256: B } },
				steps(),
			),
		).toEqual(["the recorded offline zmx is not the offline build's"]);
	});
});

describe("the archive controls", () => {
	const reasons: Record<string, string> = {
		"changed-byte":
			"archive: sources/zmx.tar.gz does not have the manifest's digest",
		"removed-input": "archive: the archive lacks zig-packages/p.tar.gz",
		"undeclared-input":
			"archive: zig-packages/u.tar.gz is in the archive but not in the manifest",
	};
	const controls = (edit: Partial<Control> = {}): Control[] =>
		Object.keys(CONTROL_REASONS).map((name) => ({
			name,
			change: "",
			exit: 1,
			reason: reasons[name] ?? "",
			root_created: false,
			...(name === "changed-byte" ? edit : {}),
		}));

	test("each change that fails for its reason has no finding", () => {
		expect(controlFindings(controls())).toEqual([]);
	});

	test("a control that did not run", () => {
		expect(controlFindings(controls().slice(1))).toEqual([
			"control changed-byte did not run",
		]);
	});

	test("a changed archive that builds", () => {
		expect(controlFindings(controls({ exit: 0 }))).toEqual([
			"control changed-byte did not fail",
		]);
	});

	test("a control that a signal ended", () => {
		expect(controlFindings(controls({ exit: null }))).toEqual([
			"control changed-byte did not fail",
		]);
	});

	test("a control that fails for another control's reason", () => {
		expect(
			controlFindings(controls({ reason: reasons["removed-input"] ?? "" }))[0],
		).toStartWith("control changed-byte failed for another reason");
	});

	test("a control that fails for a second reason as well", () => {
		expect(
			controlFindings(
				controls({ reason: `${reasons["changed-byte"]}; the archive lacks x` }),
			)[0],
		).toStartWith("control changed-byte failed for another reason");
	});

	test("a control that fails after the build began", () => {
		expect(controlFindings(controls({ root_created: true }))).toEqual([
			"control changed-byte failed only after a root was created",
		]);
	});
});

describe("the bundles", () => {
	const tool = (sha: string): SnapEntry => ({
		path: "Contents/MacOS/tool",
		type: "macho",
		unsigned_sha256: sha,
		unsigned_masked_sha256: sha,
		uuids: sha,
		structure_sha256: A,
	});
	const text = (sha: string): SnapEntry => ({
		path: "Contents/Resources/x.txt",
		type: "file",
		sha256: sha,
	});
	const none = new Set<string>();

	test("equal bytes are equal, and a signature alone is no difference", () => {
		const c = compareWith([tool(A), text(A)], [tool(A), text(A)], none);
		expect(c.findings).toEqual([]);
		expect(c.equal).toBe(1);
		expect(c.by_rule).toEqual({ "macho-signature": ["Contents/MacOS/tool"] });
	});

	test("a file with other bytes", () => {
		expect(compareWith([text(A)], [text(B)], none).findings).toEqual([
			"content:Contents/Resources/x.txt",
		]);
	});

	test("a file only one bundle holds", () => {
		expect(
			compareWith([text(A), tool(A)], [text(A)], none).findings,
		).toHaveLength(1);
	});

	test("code that differs where the networked roots are equal", () => {
		expect(compareWith([tool(A)], [tool(B)], none).findings).toEqual([
			"Contents/MacOS/tool differs, and the two networked roots do not differ there",
		]);
	});

	test("code that differs where the networked roots differ too", () => {
		expect(
			compareWith([tool(A)], [tool(B)], new Set(["Contents/MacOS/tool"]))
				.findings,
		).toEqual([]);
	});

	describe("the bundled release record", () => {
		const DIGEST = "c".repeat(64);
		const filled = `{\n  "version": "1.313",\n  "sha256": "${DIGEST}"\n}\n`;
		const empty = '{\n  "version": "1.313",\n  "sha256": ""\n}\n';
		const at = (text: string): SnapEntry => ({
			path: RELEASE_RECORD_PATH,
			type: "file",
			sha256: sha256(text),
		});
		const compare = (other: string, text: string) =>
			compareWith([at(filled)], [at(other)], none, text);

		test("differs only by the digest of a DMG that did not exist yet", () => {
			const c = compare(empty, filled);
			expect(c.findings).toEqual([]);
			expect(c.release_record).toBe(true);
		});

		test("differs in another field", () => {
			const c = compare(empty.replace("1.313", "1.312"), filled);
			expect(c.findings).toEqual([`content:${RELEASE_RECORD_PATH}`]);
			expect(c.release_record).toBe(false);
		});

		test("is explained only by the text the offline bundle holds", () => {
			expect(
				compare(empty, filled.replace(DIGEST, "d".repeat(64))).findings,
			).toEqual([`content:${RELEASE_RECORD_PATH}`]);
		});

		test("explains no other file", () => {
			const other = { ...at(empty), path: "Contents/Resources/x.txt" };
			const mine = { ...at(filled), path: "Contents/Resources/x.txt" };
			expect(compareWith([mine], [other], none, filled).findings).toEqual([
				"content:Contents/Resources/x.txt",
			]);
		});
	});

	test("an empty bundle", () => {
		expect(compareWith([], [], none).findings).toEqual([
			"a recorded bundle holds no path",
		]);
	});

	test("a comparison record without a difference explains nothing", () => {
		expect(() => knownDifferences({ differing: [] })).toThrow(
			"root-compare.json records no difference",
		);
	});

	const link = (path: string): BinaryFacts => ({
		path,
		bytes: 100,
		equal_size: true,
		differing: 16,
		uuid: 16,
		zig_cache_name: 0,
		length_constants: { bytes: 0, deltas: [] },
		import_slots: { bytes: 0, symbols: [] },
		unexplained: 0,
		fixups_equal: true,
		debug_map: null,
	});

	test("code that passes by structure needs its bytes explained, and so does zmx", () => {
		expect(linkFindings([link("app"), link("zmx")], ["app"])).toEqual([]);
		expect(linkFindings([link("zmx")], ["app"])).toEqual([
			"app: its differing bytes were not compared",
		]);
		expect(linkFindings([link("app")], ["app"])).toEqual([
			"zmx: its differing bytes were not compared",
		]);
	});

	test("an unexplained byte of one link fails the whole comparison", () => {
		const bad = { ...link("zmx"), differing: 17, unexplained: 1 };
		expect(linkFindings([bad], [])).toEqual([
			"zmx: 1 differing bytes have no proven cause",
		]);
	});

	describe("against a recorded root", () => {
		const macho = (uuid: string) => [
			{ path: "Contents/MacOS/tool", uuids: [{ arch: "arm64", uuid }] },
		];
		const mine: SnapEntry[] = [{ ...tool(A), uuids: "arm64:U1" }, text(A)];
		const here = new Set(["Contents/MacOS/tool"]);

		test("the same UUIDs", () => {
			expect(compareWithRoot(mine, macho("U1"), none)).toEqual({
				differing: [],
				findings: [],
			});
		});

		test("another UUID where the recorded roots differ too", () => {
			expect(compareWithRoot(mine, macho("U2"), here)).toEqual({
				differing: ["Contents/MacOS/tool"],
				findings: [],
			});
		});

		test("another UUID where the recorded roots are equal", () => {
			expect(compareWithRoot(mine, macho("U2"), none).findings).toEqual([
				"Contents/MacOS/tool has another UUID, and the two networked roots do not differ there",
			]);
		});

		test("another number of Mach-O files, or none", () => {
			expect(compareWithRoot(mine, [], none).findings).toEqual([
				"the root has 0 Mach-O files, the offline bundle 1",
			]);
			expect(compareWithRoot([], [], none).findings).toHaveLength(1);
			const second = { ...tool(A), path: "Contents/MacOS/other" };
			expect(
				compareWithRoot([...mine, second], macho("U1"), none).findings,
			).toEqual(["the root has 1 Mach-O files, the offline bundle 2"]);
		});
	});

	test("the path count, the pinned zmx and the unproven list must be the tree's", () => {
		const bundles = {
			evidence: "executed" as const,
			app_sha256: A,
			offline: [text(A)],
			release_record: "",
			release: [],
			zmx: { offline_sha256: A, pinned_sha256: B },
			links: [],
			not_proven: [...NOT_PROVEN] as string[],
		};
		const tree = { paths: 1, zmx: B };
		expect(recordedFactFindings(bundles, tree)).toEqual([]);
		expect(recordedFactFindings(bundles, { ...tree, paths: 2 })).toEqual([
			"the offline bundle has 1 paths, the recorded roots 2",
		]);
		expect(recordedFactFindings(bundles, { ...tree, zmx: A })).toEqual([
			"zmx was not compared with the pinned vendored file",
		]);
		expect(recordedFactFindings({ ...bundles, not_proven: [] }, tree)).toEqual([
			"the record does not say what stays unproven",
		]);
	});
});

describe("what the steps hand to the tools", () => {
	const layout: RootLayout = layoutOf("/w/root-a");

	test("xcodebuild runs without nested sandboxes, with the root's home", () => {
		const shim = offlineShim(layout);
		expect(shim).toContain("export HOME='/w/root-a/home'");
		expect(shim).toContain("'OTHER_SWIFT_FLAGS=$(inherited) -disable-sandbox'");
		expect(shim).toContain("'-IDEPackageSupportDisableManifestSandbox=YES'");
		expect(shim).toContain("'ENABLE_USER_SCRIPT_SANDBOXING=NO'");
	});

	test("SwiftPM's cache name of an artifact is its URL with underscores", () => {
		expect(artifactCacheName("https://h.com/a-b/2.9.6/S.zip")).toBe(
			"https___h_com_a_b_2_9_6_S_zip",
		);
	});

	test("the zmx patch comes from the vendor script or fails", () => {
		const vendor =
			'patch_anchor() {\n  echo a\n}\nother() {\n  :\n}\npatch_zmx_source() {\n  echo "$1"\n}\n';
		const script = zmxPatchScript(vendor, "engine-1");
		expect(script).toContain('ENGINE_ID="engine-1"');
		expect(script).not.toContain("other()");
		expect(script).toEndWith('patch_zmx_source "$1"\necho ZMX_PATCHED\n');
		expect(() => zmxPatchScript("patch_anchor() {\n}\n", "x")).toThrow(
			"no longer defines",
		);
	});

	test("a Swift package that declares no checksum is refused", () => {
		expect(declaredChecksum(`let checksum = "${A}"`)).toBe(A);
		expect(() => declaredChecksum('let checksum = ""')).toThrow(
			"Package.swift declares no checksum",
		);
	});
});
