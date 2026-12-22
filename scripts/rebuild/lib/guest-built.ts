// The candidate as a guest run installs it. `builtFromTar` takes the signed
// copy that the receipt names (`signed-candidate.ts`): the tar's digest, its
// manifest and the tree's host inputs must match before anything is packed.
//
// The bundle is only read on this Mac: its Info.plist through `plutil`, and each
// file's bytes for the manifest. It is packed once per scratch folder, sent through the SSH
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

/** What a probe record says about the built app it installed. */
export interface BuiltRecord {
	archive_sha256: string;
	bundle_id: string;
	/** `YENCommit` of the bundle's Info.plist. */
	commit: string;
	version: string;
	/** The signed copy's tar and manifest, and the commit its root fetched. */
	candidate: { commit: string; manifest_sha256: string; tar_sha256: string };
}
type Facts = Omit<BuiltRecord, "archive_sha256">;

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

/** What the record names of a bundle, from its Info.plist. */
function appFacts(app: string): Omit<Facts, "candidate"> {
	const plist = join(app, "Contents/Info.plist");
	return {
		bundle_id: plistValue(plist, "CFBundleIdentifier"),
		commit: plistValue(plist, "YENCommit"),
		version: plistValue(plist, "CFBundleShortVersionString"),
	};
}

/**
 * Pack `app` as a gzipped tar without extended attributes, once per
 * `scratch` while the sidecar names the same facts.
 */
function packApp(app: string, base: Facts, scratch: string): BuiltBundle {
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
			...appFacts(app),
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
