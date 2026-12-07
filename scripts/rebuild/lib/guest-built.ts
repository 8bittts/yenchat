// A locally built app for the guest app probes (`_docs/16-rebuild.md` →
// Reference runs in the guest). `28-guest-run.ts --probe app-* --built <54
// work folder>` installs the tracked host bundle that `54-tracked-build.ts`
// built in place of the downloaded release, so a fix on `main` runs in the
// guest before it ships. `--built <tar>` installs the bundle of the candidate
// clean root's tar instead (`builtFromTar`), after its manifest matches the
// committed candidate receipt.
//
// The bundle is only read on this Mac: its stamp, its Info.plist through
// `plutil`, and its executable's bytes. It is packed once per scratch folder,
// sent through the SSH target into the clone, and checked by digest there.
// `fixProofFindings` judges the committed records of one fix proof.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { unregisterUnder } from "./app-registration";
import { bundleManifest, CANDIDATE_RECORD } from "./candidate-root-build";
import { APP_PROBES } from "./guest-run";
import { type HostInputs, hostInputs, workInputs } from "./host-inputs";

export const BUILT_CONFIGURATION = "ReleaseLocal";
/** The app bundle a `54 --config ReleaseLocal --action build` leaves in its work folder. */
export const BUILT_APP = `dd/Build/Products/${BUILT_CONFIGURATION}/YEN.app`;
/**
 * Paths only the fixed executable holds: the developer-tools folders that
 * `DeveloperToolAvailability` tests before git starts
 * (`rebuild/tracked/bundle-differences.json`, `content:Contents/MacOS/yen`).
 */
export const FIX_LITERALS = [
	"/var/db/xcode_select_link",
	"/Library/Developer/CommandLineTools",
	"/Applications/Xcode.app/Contents/Developer",
];

/** What a probe record says about the built app it installed. */
export interface BuiltRecord {
	archive_sha256: string;
	bundle_id: string;
	/** `YENCommit` of the bundle's Info.plist. */
	commit: string;
	configuration: string;
	/** How many of FIX_LITERALS the executable holds. */
	fix_literals: number;
	host_inputs: HostInputs;
	version: string;
	/** For a bundle from a clean root's tar (`builtFromTar`): the tar, the receipt's manifest and the commit the root fetched. */
	candidate?:
		| { commit: string; manifest_sha256: string; tar_sha256: string }
		| undefined;
}

export interface BuiltBundle {
	archive: Buffer;
	record: BuiltRecord;
}

function plistValue(plist: string, key: string): string {
	const out = spawnSync("plutil", ["-extract", key, "raw", plist], {
		encoding: "utf8",
	});
	const value = out.stdout?.trim() ?? "";
	if (out.status !== 0 || value === "")
		throw new Error(`${plist} has no ${key}`);
	return value;
}

/** How many of `literals` occur in `bytes`. */
export function literalCount(bytes: Buffer, literals: string[]): number {
	return literals.filter((l) => bytes.includes(Buffer.from(l, "utf8"))).length;
}

/**
 * The built bundle of a `54` work folder, packed as a gzipped tar without
 * extended attributes. Throws when the folder's stamp is not this tree's
 * host inputs (`workInputs`), when the app is missing, or when its
 * executable lacks the fix. The archive and its sidecar are written once to
 * `scratch` and reused while the sidecar names the same inputs and commit.
 */
export function builtBundle(
	root: string,
	work: string,
	scratch: string,
): BuiltBundle {
	const inputs = workInputs(root, work, BUILT_CONFIGURATION);
	const app = join(work, BUILT_APP);
	if (!lstatSync(app, { throwIfNoEntry: false })?.isDirectory())
		throw new Error(`${app}: no built app in the work folder`);
	return packApp(app, appFacts(app, inputs), scratch);
}

/** What the record names of a bundle; throws when its executable lacks the fix. */
function appFacts(
	app: string,
	inputs: HostInputs,
): Omit<BuiltRecord, "archive_sha256"> {
	const plist = join(app, "Contents/Info.plist");
	const executable = join(
		app,
		"Contents/MacOS",
		plistValue(plist, "CFBundleExecutable"),
	);
	const base = {
		bundle_id: plistValue(plist, "CFBundleIdentifier"),
		commit: plistValue(plist, "YENCommit"),
		configuration: BUILT_CONFIGURATION,
		fix_literals: literalCount(readFileSync(executable), FIX_LITERALS),
		host_inputs: inputs,
		version: plistValue(plist, "CFBundleShortVersionString"),
	};
	if (base.fix_literals !== FIX_LITERALS.length)
		throw new Error(
			`${executable} holds ${base.fix_literals} of ${FIX_LITERALS.length} fix paths; it was not built from the fix`,
		);
	return base;
}

/**
 * Pack `app` as a gzipped tar without extended attributes, once per
 * `scratch` while the sidecar names the same facts.
 */
function packApp(
	app: string,
	base: Omit<BuiltRecord, "archive_sha256">,
	scratch: string,
): BuiltBundle {
	mkdirSync(scratch, { recursive: true });
	const tgz = join(scratch, "built-app.tgz");
	const sidecar = join(scratch, "built-app.json");
	const key = JSON.stringify(base);
	if (
		!existsSync(tgz) ||
		!existsSync(sidecar) ||
		readFileSync(sidecar, "utf8") !== key
	) {
		const packed = spawnSync(
			"tar",
			[
				"--no-mac-metadata",
				"--no-xattrs",
				"-czf",
				tgz,
				"-C",
				dirname(app),
				"YEN.app",
			],
			{
				env: {
					COPYFILE_DISABLE: "1",
					NODE_ENV: "production",
					PATH: "/usr/bin:/bin",
				},
			},
		);
		if (packed.status !== 0)
			throw new Error(`tar of the built app exited ${packed.status}`);
		writeFileSync(sidecar, key);
	}
	const archive = readFileSync(tgz);
	return { archive, record: { ...base, archive_sha256: sha256(archive) } };
}

/** The fields of the candidate root's receipt (`rebuild/build/candidate/root.json`) a tar is checked against. */
export interface TarReceipt {
	commit: string;
	host_inputs: HostInputs;
	bundle: { manifest_sha256: string };
}

/**
 * The bundle of a candidate clean root's tar (`86-candidate-root.ts --pack`),
 * packed for the guest like a work folder's. The receipt must be built from
 * this tree's host inputs, and the unpacked bundle's manifest
 * (`candidate-root-build.ts` → `bundleManifest`) must be the one the
 * receipt names; the tar may hold nothing beside `YEN.app`. The unpacked copy
 * is unregistered from LaunchServices and removed once packed; no file in it
 * is executed.
 */
export function builtFromTar(
	root: string,
	tar: string,
	scratch: string,
	receipt: TarReceipt = readReceipt(root),
	now: HostInputs = hostInputs(root),
): BuiltBundle {
	if (!lstatSync(tar, { throwIfNoEntry: false })?.isFile())
		throw new Error(`${tar}: no such tar`);
	if (
		receipt.host_inputs.sha256 !== now.sha256 ||
		receipt.host_inputs.files !== now.files
	)
		throw new Error(
			"the candidate receipt was built from other host inputs than this tree holds",
		);
	mkdirSync(scratch, { recursive: true });
	const unpack = mkdtempSync(join(scratch, "unpack-"));
	try {
		const r = spawnSync(
			"/usr/bin/tar",
			["--no-mac-metadata", "-xf", tar, "-C", unpack],
			{ env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" } },
		);
		if (r.status !== 0) throw new Error(`tar -xf exited ${r.status}`);
		const stray = readdirSync(unpack).filter((n) => n !== "YEN.app");
		if (stray.length > 0)
			throw new Error(`the tar holds ${stray.join(", ")} beside YEN.app`);
		const app = join(unpack, "YEN.app");
		if (
			sha256(canonicalJson(bundleManifest(app))) !==
			receipt.bundle.manifest_sha256
		)
			throw new Error(
				"the unpacked bundle is not the bundle the candidate receipt names",
			);
		const base = {
			...appFacts(app, receipt.host_inputs),
			candidate: {
				commit: receipt.commit,
				manifest_sha256: receipt.bundle.manifest_sha256,
				tar_sha256: sha256(readFileSync(tar)),
			},
		};
		return packApp(app, base, scratch);
	} finally {
		unregisterUnder(unpack);
		rmSync(unpack, { recursive: true, force: true });
	}
}

function readReceipt(root: string): TarReceipt {
	return JSON.parse(
		readFileSync(join(root, CANDIDATE_RECORD), "utf8"),
	) as TarReceipt;
}

const SAFE = /^[A-Za-z0-9._-]+$/;

/**
 * Unpack the pushed built app (`app.tgz`) into /Applications after checking
 * its digest. Records whether the archive or the app carries a quarantine
 * attribute, what Gatekeeper and `codesign` say, whether the signature is
 * ad hoc, and the bundle's identifier, version and commit. Nothing here
 * changes a Gatekeeper, SIP or TCC setting.
 */
export function installBuiltScript(
	runDir: string,
	appPath: string,
	archiveSha256: string,
): string {
	if (!/^[0-9a-f]{64}$/.test(archiveSha256))
		throw new Error("bad built archive digest");
	for (const path of [runDir, appPath])
		if (!/^\/[A-Za-z0-9._/-]+$/.test(path)) throw new Error("unsafe path");
	const R = runDir;
	return `set -e
test "$(shasum -a 256 "${R}/app.tgz" | cut -d' ' -f1)" = "${archiveSha256}"
echo "archive_sha256=verified"
echo "archive_quarantine=$(xattr "${R}/app.tgz" | grep -c com.apple.quarantine || true)"
test ! -e "${appPath}"
mkdir "${R}/built"
tar -xzf "${R}/app.tgz" -C "${R}/built"
test -d "${R}/built/YEN.app"
ditto "${R}/built/YEN.app" "${appPath}"
echo "app_quarantine=$(xattr -r "${appPath}" | grep -c com.apple.quarantine || true)"
echo "gatekeeper=$(spctl -a -t exec "${appPath}" > /dev/null 2>&1 && echo accepted || echo rejected)"
echo "codesign=$(codesign --verify --deep --strict "${appPath}" > /dev/null 2>&1 && echo verified || echo failed)"
echo "signature=$(codesign -dv "${appPath}" 2>&1 | grep -q '^Signature=adhoc$' && echo adhoc || echo other)"
echo "bundle_id=$(defaults read "${appPath}/Contents/Info.plist" CFBundleIdentifier)"
echo "version=$(defaults read "${appPath}/Contents/Info.plist" CFBundleShortVersionString)"
echo "commit=$(defaults read "${appPath}/Contents/Info.plist" YENCommit)"
echo "marker=install"
`;
}

/** Refuse a guest install that is not the packed bundle; returns nothing. */
export function checkBuiltInstall(
	installed: Map<string, string>,
	built: BuiltRecord,
): void {
	if (installed.get("archive_sha256") !== "verified")
		throw new Error("the built archive was not verified in the guest");
	for (const key of ["bundle_id", "version", "commit"] as const) {
		const value = installed.get(key) ?? "";
		if (!SAFE.test(value) || value !== built[key])
			throw new Error(
				`the installed ${key} ${value || "none"} is not the built ${built[key]}`,
			);
	}
}

// ------------------------------------------------------------ the fix proof

/** The fields of a committed probe record the fix proof reads. */
export interface ProbeRecord {
	id: string;
	probe: string;
	installer_seen: boolean;
	/** Seconds after the launch at which the dialog was first seen. */
	installer_seen_seconds?: number | null;
	install_requests_from_app?: number;
	/** The folder the probe names for the pane; the watch step's `prompt_folders` marker is what the guest saw. */
	pane_folder?: string;
	/** `probe` is what the probe names, `mode` what the guest read back before the launch. */
	sidebar?: { mode?: string | null; probe?: string };
	/** Each guest step with the key-value lines it printed. */
	steps?: { name: string; markers: Record<string, string> }[];
	watch_seconds?: number;
	app?: {
		alive_at_end?: string;
		pane_shell?: string;
		sha256?: string;
		source?: string;
		crash_yencrash?: number;
		crash_ips?: number;
	};
	built?: BuiltRecord;
	cli_calls?: number;
	prompts?: number;
}

/** The records of one fix proof, by role. */
export interface FixProof {
	/** `/usr/bin/true`: must show no dialog. */
	control: ProbeRecord;
	/** The `/usr/bin/git` shim alone: must show the dialog. */
	shim: ProbeRecord;
	/** The built app's probes: each must run to the end with a pane and show no dialog. */
	built: ProbeRecord[];
	/** The release's docked-sidebar probe: must show the dialog again. */
	release: ProbeRecord;
	/** The release digest the release probe must have installed. */
	releaseSha256: string;
}

/** The app probes the built app must pass. */
export const FIX_PROOF_PROBES = ["app-home", "app-repo", "app-repo-sidebar"];

/** Each rule a built-app probe must meet, with the reason it states when broken. */
const BUILT_RULES: [string, (r: ProbeRecord) => boolean][] = [
	["not a built-app probe", (r) => r.app?.source === "built" && !!r.built],
	["the built app opened the dialog", (r) => !r.installer_seen],
	[
		"the log names install requests from the app",
		(r) => r.install_requests_from_app === 0,
	],
	[
		"the app did not live to the end of the watch",
		(r) => r.app?.alive_at_end === "yes",
	],
	["the app had no pane shell", (r) => r.app?.pane_shell === "yes"],
	[
		"the pane never reached its first prompt",
		(r) => (r.prompts ?? 0) > 0 && (r.cli_calls ?? 0) > 0,
	],
	[
		"the guest holds a crash record",
		(r) => r.app?.crash_yencrash === 0 && r.app?.crash_ips === 0,
	],
	[
		"the built executable lacks the fix",
		(r) => r.built?.fix_literals === FIX_LITERALS.length,
	],
];

function builtFindings(r: ProbeRecord): string[] {
	return BUILT_RULES.filter(([, ok]) => !ok(r)).map(
		([reason]) => `${r.id}: ${reason}`,
	);
}

/** What the record's step `step` printed for `key`. */
function marker(r: ProbeRecord, step: string, key: string): string | undefined {
	return r.steps?.find((s) => s.name === step)?.markers[key];
}

/**
 * Why an app probe's pane and sidebar are not the ones its probe names. The
 * guest saw both: the folder of each prompt during the watch, and the
 * sidebar preference it read back before the launch.
 */
function sceneFindings(r: ProbeRecord): string[] {
	const spec = APP_PROBES[r.probe];
	if (!spec) return [];
	const out: string[] = [];
	if (
		r.pane_folder !== spec.folder ||
		marker(r, "app-watch", "prompt_folders") !== `${spec.folder},`
	)
		out.push(
			`${r.id}: the pane's prompts were not all in the ${spec.folder} folder`,
		);
	const mode = spec.sidebar === "persistent" ? "persistent" : "unset";
	if (r.sidebar?.probe !== spec.sidebar || r.sidebar?.mode !== mode)
		out.push(`${r.id}: the tab sidebar preference was not ${mode}`);
	return out;
}

/**
 * Why the records are not runs on one guest system. A built app opens no
 * dialog on a guest that has the developer tools, so "no dialog" counts only
 * on the system where the git shim and the release opened it: every record
 * names one macOS build, and the app probes one `/usr/bin/git`.
 */
function systemFindings(proof: FixProof): string[] {
	const apps = [...proof.built, proof.release];
	const builds = new Set(
		[proof.control, proof.shim, ...apps].map((r) =>
			marker(r, "identify", "build"),
		),
	);
	const gits = new Set(
		apps.map((r) => marker(r, "system-tools", "git_sha256")),
	);
	const one = (set: Set<string | undefined>) =>
		set.size === 1 && !set.has(undefined);
	return one(builds) && one(gits)
		? []
		: ["the records do not name one guest system"];
}

/** Why the release's docked-sidebar probe does not show the dialog the built app must not show. */
function releaseFindings(rel: ProbeRecord, releaseSha256: string): string[] {
	const out: string[] = [];
	if (
		rel.probe !== "app-repo-sidebar" ||
		rel.app?.source === "built" ||
		rel.app?.sha256 !== releaseSha256
	)
		out.push(`${rel.id}: not the release's docked-sidebar probe`);
	if (!rel.installer_seen || !((rel.install_requests_from_app ?? 0) > 0))
		out.push(
			`${rel.id}: the release showed no dialog, so "no dialog" may be a dead watcher`,
		);
	return [...out, ...sceneFindings(rel)];
}

/** Why the records do not prove the fix, or an empty list. */
export function fixProofFindings(proof: FixProof): string[] {
	const out: string[] = [];
	if (proof.control.probe !== "control" || proof.control.installer_seen)
		out.push(
			`${proof.control.id}: the control must be /usr/bin/true with no dialog`,
		);
	if (proof.shim.probe !== "git" || !proof.shim.installer_seen)
		out.push(
			`${proof.shim.id}: the git shim control saw no dialog, so the watcher is not proven`,
		);
	const probes = proof.built.map((r) => r.probe).sort();
	if (JSON.stringify(probes) !== JSON.stringify([...FIX_PROOF_PROBES].sort()))
		out.push(
			`built probes are ${probes.join(",")}, not ${FIX_PROOF_PROBES.join(",")}`,
		);
	// A watch that ends before the release shows the dialog proves nothing.
	const shown =
		proof.release.installer_seen_seconds ?? Number.POSITIVE_INFINITY;
	for (const r of proof.built) {
		out.push(...builtFindings(r), ...sceneFindings(r));
		if (!((r.watch_seconds ?? 0) > shown))
			out.push(`${r.id}: the watch ended before the release showed the dialog`);
	}
	const archives = new Set(proof.built.map((r) => r.built?.archive_sha256));
	const inputs = new Set(proof.built.map((r) => r.built?.host_inputs.sha256));
	if (archives.size !== 1 || inputs.size !== 1)
		out.push("the built probes did not install one archive of one build");
	return [
		...out,
		...releaseFindings(proof.release, proof.releaseSha256),
		...systemFindings(proof),
	];
}
