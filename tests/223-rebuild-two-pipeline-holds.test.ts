// The version-and-identity class of the two-pipeline statement holds only
// while its check passes (`_docs/16-rebuild.md` → Build responsibilities →
// Two pipelines). Each check fails on a fixture where the two pipelines would
// read different content.

import { afterAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { classChecks } from "../scripts/rebuild/48-two-pipelines";
import {
	type RepoFiles,
	repoFiles,
	versionFindings,
} from "../scripts/rebuild/lib/duty-holds";

const ROOT = join(import.meta.dir, "..");
const scratch: string[] = [];
afterAll(() => {
	for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): RepoFiles {
	const root = mkdtempSync(join(tmpdir(), "two-pipeline-holds-"));
	scratch.push(root);
	for (const [p, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, p)), { recursive: true });
		writeFileSync(join(root, p), text);
	}
	const tracked = new Set(Object.keys(files));
	return {
		root,
		files: tracked,
		bytes: (p) => (tracked.has(p) ? readFileSync(join(root, p)) : null),
	};
}

function write(rf: RepoFiles, path: string, text: string): void {
	writeFileSync(join(rf.root, path), text);
}

const PROJECT = "yen-app/YEN.xcodeproj/project.pbxproj";
const PROJECT_TEXT = [
	"MARKETING_VERSION = 1.313;",
	"CURRENT_PROJECT_VERSION = 1313;",
	"MARKETING_VERSION = 1.313;",
	"CURRENT_PROJECT_VERSION = 1313;",
	`shellScript = "exec tracked-bundle.sh '.git=.git' 'public/stable/version.json=public/stable/version.json'";`,
].join("\n");

function versionRepo(version: string, project = PROJECT_TEXT): RepoFiles {
	const rf = fixture({
		"public/stable/version.json": `{\n  "version": "${version}"\n}\n`,
		[PROJECT]: project,
		"yen-app/inherited/macos/YEN-Info.plist":
			"<dict><key>YENCommit</key><string></string></dict>\n",
		"scripts/lib/version-utils.sh": "",
	});
	copyFileSync(
		join(ROOT, "scripts/lib/version-utils.sh"),
		join(rf.root, "scripts/lib/version-utils.sh"),
	);
	return rf;
}

describe("version and identity: the host stamps what the reference writes", () => {
	test("settings equal to version.json pass", () => {
		const { findings, receipt } = versionFindings(versionRepo("1.313"));
		expect(findings).toEqual([]);
		expect(receipt).toEqual({ host_settings_compared: 4 });
	});

	test("a version.json bump the host project does not follow fails", () => {
		const { findings } = versionFindings(versionRepo("1.314"));
		expect(findings).toEqual([
			`version-and-identity|host|MARKETING_VERSION = 1.313 in ${PROJECT}; 02-sync-versions.sh writes 1.314`,
			`version-and-identity|host|MARKETING_VERSION = 1.313 in ${PROJECT}; 02-sync-versions.sh writes 1.314`,
			`version-and-identity|host|CURRENT_PROJECT_VERSION = 1313 in ${PROJECT}; 02-sync-versions.sh writes 1314`,
			`version-and-identity|host|CURRENT_PROJECT_VERSION = 1313 in ${PROJECT}; 02-sync-versions.sh writes 1314`,
		]);
	});

	test("a bundle phase that stops reading the checkout's commit fails", () => {
		const rf = versionRepo("1.313", PROJECT_TEXT.replace("'.git=.git' ", ""));
		expect(versionFindings(rf).findings).toEqual([
			"version-and-identity|host|the bundle phase does not map '.git=.git', so the driver would not read the reference's version.json or commit",
		]);
	});

	test("a literal version in the host plist fails", () => {
		const rf = versionRepo("1.313");
		write(
			rf,
			"yen-app/inherited/macos/YEN-Info.plist",
			"<dict><key>CFBundleVersion</key><string>1300</string></dict>\n",
		);
		expect(versionFindings(rf).findings).toEqual([
			"version-and-identity|host|yen-app/inherited/macos/YEN-Info.plist holds CFBundleVersion 1300; the build settings must supply it",
		]);
	});

	test("an unreadable version and a project with no setting fail closed", () => {
		const rf = versionRepo("not-a-version", "nothing here");
		const { findings } = versionFindings(rf);
		expect(findings).toContain(
			"version-and-identity|reference|cannot read the version from public/stable/version.json",
		);
		expect(findings).toContain(
			`version-and-identity|host|no version setting in ${PROJECT}`,
		);
	});
});

describe("the committed repository", () => {
	test("the version and identity class holds", () => {
		const { findings, receipts } = classChecks(repoFiles(ROOT));
		expect(findings).toEqual([]);
		expect(Object.keys(receipts)).toEqual(["version-and-identity"]);
		expect(
			(receipts["version-and-identity"] as Record<string, number>)
				.host_settings_compared,
		).toBeGreaterThan(0);
	});
});
