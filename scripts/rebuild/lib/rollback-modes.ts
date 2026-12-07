// The archive, snapshot and control modes of `07-rollback-archive.ts`.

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
import { type SnapEntry, snapBundle } from "../57-host-bundle";
import { unregisterUnder } from "./app-registration";
import { rootIn } from "./build-root";
import { fileSha } from "./build-steps";
import { pathCounts } from "./candidate-root-build";
import { writeOrCheck } from "./exit-data";
import { argValue, mustRun, REPO_ROOT } from "./host";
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
	type ZmxFacts,
} from "./rollback-compare";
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
		packageUrls: Object.fromEntries(
			ref.engine.dependencies.flatMap((d) =>
				d.hash && d.url ? [[d.hash, d.url]] : [],
			),
		),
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

// ---------------------------------------------------------------- snapshots

interface WorkSnapshot {
	app_sha256: string;
	bundle: SnapEntry[];
	zmx: ZmxFacts | null;
}

const NAMES = ["offline", "networked", "release"] as const;
const snapshotPath = (work: string, name: string) =>
	join(work, `snapshot-${name}.json`);

function rootSnapshot(root: string): WorkSnapshot {
	const app = join(root, "out/YEN.app");
	const zmx = join(root, "out/zmx");
	const scratch = mkdtempSync(join(root, "tmp/snapshot-"));
	return {
		app_sha256: fileSha(join(app, "Contents/MacOS/yen")),
		bundle: snapBundle(app, root, scratch),
		zmx: {
			sha256: fileSha(zmx),
			embeds_root: (pathCounts(zmx, { root }).root ?? 0) > 0,
		},
	};
}

/** The app of the archived DMG, mounted read-only and out of sight, then copied and detached. */
function releaseSnapshot(archive: string, work: string): WorkSnapshot {
	const dir = mkdtempSync(join(work, "release-"));
	const mount = join(dir, "mount");
	const app = join(dir, "YEN.app");
	mkdirSync(mount);
	mkdirSync(join(dir, "scratch"));
	const dmg = join(
		archive,
		PATHS.release,
		basename(referenceFacts().release.url),
	);
	mustRun("/usr/bin/hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-noautoopen",
		"-mountpoint",
		mount,
		dmg,
	]);
	try {
		mustRun("/bin/cp", ["-Rp", join(mount, "YEN.app"), app]);
	} finally {
		unregisterUnder(mount);
		mustRun("/usr/bin/hdiutil", ["detach", mount]);
	}
	const snapshot = {
		app_sha256: fileSha(join(app, "Contents/MacOS/yen")),
		bundle: snapBundle(app, dir, join(dir, "scratch")),
		zmx: null,
	};
	unregisterUnder(dir);
	rmSync(dir, { recursive: true, force: true });
	return snapshot;
}

export function snapshotMode(): void {
	const name = needArg("--snapshot");
	if (!NAMES.some((n) => n === name))
		throw new Error(`--snapshot takes one of ${NAMES.join(", ")}`);
	const work = realpathSync(needArg("--work"));
	const snapshot =
		name === "release"
			? releaseSnapshot(requireArchive(needArg("--archive")), work)
			: rootSnapshot(rootIn(work, needArg("--name")));
	writeFileSync(snapshotPath(work, name), JSON.stringify(snapshot));
	console.log(
		`RAN|rollback-snapshot|name=${name} paths=${snapshot.bundle.length} zmx=${snapshot.zmx ? 1 : 0}`,
	);
}

export function compareMode(): void {
	const work = realpathSync(needArg("--work"));
	const read = (name: string) =>
		JSON.parse(readFileSync(snapshotPath(work, name), "utf8")) as WorkSnapshot;
	const offline = read("offline");
	const networked = read("networked");
	if (!offline.zmx || !networked.zmx)
		throw new Error("a root's snapshot holds no zmx");
	const record: BundleRecord = {
		evidence: "executed",
		app_sha256: offline.app_sha256,
		offline: offline.bundle,
		networked: networked.bundle,
		release: read("release").bundle,
		zmx: { offline: offline.zmx, networked: networked.zmx },
	};
	writeOrCheck(REPO_ROOT, [[BUNDLE_RECORD, canonicalJson(record)]], false);
	console.log(
		`RAN|rollback-compare|paths=${record.offline.length} out=${BUNDLE_RECORD}`,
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
