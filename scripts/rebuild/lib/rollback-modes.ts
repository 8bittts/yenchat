// The archive, comparison and control modes of `07-rollback-archive.ts`.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { canonicalJson } from "../../lib/rebuild-data";
import { zigDir } from "../24-clean-root";
import { compareBundles, snapBundle } from "../57-host-bundle";
import { unregisterUnder } from "./app-registration";
import { rootIn } from "./build-root";
import { fileSha } from "./build-steps";
import { writeOrCheck } from "./exit-data";
import { argValue, gitShow, mustRun, REPO_ROOT } from "./host";
import {
	ARCHIVE_MANIFEST,
	ARCHIVE_RECORD,
	manifestFindings,
	PATHS,
} from "./rollback-archive";
import { collect, manifestOf } from "./rollback-collect";
import {
	BUNDLE_RECORD,
	type BundleRecord,
	NOT_PROVEN,
	ZMX_LINK,
} from "./rollback-compare";
import { compareLinks } from "./rollback-executables";
import { archivePins, referenceFacts, SPARKLE } from "./rollback-pins";
import {
	CONTROLS_RECORD,
	type Control,
	controlFindings,
} from "./rollback-record";
import { needArg, requireArchive } from "./rollback-run";

/** The public key the released Info.plist carries. */
function sparkleKey(): string {
	const artifact = JSON.parse(
		readFileSync(
			join(REPO_ROOT, "rebuild/captures/reference-artifact.json"),
			"utf8",
		),
	) as { app: { info_plist: { SUPublicEDKey: string } } };
	return artifact.app.info_plist.SUPublicEDKey;
}

export function collectMode(): void {
	const dir = realpathSync(needArg("--collect"));
	const pins = archivePins();
	const ref = referenceFacts();
	collect(dir, pins, {
		inputs: argValue("--inputs") ?? null,
		zigCache: realpathSync(needArg("--zig-cache")),
		zig: zigDir(),
		scratch: realpathSync(needArg("--scratch")),
		urls: {
			engine: ref.engine.source_archive_url,
			zmx: ref.vendors.zmx.source_archive_url,
			release: ref.release.url,
		},
		sparkle: { repository: SPARKLE.repository, artifact: SPARKLE.artifact },
		sparkleKey: sparkleKey(),
	});
	const manifest = manifestOf(dir, pins);
	const findings = manifestFindings(manifest, pins);
	if (findings.length > 0) throw new Error(findings.join("; "));
	const text = canonicalJson(manifest);
	writeFileSync(join(dir, ARCHIVE_MANIFEST), text);
	writeOrCheck(REPO_ROOT, [[ARCHIVE_RECORD, text]], false);
	requireArchive(dir);
	const bytes = manifest.files.reduce((n, f) => n + f.bytes, 0);
	console.log(
		`RAN|rollback-collect|files=${manifest.files.length} bytes=${bytes} named=${manifest.named.length} out=${ARCHIVE_RECORD}`,
	);
}

export function verifyMode(): void {
	requireArchive(needArg("--verify"));
	const pins = archivePins();
	console.log(`RAN|rollback-verify|release=${pins.release.version} findings=0`);
}

// ---------------------------------------------------------------- comparison

/** Copy the app out of the archived DMG, mounted read-only and out of sight. */
function releasedApp(archive: string, dir: string): string {
	const mount = join(dir, "mount");
	const app = join(dir, "YEN.app");
	mkdirSync(mount);
	const dmg = basename(referenceFacts().release.url);
	mustRun("/usr/bin/hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-noautoopen",
		"-mountpoint",
		mount,
		join(archive, PATHS.release, dmg),
	]);
	try {
		mustRun("/bin/cp", ["-Rp", join(mount, "YEN.app"), app]);
	} finally {
		unregisterUnder(mount);
		mustRun("/usr/bin/hdiutil", ["detach", mount]);
	}
	return app;
}

/** The record of the offline output against the release; reads both and runs no file of either. */
function bundleRecord(
	out: string,
	archive: string,
	dir: string,
	scratch: string,
): BundleRecord {
	const app = join(out, "YEN.app");
	const zmx = join(out, "zmx");
	const pinned = join(archive, PATHS.vendor, "zmx/zmx");
	const released = releasedApp(archive, dir);
	const offline = snapBundle(app, out, scratch);
	const release = snapBundle(released, dir, scratch);
	const byStructure = compareBundles(offline, release)
		.filter((o) => o.rule === "macho-structure")
		.map((o) => o.path);
	const { release_record: record } = archivePins().declared;
	return {
		evidence: "executed",
		app_sha256: fileSha(join(app, "Contents/MacOS/yen")),
		offline,
		release_record: gitShow(record.commit, record.path),
		release,
		zmx: { offline_sha256: fileSha(zmx), pinned_sha256: fileSha(pinned) },
		links: [
			...byStructure.map((path) =>
				compareLinks(path, join(app, path), join(released, path), scratch),
			),
			compareLinks(ZMX_LINK, zmx, pinned, scratch),
		],
		not_proven: [...NOT_PROVEN],
	};
}

export function compareMode(): void {
	const out = realpathSync(needArg("--out"));
	const archive = requireArchive(needArg("--archive"));
	const dir = mkdtempSync(
		join(realpathSync(needArg("--scratch")), "rollback-compare-"),
	);
	const scratch = join(dir, "scratch");
	mkdirSync(scratch);
	let bundles: BundleRecord;
	try {
		bundles = bundleRecord(out, archive, dir, scratch);
	} finally {
		unregisterUnder(dir);
		rmSync(dir, { recursive: true, force: true });
	}
	writeOrCheck(REPO_ROOT, [[BUNDLE_RECORD, canonicalJson(bundles)]], false);
	console.log(
		`RAN|rollback-compare|paths=${bundles.offline.length} links=${bundles.links.length} unexplained_bytes=${bundles.links.reduce((n, l) => n + l.unexplained, 0)} out=${BUNDLE_RECORD}`,
	);
}

// ---------------------------------------------------------------- controls

interface Change {
	name: string;
	change: string;
	apply: (copy: string) => void;
}

/** Flip one bit in the middle of a file, so its size stays. */
function flipByte(path: string): void {
	const data = readFileSync(path);
	const at = Math.floor(statSync(path).size / 2);
	data[at] = (data[at] ?? 0) ^ 1;
	writeFileSync(path, data);
}

function changes(): Change[] {
	const packages = archivePins().zigPackages;
	const removed = `${PATHS.zigPackages}/${packages[0]}.tar.gz`;
	const added = `${PATHS.zigPackages}/undeclared-0.0.0.tar.gz`;
	return [
		{
			name: "removed-input",
			change: `${removed} is removed`,
			apply: (copy) => rmSync(join(copy, removed)),
		},
		{
			name: "changed-byte",
			change: `one bit of ${PATHS.zmx} is flipped`,
			apply: (copy) => flipByte(join(copy, PATHS.zmx)),
		},
		{
			name: "undeclared-input",
			change: `${added} is added`,
			apply: (copy) => writeFileSync(join(copy, added), "undeclared\n"),
		},
	];
}

/** Run the real --build on a changed clone of the archive, in its own empty work folder. */
function runControl(archive: string, work: string, c: Change): Control {
	const dir = mkdtempSync(join(work, "control-"));
	const copy = join(dir, "archive");
	const build = join(dir, "work");
	mkdirSync(build);
	mustRun("/bin/cp", ["-Rp", archive, copy]);
	requireArchive(copy);
	c.apply(copy);
	const r = spawnSync(
		process.execPath,
		[
			join(REPO_ROOT, "scripts/rebuild/07-rollback-archive.ts"),
			"--build",
			"--archive",
			copy,
			"--work",
			build,
			"--name",
			"x",
		],
		{ encoding: "utf8", cwd: REPO_ROOT },
	);
	const fail = /^FAIL\|rollback\|(.*)$/m.exec(r.stderr ?? "")?.[1] ?? "";
	const control = {
		name: c.name,
		change: c.change,
		exit: r.status,
		reason: fail,
		root_created: existsSync(rootIn(build, "x")),
	};
	rmSync(dir, { recursive: true, force: true });
	return control;
}

export function controlsMode(): void {
	const archive = requireArchive(needArg("--archive"));
	const work = realpathSync(needArg("--work"));
	const controls = changes().map((c) => runControl(archive, work, c));
	const findings = controlFindings(controls);
	if (findings.length > 0) throw new Error(findings.join("; "));
	writeOrCheck(
		REPO_ROOT,
		[[CONTROLS_RECORD, canonicalJson({ controls, evidence: "executed" })]],
		false,
	);
	console.log(
		`RAN|rollback-controls|controls=${controls.length} failed_before_build=${controls.filter((c) => !c.root_created).length} out=${CONTROLS_RECORD}`,
	);
}
