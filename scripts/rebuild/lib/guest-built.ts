// The candidate as a guest run installs it. `builtFromTar` takes the signed
// copy that the receipt names (`signed-candidate.ts`): the tar's digest, its
// manifest and the tree's host inputs must match before anything is packed.
//
// The bundle is only read on this Mac: its Info.plist through `plutil`, and its
// executable's bytes. It is packed once per scratch folder, sent through the SSH
// target into the clone, and checked by digest there.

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
import type { CandidateIdentity } from "./candidate-builds";
import { bundleManifest } from "./candidate-root-build";
import { type HostInputs, hostInputs } from "./host-inputs";
import { signedCandidate } from "./signed-candidate";

export const BUILT_CONFIGURATION = "ReleaseLocal";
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
	/** For the candidate (`builtFromTar`): the signed copy's tar and manifest, and the commit its root fetched. */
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

/**
 * The bundle of the candidate's signed copy (`09-signed-candidate.ts`),
 * packed for the guest like a work folder's. The tar's digest must be the
 * copy's before anything is unpacked, the copy must be of this tree's host
 * inputs, and the unpacked bundle's manifest
 * (`candidate-root-build.ts` → `bundleManifest`) must be the copy's;
 * the tar may hold nothing beside `YEN.app`. The unpacked copy
 * is unregistered from LaunchServices and removed once packed; no file in it
 * is executed.
 */
export function builtFromTar(
	root: string,
	tar: string,
	scratch: string,
	build: CandidateIdentity = signedCandidate(root),
	now: HostInputs = hostInputs(root),
	unregister: (dir: string) => unknown = unregisterUnder,
): BuiltBundle {
	if (!lstatSync(tar, { throwIfNoEntry: false })?.isFile())
		throw new Error(`${tar}: no such tar`);
	const tarSha = sha256(readFileSync(tar));
	if (build.tar_sha256 !== tarSha)
		throw new Error(
			"the tar is not the signed copy of the candidate that the receipt names",
		);
	if (
		build.host_inputs.sha256 !== now.sha256 ||
		build.host_inputs.files !== now.files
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
		if (sha256(canonicalJson(bundleManifest(app))) !== build.manifest_sha256)
			throw new Error(
				"the unpacked bundle is not the bundle the candidate receipt names",
			);
		const base = {
			...appFacts(app, build.host_inputs),
			candidate: {
				commit: build.commit,
				manifest_sha256: build.manifest_sha256,
				tar_sha256: tarSha,
			},
		};
		return packApp(app, base, scratch);
	} finally {
		unregister(unpack);
		rmSync(unpack, { recursive: true, force: true });
	}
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
