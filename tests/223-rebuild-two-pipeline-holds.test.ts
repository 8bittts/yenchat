// The patched-file and version-and-identity classes of the two-pipeline
// statement hold only while their checks pass (`_docs/16-rebuild.md` →
// Build responsibilities → Two pipelines). Each check fails on a fixture
// where the two pipelines would read different content.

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
	lockBody,
	lockText,
	PATCH_LOCK,
	patchedFindings,
	patchInputs,
	type RepoFiles,
	repoFiles,
	treeFindings,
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

const COPY = "macos/Sources/App/Patched.swift";
const HOST = `yen-app/inherited/${COPY}`;

function patchRepo(): RepoFiles {
	const rf = fixture({
		"yen-terminal/apply-overlays.sh":
			'source "$REPO_ROOT/scripts/lib/overlay-files.sh"\n',
		"yen-terminal/.ghostty-baseline": "pin-1\n",
		"yen-terminal/VENDOR_INFO.txt": "Version: pin-1\n",
		"scripts/lib/overlay-files.sh": "apply() { :; }\n",
		"scripts/lib/overlay-phases/07-patches.sh":
			'python3 "$REPO_ROOT/scripts/lib/patch-file.py" scripts/lib/patches/focus.old\n',
		"scripts/lib/patch-file.py": "print('patch')\n",
		"scripts/lib/patches/focus.old": "old\n",
		"scripts/lib/patches/focus.new": "new\n",
		"rebuild/rows/tracked-host.jsonl": `${JSON.stringify({ class: "inherited-patched", path: COPY, host: HOST })}\n${JSON.stringify({ class: "overlay", path: "macos/Other.swift", host: "yen-terminal/x" })}\n`,
		[HOST]: "patched\n",
	});
	const { body, findings } = lockBody(rf);
	expect(findings).toEqual([]);
	mkdirSync(join(rf.root, "rebuild/duties"), { recursive: true });
	write(rf, PATCH_LOCK, lockText(body));
	return rf;
}

describe("patched files: the patch lock", () => {
	test("the inputs follow every scripts/lib file the pipeline names", () => {
		const rf = patchRepo();
		expect(patchInputs(rf).paths).toEqual([
			"scripts/lib/overlay-files.sh",
			"scripts/lib/overlay-phases/07-patches.sh",
			"scripts/lib/patch-file.py",
			"scripts/lib/patches/focus.new",
			"scripts/lib/patches/focus.old",
			"yen-terminal/.ghostty-baseline",
			"yen-terminal/VENDOR_INFO.txt",
			"yen-terminal/apply-overlays.sh",
		]);
		expect(patchedFindings(rf)).toEqual([]);
	});

	test("a patch that changes without its copy fails", () => {
		const rf = patchRepo();
		write(rf, "scripts/lib/patches/focus.new", "newer\n");
		const f = patchedFindings(rf);
		expect(f).toHaveLength(1);
		expect(f[0]).toContain(
			"1 patch pipeline input(s) changed since the copies were locked (scripts/lib/patches/focus.new)",
		);
	});

	test("an engine pin that moves without the copies fails", () => {
		const rf = patchRepo();
		write(rf, "yen-terminal/.ghostty-baseline", "pin-2\n");
		expect(patchedFindings(rf)[0]).toContain("yen-terminal/.ghostty-baseline");
	});

	test("a copy edited without a pipeline change fails", () => {
		const rf = patchRepo();
		write(rf, HOST, "edited by hand\n");
		expect(patchedFindings(rf)).toEqual([
			expect.stringContaining(
				`1 patched copy(ies) changed since the lock (${COPY})`,
			),
		]);
	});

	test("a pipeline file that names an untracked helper fails", () => {
		const rf = patchRepo();
		write(
			rf,
			"scripts/lib/overlay-files.sh",
			'source "$REPO_ROOT/scripts/lib/overlay-gone.sh"\n',
		);
		expect(patchedFindings(rf)).toContain(
			"patched-file|input|scripts/lib/overlay-gone.sh is named by the pipeline but not tracked",
		);
	});

	test("a missing lock fails", () => {
		const rf = patchRepo();
		rmSync(join(rf.root, PATCH_LOCK));
		expect(patchedFindings(rf)).toEqual([
			`patched-file|lock|${PATCH_LOCK} is missing`,
		]);
	});

	test("a pipeline file that leaves the repository fails", () => {
		const rf = patchRepo();
		rf.files.delete("scripts/lib/patches/focus.new");
		expect(patchedFindings(rf)[0]).toContain(
			"1 patch pipeline input(s) changed since the copies were locked (scripts/lib/patches/focus.new)",
		);
	});

	test("a lock whose text is not what --lock writes fails", () => {
		const rf = patchRepo();
		const lock = readFileSync(join(rf.root, PATCH_LOCK), "utf8");
		write(rf, PATCH_LOCK, lock.replace('"written_when"', '"written_once"'));
		expect(patchedFindings(rf)).toEqual([
			`patched-file|lock|${PATCH_LOCK} is not the text --lock writes; write it again with 48-two-pipelines.ts --lock`,
		]);
	});

	test("--lock refuses a copy that differs from the generated file", () => {
		const rf = patchRepo();
		const tree = join(rf.root, "tree");
		mkdirSync(dirname(join(tree, COPY)), { recursive: true });
		writeFileSync(join(tree, COPY), "patched\n");
		expect(treeFindings(rf, tree)).toEqual([]);
		writeFileSync(join(tree, COPY), "patched differently\n");
		expect(treeFindings(rf, tree)).toEqual([
			`patched-file|tree|${HOST} differs from the generated ${COPY}`,
		]);
		expect(treeFindings(rf, join(rf.root, "no-tree"))[0]).toContain(
			"is missing",
		);
	});
});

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
	test("both classes hold", () => {
		const { findings, receipts } = classChecks(repoFiles(ROOT));
		expect(findings).toEqual([]);
		const patched = receipts["patched-file"] as Record<string, number>;
		expect(patched.copies).toBeGreaterThan(100);
		expect(patched.inputs).toBeGreaterThan(100);
		expect(
			(receipts["version-and-identity"] as Record<string, number>)
				.host_settings_compared,
		).toBeGreaterThan(0);
	});
});
