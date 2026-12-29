// A stand-in repository root for `verify-audit-layers.sh`.
//
// The verifier resolves the repository from its own location and reads the
// Ghostty baseline pin and the tracked-host manifest from it. A Ghostty audit
// can pass only when the pin is ahead of the revision the manifest pins, which
// is never true of a checkout with no vendor bump in progress. This fixture
// holds a copy of the verifier, the files its preflight needs, a baseline pin
// and a manifest revision, so a test can state both.

import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The host files a Ghostty audit compares and builds. */
export const HOST_AUDIT_INPUTS = [
	"yen-app/YEN.xcodeproj/project.pbxproj",
	"yen-app/engine.json",
	"yen-app/engine-share.json",
	"scripts/lib/host-app.sh",
	"scripts/rebuild/35-inherited-bump.ts",
	"scripts/rebuild/36-upstream-surface.ts",
];

const VERIFIER = ".agents/skills/update-yen/scripts/verify-audit-layers.sh";

export interface AuditRoot {
	root: string;
	/** The copied verifier; run it with `bash`. */
	script: string;
	/** The first 12 characters of the baseline pin and of the tracked revision. */
	pin12: string;
	tracked12: string;
	/** The pinned release of the terminal library, and the last one before the audited additions. */
	vt: string;
	vtSince: string;
}

export function makeAuditRoot(
	repoRoot: string,
	options: {
		pin?: string;
		/** `null` writes no manifest; `""` writes one with no revision line. */
		tracked?: string | null;
		binaryVendors?: string[];
	} = {},
): AuditRoot {
	const pin = options.pin ?? "b".repeat(40);
	const tracked =
		options.tracked === undefined ? "a".repeat(40) : options.tracked;
	const root = mkdtempSync(join(tmpdir(), "yen-audit-root-"));
	const write = (path: string, body: string) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), body);
	};
	mkdirSync(dirname(join(root, VERIFIER)), { recursive: true });
	copyFileSync(join(repoRoot, VERIFIER), join(root, VERIFIER));
	for (const path of [
		"yen-terminal/prepare-engine.sh",
		"scripts/04-verify-branding.sh",
		"scripts/03-verify-components.sh",
		"_docs/04-security.md",
		...HOST_AUDIT_INPUTS,
	]) {
		write(path, "stand-in\n");
	}
	write("yen-terminal/.ghostty-baseline", `upstream_commit=${pin}\n`);
	const [vt, vtSince] = ["1.1.0", "1.0.2"];
	write(
		"scripts/49-vendor-vt.ts",
		`console.log("RAN|vt-additions|from=${vtSince} to=${vt} added=2 removed=0 changed=1 disposed=2 findings=0")`,
	);
	write(
		"scripts/lib/vt-proof.ts",
		`console.log("RAN|vt-proof|version=${vt} tests=700 replay=${"a".repeat(64)} pair=${"b".repeat(64)}")`,
	);
	write(
		"yen-terminal/.vt-baseline",
		`upstream_version=${vt}\nadditions_since=${vtSince}\n`,
	);
	for (const vendor of options.binaryVendors ?? []) {
		write(`yen-terminal/.${vendor}-baseline`, "version=stand-in\n");
	}
	if (tracked !== null) {
		write(
			"rebuild/host/inherited-files.tsv",
			tracked === ""
				? "# scope=macos/\n"
				: `# revision=${tracked}\n# scope=macos/\n`,
		);
	}
	return {
		root,
		script: join(root, VERIFIER),
		pin12: pin.slice(0, 12),
		tracked12: (tracked ?? "").slice(0, 12),
		vt,
		vtSince,
	};
}
