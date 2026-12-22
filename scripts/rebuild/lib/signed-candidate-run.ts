// How `09-signed-candidate.ts` runs the release's signing code on a copy of
// the candidate (`_docs/16-rebuild.md` → Candidate root → Signed copy).
//
// Each program runs under `sandbox-exec` with no network, no write outside the
// scratch folder, no execution of a file in it and no tool that asks Apple.
// No file of the bundle is executed and nothing is launched.

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { sandboxProfile } from "./candidate-gates-run";
import { type BundleEntry, bundleManifest } from "./candidate-root-build";
import { mustRun } from "./host";
import {
	type Call,
	codesignWrapper,
	MKTEMP_WRAPPER,
	PROGRAM_END,
	parseCalls,
	SIGNING_CONSTANTS,
	type Signer,
	signingProgram,
} from "./signed-candidate-phase";

/** One `codesign` call signs at most the 60 MB app executable, which takes about a second. */
export const CODESIGN_SECONDS = 60;
/** The whole of one program; the fingerprint scan is the longest part. */
const PROGRAM_SECONDS = 900;

export interface Stage {
	/** The checkout whose signing code runs. */
	root: string;
	/** Holds the app, the temp folder and the call log; the sandbox writes here only. */
	scratch: string;
	/** Holds the `codesign` and `mktemp` wrappers, which the sandbox can execute and not change. */
	tools: string;
	signer: Signer;
}

export interface Ran {
	status: number | null;
	/** The last line of standard output. */
	last: string;
	out: string;
}

const REFUSED_TOOLS = "notarytool|stapler|altool|spctl|syspolicy_check|curl";

/** The gates' sandbox, and no tool or service that asks Apple about a signature. */
export function signingProfile(scratch: string): string {
	return [
		sandboxProfile(scratch, "no-scratch-file"),
		`(deny process-exec (regex #"/(${REFUSED_TOOLS})$"))`,
		// The gates let one file into the user's temp folder; MKTEMP_WRAPPER needs no such rule.
		`(deny file-write* (require-all (subpath "/private/var/folders") (require-not (subpath "${scratch}"))))`,
		'(deny mach-lookup (xpc-service-name "com.apple.security.XPCTimeStampingService"))',
	].join("\n");
}

let toolchain: string | null = null;
function toolchainBin(): string {
	toolchain ??= dirname(mustRun("/usr/bin/xcrun", ["-f", "lipo"]).trim());
	return toolchain;
}

/**
 * Run a command in the signing sandbox. `home` is the real home only for the
 * calls that look up the identity, because the keychain list is found there.
 */
export function inSandbox(
	stage: Pick<Stage, "scratch" | "tools">,
	command: string[],
	home: string = stage.scratch,
): Ran {
	const r = spawnSync(
		"/usr/bin/sandbox-exec",
		["-p", signingProfile(stage.scratch), ...command],
		{
			cwd: stage.scratch,
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
			timeout: PROGRAM_SECONDS * 1000,
			killSignal: "SIGKILL",
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				NODE_ENV: "production",
				HOME: home,
				TMPDIR: join(stage.scratch, "tmp"),
				PATH: `${stage.tools}:${toolchainBin()}:/usr/bin:/bin:/usr/sbin:/sbin`,
				LC_ALL: "en_US.UTF-8",
			},
		},
	);
	return {
		status: r.error ? null : r.status,
		last: (r.stdout ?? "").trimEnd().split("\n").at(-1) ?? "",
		out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
	};
}

// ------------------------------------------------------------ the identity

interface Release {
	identity: string;
	team: string;
}

/** The release's identity and team, from its own file; they stay in memory. */
export function releaseIdentity(root: string): Release {
	const text = readFileSync(join(root, SIGNING_CONSTANTS), "utf8");
	const value = (name: string): string => {
		const found = new RegExp(`^${name}="([^"]+)"$`, "m").exec(text)?.[1];
		if (!found) throw new Error(`${SIGNING_CONSTANTS} names no ${name}`);
		return found;
	};
	return { identity: value("SIGNING_IDENTITY"), team: value("TEAM_ID") };
}

/** `text` without the identity and the team, for a message a person may paste. */
export function withoutIdentity(text: string, release: Release): string {
	return text
		.replaceAll(release.identity, "<identity>")
		.replaceAll(release.team, "<team>")
		.replace(/^(\s*(?:Authority|TeamIdentifier)=).*$/gm, "$1<private>");
}

/** How many certificates of `listing` (`security find-identity`) have the identity's name; one certificate can be listed twice. */
export function certificatesNamed(listing: string, identity: string): number {
	const hashes = [
		...listing.matchAll(/^\s*\d+\) ([0-9A-F]{40}) "([^"]*)"/gm),
	].flatMap(([, hash, name]) => (name === identity ? [hash] : []));
	return new Set(hashes).size;
}

/** The release identity must be visible in the sandbox before anything is unpacked. */
export function requireIdentity(stage: Stage): void {
	const { identity } = releaseIdentity(stage.root);
	const r = inSandbox(
		stage,
		["/usr/bin/security", "find-identity", "-v", "-p", "codesigning"],
		homedir(),
	);
	const found = r.status === 0 ? certificatesNamed(r.out, identity) : 0;
	if (found !== 1)
		throw new Error(
			`${found} valid certificates have the release identity's name; one is needed`,
		);
}

// ----------------------------------------------------------------- the stage

/** Write the wrappers; the second one is for a rehearsal's last checks only. */
export function writeTools(stage: Stage, seconds = CODESIGN_SECONDS): void {
	mkdirSync(join(stage.scratch, "tmp"), { recursive: true });
	const log = join(stage.scratch, "calls.log");
	const put = (dir: string, codesign: string) => {
		mkdirSync(dir, { recursive: true });
		for (const [name, text] of [
			["codesign", codesign],
			["mktemp", MKTEMP_WRAPPER],
		] as const) {
			writeFileSync(join(dir, name), text);
			chmodSync(join(dir, name), 0o755);
		}
	};
	put(stage.tools, codesignWrapper(log, seconds));
	if (stage.signer === "ad-hoc")
		put(
			rehearsalTools(stage),
			codesignWrapper(log, seconds, releaseIdentity(stage.root).team),
		);
}

const rehearsalTools = (stage: Stage): string => `${stage.tools}-rehearsal`;

export interface SandboxFacts {
	network_refused: boolean;
	apple_tools_refused: boolean;
	write_refused: boolean;
}

/** Show that the sandbox refuses a connection that works outside it, a tool that asks Apple, and a write outside the scratch folder. */
export async function probeSandbox(stage: Stage): Promise<SandboxFacts> {
	const server = createServer((socket) => socket.end());
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const address = server.address();
	const port = typeof address === "object" ? address?.port : undefined;
	const outside = `${stage.scratch}-outside`;
	const connect = `exec 3<> /dev/tcp/127.0.0.1/${port}`;
	try {
		if (spawnSync("/bin/bash", ["-c", connect]).status !== 0)
			throw new Error("the probe's connection fails without the sandbox too");
		const tried = (program: string): Ran =>
			inSandbox(stage, ["/bin/bash", "-c", program, "probe", outside]);
		const refused = (r: Ran) =>
			r.status !== 0 && r.out.includes("Operation not permitted");
		return {
			network_refused: refused(tried(connect)),
			apple_tools_refused: refused(tried("/usr/sbin/spctl --status")),
			write_refused: refused(tried('echo x > "$1"')) && !existsSync(outside),
		};
	} finally {
		server.close();
	}
}

// --------------------------------------------------------------- the release

function runPart(
	stage: Stage,
	app: string,
	part: "sign" | "judge",
	tools = stage.tools,
): Ran {
	const program = signingProgram(stage.root, part, stage.signer);
	// Only a signature needs the keychain list.
	const home =
		part === "sign" && stage.signer === "release" ? homedir() : stage.scratch;
	const r = inSandbox(
		{ scratch: stage.scratch, tools },
		["/bin/bash", "-c", program, "signed-copy", stage.root, app],
		home,
	);
	return { ...r, out: withoutIdentity(r.out, releaseIdentity(stage.root)) };
}

const ended = (r: Ran): boolean => r.status === 0 && r.last === PROGRAM_END;

/** Sign the app with the phase's own code, then judge it with the phase's own checks. */
export function signApp(stage: Stage, app: string): Call[] {
	const signed = runPart(stage, app, "sign");
	if (!ended(signed))
		throw new Error(
			`the signing phase stopped (exit ${signed.status ?? "time limit"}):\n${signed.out}`,
		);
	const judged = runPart(stage, app, "judge");
	if (stage.signer === "release") {
		if (!ended(judged))
			throw new Error(`the phase refused the signed copy:\n${judged.out}`);
	} else {
		if (judged.status !== 1 || !judged.out.includes("has ad-hoc signature"))
			throw new Error(
				`the phase did not refuse a copy with no certificate:\n${judged.out}`,
			);
		const rehearsed = runPart(stage, app, "judge", rehearsalTools(stage));
		if (!ended(rehearsed))
			throw new Error(`the phase's last checks stopped:\n${rehearsed.out}`);
	}
	return parseCalls(readFileSync(join(stage.scratch, "calls.log"), "utf8"));
}

/** How many of the items carry a secure timestamp, which only Apple's server gives. */
export function secureTimestamps(app: string, items: string[]): number {
	return items.filter((item) => {
		const r = spawnSync(
			"/usr/bin/codesign",
			["-dvv", item === "" ? app : join(app, item)],
			{ encoding: "utf8", timeout: CODESIGN_SECONDS * 1000 },
		);
		if (r.status !== 0 || !/^Identifier=/m.test(r.stderr))
			throw new Error(`codesign -d ${item}: exit ${r.status}`);
		return /^Timestamp=/m.test(r.stderr);
	}).length;
}

/** `codesign --verify` as the guest runs it. */
export function verifies(app: string): boolean {
	const r = spawnSync(
		"/usr/bin/codesign",
		["--verify", "--deep", "--strict", app],
		{ encoding: "utf8", timeout: CODESIGN_SECONDS * 1000 },
	);
	return r.status === 0;
}

// --------------------------------------------------------------- the archive

const TAR_ENV = {
	COPYFILE_DISABLE: "1",
	NODE_ENV: "production" as const,
	PATH: "/usr/bin:/bin",
};

/** Unpack an archive that holds `YEN.app` alone into a new folder, with its file modes. */
export function unpackApp(tar: string, dir: string): string {
	mkdirSync(dir, { recursive: true });
	if (readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`);
	mustRun("/usr/bin/tar", ["--no-mac-metadata", "-xpf", tar, "-C", dir], {
		env: TAR_ENV,
	});
	if (readdirSync(dir).join() !== "YEN.app")
		throw new Error("the archive holds more than YEN.app");
	return join(dir, "YEN.app");
}

/** Pack as `86-candidate-root.ts --pack` does. */
export function packApp(app: string, tar: string): void {
	mustRun(
		"/usr/bin/tar",
		[
			"--no-mac-metadata",
			"--no-xattrs",
			"-cf",
			tar,
			"-C",
			dirname(app),
			"YEN.app",
		],
		{ env: TAR_ENV },
	);
}

export interface Contents {
	manifest: BundleEntry[];
	manifest_sha256: string;
	/** One digest over the mode of every path. */
	modes_sha256: string;
}

export function contentsOf(app: string): Contents {
	const manifest = bundleManifest(app);
	const modes = ["", ...manifest.map((e) => e.path)].map((p) => [
		p,
		(lstatSync(join(app, p)).mode & 0o7777).toString(8),
	]);
	return {
		manifest,
		manifest_sha256: sha256(canonicalJson(manifest)),
		modes_sha256: sha256(canonicalJson(modes)),
	};
}

const LC_SEGMENT_64 = 0x19;

function maskSlice(buf: Buffer, at: number): void {
	if (buf.readUInt32LE(at) !== 0xfeedfacf)
		throw new Error(`not a 64-bit Mach-O slice at ${at}`);
	const ncmds = buf.readUInt32LE(at + 16);
	let off = at + 32;
	for (let i = 0; i < ncmds; i++) {
		const cmd = buf.readUInt32LE(off);
		const size = buf.readUInt32LE(off + 4);
		const name = buf.subarray(off + 8, off + 24).toString("latin1");
		if (cmd === LC_SEGMENT_64 && name.startsWith("__LINKEDIT\0"))
			buf.fill(0, off + 32, off + 40);
		off += size;
	}
}

/**
 * A copy of a Mach-O file with the vmsize of each slice's __LINKEDIT segment
 * zeroed. A thin 64-bit file has one slice; a universal file lists its slices
 * in a big-endian header.
 */
export function linkeditMasked(data: Buffer): Buffer {
	const buf = Buffer.from(data);
	if (buf.readUInt32BE(0) === 0xcafebabe) {
		const n = buf.readUInt32BE(4);
		for (let i = 0; i < n; i++)
			maskSlice(buf, buf.readUInt32BE(8 + i * 20 + 8));
	} else maskSlice(buf, 0);
	return buf;
}

/**
 * The digest of a Mach-O file with its signature removed and each slice's
 * __LINKEDIT vmsize zeroed, because the removal keeps the size the removed
 * signature needed. Only a scratch copy is changed.
 */
export function unsignedMaskedDigest(full: string, scratch: string): string {
	const dir = mkdtempSync(join(scratch, "mask-"));
	try {
		const copy = join(dir, "file");
		copyFileSync(full, copy);
		const r = spawnSync("codesign", ["--remove-signature", copy], {
			encoding: "utf8",
		});
		if (r.status !== 0)
			throw new Error(`codesign --remove-signature failed: ${r.stderr}`);
		return sha256(linkeditMasked(readFileSync(copy)));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Each Mach-O file's digest without its signature. */
export function unsignedDigests(
	app: string,
	paths: string[],
	scratch: string,
): Record<string, string> {
	return Object.fromEntries(
		paths.map((p) => [p, unsignedMaskedDigest(join(app, p), scratch)]),
	);
}

export interface Verified {
	unpacked: boolean;
	hfs_image: boolean;
	copied_from_image: boolean;
}

/** Whether the mount table names an HFS+ volume at `mount`. */
export const isHfs = (table: string, mount: string): boolean =>
	table.split("\n").some((l) => l.includes(` on ${mount} (hfs,`));

/**
 * Verify the archive's app after unpacking, on an HFS+ image such as a release
 * ships, and after a copy from the image. `unregister` runs while the image is
 * mounted, because LaunchServices drops a record only while its path exists.
 */
export function verifyArchive(
	tar: string,
	work: string,
	want: Contents,
	unregister: () => void,
): Verified {
	const source = join(work, "unpacked");
	const app = unpackApp(tar, source);
	const got = contentsOf(app);
	if (
		got.manifest_sha256 !== want.manifest_sha256 ||
		got.modes_sha256 !== want.modes_sha256
	)
		throw new Error("the archive does not hold the signed bundle");
	const unpacked = verifies(app);
	const image = join(work, "copy.dmg");
	const mount = join(work, "mount");
	mkdirSync(mount);
	mustRun("/usr/bin/hdiutil", [
		...["create", "-quiet", "-fs", "HFS+", "-format", "UDRO"],
		...["-volname", "yen-signed-copy", "-srcfolder", source, image],
	]);
	rmSync(source, { recursive: true });
	mustRun("/usr/bin/hdiutil", [
		...["attach", "-quiet", "-readonly", "-nobrowse", "-noautoopen"],
		...["-mountpoint", mount, image],
	]);
	try {
		if (!isHfs(mustRun("/sbin/mount", []), mount))
			throw new Error("the image is not HFS+");
		const onImage = join(mount, "YEN.app");
		const copy = join(work, "copied/YEN.app");
		const hfs = verifies(onImage);
		mkdirSync(dirname(copy));
		mustRun("/usr/bin/ditto", [onImage, copy]);
		return { unpacked, hfs_image: hfs, copied_from_image: verifies(copy) };
	} finally {
		unregister();
		mustRun("/usr/bin/hdiutil", ["detach", "-quiet", "-force", mount]);
	}
}
