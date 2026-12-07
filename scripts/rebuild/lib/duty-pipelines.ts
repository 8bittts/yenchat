// The two-pipeline statement (`_docs/16-rebuild.md` → Build
// responsibilities): which pipeline produces public releases until cutover,
// how each input class reaches both pipelines, and the steps by which a
// vendor bump and a shipping fix reach both in one commit. Every statement
// cites the file and text it rests on; `48-two-pipelines.ts` resolves each
// citation on every run. A statement about the tracked project the other
// Phase 3 slice builds is marked `depends_on_tracked_host` and says what the
// ledger requires of it, not how it is laid out.

import type { Cite } from "./duty-model";

export type Mechanism = "equality-check" | "single-path";
export type Status = "holds" | "missing" | "partial";

export interface InputClass {
	class: string;
	reference_reads: string;
	mechanism: Mechanism;
	required_of_tracked_host: string;
	check_today: string;
	status: Status;
	depends_on_tracked_host: boolean;
	cites: Cite[];
}

export interface Step {
	step: string;
	depends_on_tracked_host: boolean;
	cites: Cite[];
}

export const PUBLIC_RELEASES = {
	pipeline: "reference",
	statement:
		"The reference pipeline produces every public release until cutover: /update-yen runs build-release.sh, which applies the overlays to the generated tree, builds, signs, notarizes and publishes from it. The tracked host builds candidates only and ships nothing before the Phase 6 release decision.",
	cutover:
		"Cutover is the Phase 6 release decision; the old pipeline is retired only after the observation window and recovery sign-off.",
	cites: [
		{ file: ".agents/skills/update-yen/SKILL.md", anchor: "| build | 2-5 |" },
		{
			file: "scripts/lib/build-release-phases/06-package.sh",
			anchor: "bash customizations/finalize-build.sh || {",
		},
		{
			file: "_docs/todos.md",
			anchor:
				"A public release uses the existing release process and its own acceptance decision.",
		},
		{
			file: "_docs/todos.md",
			anchor:
				"Retire the old app-generation pipeline after the agreed observation window and recovery sign-off.",
		},
	],
};

export const INPUT_CLASSES: InputClass[] = [
	{
		class: "yen-owned-source",
		reference_reads:
			"yen-terminal/overlays/macos, copied over the mirror by the overlay copy phase",
		mechanism: "single-path",
		required_of_tracked_host:
			"Compile YEN-owned Swift, xib, assets, entitlements and the AppleScript dictionary from the same tracked files the overlay copy reads; if a file moves, the overlay copy must read the new path in the same commit.",
		check_today:
			"53-tracked-host.ts --check fails when a YEN-owned file also lies under yen-app/inherited, and, with the generated tree, when the overlay the host compiles differs from the copy the reference compiles; tests/212 has a negative control for each.",
		status: "holds",
		depends_on_tracked_host: true,
		cites: [
			{
				file: "scripts/lib/overlay-phases/06-copy.sh",
				anchor: "cp -Rp overlays/* ghostty/",
			},
			{
				file: "scripts/rebuild/lib/tracked-host.ts",
				anchor: "YEN-owned file present at two paths",
			},
			{
				file: "tests/212-rebuild-tracked-host.test.ts",
				anchor: 'test("a YEN-owned file at two paths fails"',
			},
		],
	},
	{
		class: "inherited-upstream-file",
		reference_reads:
			"yen-terminal/ghostty at the engine pin, regenerated from the upstream archive on every build",
		mechanism: "equality-check",
		required_of_tracked_host:
			"Hold one tracked copy of each inherited file, byte-equal to the blob host-inherited pins, or carry a recorded disposition for the difference.",
		check_today:
			"35-inherited-bump.ts fails a bump with an undisposed upstream change, and 53-tracked-host.ts --check fails when a tracked copy differs from its pinned blob (negative control in tests/212).",
		status: "holds",
		depends_on_tracked_host: true,
		cites: [
			{
				file: "scripts/rebuild/35-inherited-bump.ts",
				anchor: "// The inherited-file bump check",
			},
			{
				file: "scripts/rebuild/34-inherited-manifest.ts",
				anchor: "sha256: digests.get(entry.blob) as string,",
			},
			{
				file: "scripts/rebuild/lib/tracked-host.ts",
				anchor: "copy differs from its pinned upstream blob",
			},
		],
	},
	{
		class: "patched-file",
		reference_reads:
			"the mirror after the branding, rename and patch phases, applied at build time",
		mechanism: "equality-check",
		required_of_tracked_host:
			"Hold the patched result as a tracked file; a check must fail when it differs from what the patch pipeline produces at the same pin.",
		check_today:
			"53-tracked-host.ts --check fails when a patched copy's derivation no longer applies to its pinned blob, and, with the generated tree, when the copy differs from the patch pipeline's output (negative controls in tests/212). Without the tree, 48-two-pipelines.ts fails when a patch pipeline input (the overlay driver, the phase, data, patch and icon files, each scripts/lib file they name, and the engine pin) or a patched copy changes from rebuild/duties/patch-lock.json; --lock writes that lock only when every copy equals the generated file (negative controls in tests/223). It cannot tell a tree generated before an input changed, so the vendor bump and shipping fix steps generate the tree first.",
		status: "holds",
		depends_on_tracked_host: true,
		cites: [
			{
				file: "scripts/lib/overlay-phases/07-patches.sh",
				anchor: "refusing to ship an unscoped input intent",
			},
			{
				file: "scripts/rebuild/lib/tracked-host.ts",
				anchor: "derivation no longer applies:",
			},
			{
				file: "scripts/rebuild/lib/duty-holds.ts",
				anchor: "patch pipeline input(s) changed since the copies were locked",
			},
			{
				file: "scripts/rebuild/lib/duty-holds.ts",
				anchor: "differs from the generated ${c.path}",
			},
		],
	},
	{
		class: "resource",
		reference_reads:
			"yen-terminal/customizations and yen-cli, read in place by the bundle-resource phases",
		mechanism: "single-path",
		required_of_tracked_host:
			"Read the same tracked resource paths; keep no second copy.",
		check_today:
			"The bundle-resource phases and the post-build gate read these paths in place, and the tracked host runs the same phases through a view of the same paths; 57-host-bundle.ts --check compares the two bundles path by path and fails on an unrecorded difference.",
		status: "holds",
		depends_on_tracked_host: true,
		cites: [
			{
				file: "yen-terminal/customizations/bundle-yen-resources.sh",
				anchor: 'YEN_CLI_DIR="$PROJECT_ROOT/yen-cli"',
			},
		],
	},
	{
		class: "vendored-tool",
		reference_reads:
			"yen-terminal/customizations/vendor, pinned by the vendor manifest",
		mechanism: "single-path",
		required_of_tracked_host: "Bundle the tools from the same vendored paths.",
		check_today:
			"14-vendor.sh --check fails the build on a missing or drifted tool; 57-host-bundle.ts --check fails when a bundled tool differs between the two bundles once signatures are removed.",
		status: "holds",
		depends_on_tracked_host: false,
		cites: [
			{ file: "scripts/lib/vendor-manifest.sh", anchor: '"zmx|source-built|' },
			{
				file: "scripts/lib/build-release-phases/01-preflight.sh",
				anchor: 'bash "$REPO_ROOT/scripts/14-vendor.sh" --check',
			},
		],
	},
	{
		class: "version-and-identity",
		reference_reads:
			"public/stable/version.json, written into the generated project by 02-sync-versions.sh and into the app's Info.plist, with the commit of the checkout, by the CLI resource phase; the bundle identifier comes from the branded upstream plist",
		mechanism: "equality-check",
		required_of_tracked_host:
			"Stamp the version and build number 02-sync-versions.sh writes from public/stable/version.json in every target, run the same bundle driver on the same version.json and .git, and hold the bundle identifier, the Sparkle feed and key, and the signing identity in tracked files the reference pipeline does not need.",
		check_today:
			"48-two-pipelines.ts fails when a MARKETING_VERSION, CURRENT_PROJECT_VERSION or Info.plist version key of the host project differs from what version-utils.sh derives from version.json, when the host's YEN-Info.plist holds a literal version, or when the host's bundle phase does not map version.json and .git to the paths the reference driver reads (negative controls in tests/223). 05-detect-failures.sh fails on a wrong bundle identifier for the reference bundle, and 57-host-bundle.ts --check compares each Info.plist value digest of the two bundles.",
		status: "holds",
		depends_on_tracked_host: true,
		cites: [
			{
				file: "scripts/02-sync-versions.sh",
				anchor: "MARKETING_VERSION = $VERSION/g",
			},
			{
				file: "scripts/lib/bundle-resource-phases/02-cli-resources.sh",
				anchor: "Set :YENCommit $COMMIT",
			},
			{
				file: "scripts/05-detect-failures.sh",
				anchor:
					'fail "Bundle ID incorrect: $BUNDLE_ID (expected com.yenchat.yen)"',
			},
			{
				file: "scripts/rebuild/lib/duty-holds.ts",
				anchor: "02-sync-versions.sh writes ${ref[kind]}",
			},
		],
	},
];

/** A recorded host bundle proves only the tree it was built from (`host-inputs.ts`). */
const HOST_RECORD: Step = {
	step: "When the commit changes a host input (an overlay, yen-app, yen-cli, a customization, a scripts/lib file or version.json), the recorded host bundle no longer stands for the tree and 58-host-exit.ts --check fails. Build the host again and record it with 57-host-bundle.ts --snapshot and 58-host-exit.ts --signatures, or write the rows again with 58-host-exit.ts, which records them as open.",
	depends_on_tracked_host: true,
	cites: [
		{
			file: "scripts/rebuild/58-host-exit.ts",
			anchor: "Build the host from this tree and record again:",
		},
		{
			file: "scripts/rebuild/lib/host-inputs.ts",
			anchor: "export function hostInputPaths(root: string): string[] {",
		},
	],
};

export const VENDOR_BUMP: Step[] = [
	{
		step: "Run the /update-yen vendor phase once; it moves the engine pin and the vendored tools both pipelines read.",
		depends_on_tracked_host: false,
		cites: [
			{
				file: "scripts/10-update-ghostty.sh",
				anchor: 'if [ -f ".ghostty-baseline" ]; then',
			},
		],
	},
	{
		step: "Run 35-inherited-bump.ts and 36-upstream-surface.ts from the manifest's pin to the new pin, and record a disposition for each changed inherited file and each surface addition.",
		depends_on_tracked_host: false,
		cites: [
			{
				file: ".agents/skills/update-yen/scripts/verify-audit-layers.sh",
				anchor: 'check_upstream_receipt "upstream-inherited-bump"',
			},
		],
	},
	{
		step: "Apply each take or adapt disposition to the tracked host's copy in the same working tree, so the equality check passes, and write the patch lock again with 48-two-pipelines.ts --lock. Generate the tree again from the changed inputs first: --lock compares each copy with the tree and cannot tell a tree that predates the change.",
		depends_on_tracked_host: true,
		cites: [],
	},
	{
		step: "Build and gate both pipelines from that tree: the reference release build and the tracked host build with its native lanes.",
		depends_on_tracked_host: true,
		cites: [
			{
				file: "_docs/todos.md",
				anchor:
					"The declared gates do not launch the app, so each phase exit from Phase 3 on also runs the native lanes.",
			},
		],
	},
	HOST_RECORD,
	{
		step: "Commit the pins, the dispositions and the tracked copies together; 64-shipping-commits.ts --check then needs an upgrade decision for the product commit.",
		depends_on_tracked_host: false,
		cites: [
			{
				file: "scripts/rebuild/64-shipping-commits.ts",
				anchor: "and has an upgrade decision",
			},
		],
	},
];

export const SHIPPING_FIX: Step[] = [
	{
		step: "Change the one tracked path the fix touches: a YEN-owned file at the shared source path, a resource under customizations or yen-cli, or a script.",
		depends_on_tracked_host: true,
		cites: [],
	},
	{
		step: "When the fix touches an inherited or patched file, change the overlay or patch for the reference pipeline and the tracked copy in the same commit, generate the tree again, and write the patch lock again with 48-two-pipelines.ts --lock; the equality check and the lock fail when they differ, and --lock cannot tell a tree that predates the change.",
		depends_on_tracked_host: true,
		cites: [],
	},
	{
		step: "Run the declared gates and both native lanes, and record the upgrade decision that 64-shipping-commits.ts --check requires.",
		depends_on_tracked_host: false,
		cites: [
			{
				file: "scripts/rebuild/64-shipping-commits.ts",
				anchor: "and has an upgrade decision",
			},
		],
	},
	HOST_RECORD,
	{
		step: "Release through /update-yen from the reference pipeline; the tracked host's candidate is not shipped. A version.json bump needs the tracked host's version settings moved in the same commit, or 48-two-pipelines.ts fails.",
		depends_on_tracked_host: false,
		cites: [
			{ file: ".agents/skills/update-yen/SKILL.md", anchor: "| build | 2-5 |" },
		],
	},
];
