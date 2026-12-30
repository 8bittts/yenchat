#!/usr/bin/env bun
// The pin of the signed libghostty-vt release, which the app and zmx build
// from (`_docs/04-security.md` → Vendor Gate Contracts).
//
//   49-vendor-vt.ts --newest    Prints the newest released version.
//   49-vendor-vt.ts <version>   Verifies that release and pins it.
//   49-vendor-vt.ts --audit     Lists what the pinned release adds since
//                               `additions_since` of the baseline, and fails
//                               unless each addition has a disposition.
//
// The pinned key decides which release is genuine. Nothing here changes the key.

import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "./lib/rebuild-data";
import {
	diffSurface,
	extractConstants,
	extractSurface,
	SOURCES,
	SURFACE_DISPOSITIONS,
	surfaceBump,
	surfacePaths,
} from "./rebuild/lib/host-surface";
import {
	assertCopy,
	headerDigest,
	headerFunctions,
} from "./rebuild/lib/vt-inputs";

const ROOT = join(import.meta.dir, "..");
const PIN = join(ROOT, "yen-vt/vt-inputs.json");
const BASELINE = join(ROOT, "yen-terminal/.vt-baseline");
const RELEASES = "https://release.files.ghostty.org/libghostty-vt";
const CACHE =
	process.env.YEN_VENDOR_CACHE || join(homedir(), ".cache/yen-vendor");
const SUMS = "SHA256SUMS";
const VERSION = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/;
function validateVersion(v: string) {
	if (
		!VERSION.test(v) ||
		!v.split(".").every((x) => Number.isSafeInteger(Number(x)))
	)
		throw new Error(`not a release version: ${v}`);
}

interface Pin {
	version: string;
	publicKey: string;
	source: Record<string, string>;
	signed: Record<string, { sha256: string; signature: string }>;
}

const digest = (path: string) => sha256(readFileSync(path));
const readPin = () => JSON.parse(readFileSync(PIN, "utf8")) as Pin;

/** Negative when `a` is the older version. */
function compareVersions(a: string, b: string): number {
	return a.localeCompare(b, "en", { numeric: true });
}

function releases(): string[] {
	const list = spawnSync(
		"bash",
		[
			"-c",
			'source "$1"; exec git ls-remote --tags "$(upstream_git_url)" "refs/tags/vt-*"',
			"tags",
			join(ROOT, "scripts/lib/upstream.sh"),
		],
		{ encoding: "utf8" },
	);
	if (list.status !== 0)
		throw new Error(`cannot read the release tags: ${list.stderr}`);
	const versions: string[] = [];
	for (const line of list.stdout.trimEnd().split("\n").filter(Boolean)) {
		const tag = /^[0-9a-f]{40}\trefs\/tags\/vt-(\S+)$/.exec(line)?.[1];
		if (!tag) throw new Error(`unknown release tag: ${line}`);
		const name = tag.replace(/\^\{\}$/, "");
		const [version, ...suffix] = name.split("-");
		if (
			!version ||
			!VERSION.test(version) ||
			(suffix.length &&
				!/^(?:rc|alpha|beta|pre|dev|nightly)[.0-9-]*$/.test(suffix.join("-")))
		)
			throw new Error(`unknown release tag: vt-${tag}`);
		validateVersion(version);
		if (name === tag && !suffix.length) versions.push(version);
	}
	return versions;
}

function newest(): string {
	const version = releases().sort(compareVersions).at(-1);
	if (!version) throw new Error("the tag list names no release");
	const pinned = readPin().version;
	if (compareVersions(version, pinned) < 0)
		throw new Error(`release ${version} is older than the pinned ${pinned}`);
	return version;
}

function verifySignature(key: string, file: string, name: string) {
	const args = ["-V", "-q", "-P", key, "-m", file, "-x", `${file}.minisig`];
	const result = spawnSync("minisign", args, { stdio: "ignore" });
	if (result.error)
		throw new Error(`cannot run minisign: ${result.error.message}`);
	if (result.status !== 0)
		throw new Error(`${name} has no valid signature of the pinned key`);
}

/** Downloads these files of a release, and accepts them by its signed list. */
export function signedRelease(
	version: string,
	key: string,
	names: string[],
): string {
	const dir = join(CACHE, `vt-${version}`);
	mkdirSync(dir, { recursive: true });
	for (const name of [SUMS, `${SUMS}.minisig`, ...names]) {
		const path = join(dir, name);
		if (existsSync(path)) continue;
		const part = `${path}.${process.pid}`;
		console.error(`  Downloading ${name}...`);
		const url = `${RELEASES}/${version}/${name}`;
		const args = ["-fsSL", "--proto", "=https", "--retry", "3", "-o", part];
		if (spawnSync("curl", [...args, url], { stdio: "inherit" }).status !== 0)
			throw new Error(`could not download ${url}`);
		renameSync(part, path);
	}
	verifySignature(key, join(dir, SUMS), SUMS);
	const lines = readFileSync(join(dir, SUMS), "utf8").trim().split("\n");
	const listed = new Map<string, string>();
	for (const line of lines) {
		const [, hash, name] = /^([0-9a-f]{64})\s+(\S+)$/.exec(line) ?? [];
		if (!name || !hash || listed.has(name))
			throw new Error(`Invalid or duplicate entry in ${SUMS}`);
		listed.set(name, hash);
	}
	for (const name of names.filter((n) => !n.endsWith(".minisig")))
		if (listed.get(name) !== digest(join(dir, name)))
			throw new Error(
				`${SUMS} lists another digest for ${name}; if ${dir} holds a damaged copy, remove it`,
			);
	return dir;
}

function withScratch<T>(run: (scratch: string) => T): T {
	const scratch = mkdtempSync(join(tmpdir(), "yen-vt-pin-"));
	try {
		return run(scratch);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

function readBaseline(text: string, version: string) {
	function value(name: string) {
		const found = text
			.split("\n")
			.filter((line) => line.startsWith(`${name}=`));
		if (found.length !== 1)
			throw new Error(`Expected one ${name} in VT baseline`);
		return found[0]?.slice(name.length + 1) ?? "";
	}
	const from = value("additions_since");
	const to = value("upstream_version");
	const previous = /^previous_version=/m.test(text)
		? value("previous_version")
		: from;
	for (const v of [from, previous, to]) validateVersion(v);
	if (
		!/^\d{4}-\d\d-\d\d$/.test(value("last_sync")) ||
		compareVersions(from, previous) > 0 ||
		compareVersions(previous, to) > 0
	)
		throw new Error("Invalid VT baseline range or date");
	if (version !== to)
		throw new Error(`${PIN} pins ${version} and ${BASELINE} ${to}`);
	return { from, to, previous };
}

function writePair(
	original: string,
	baseline: string,
	next: string,
	updated: string,
) {
	const stage = mkdtempSync(join(ROOT, ".vt-inputs-"));
	try {
		const backup = join(stage, "prior");
		writeFileSync(join(stage, "pin"), next);
		writeFileSync(join(stage, "baseline"), updated);
		copyFileSync(PIN, backup);
		if (
			!lstatSync(PIN).isFile() ||
			!lstatSync(BASELINE).isFile() ||
			readFileSync(PIN, "utf8") !== original ||
			readFileSync(BASELINE, "utf8") !== baseline
		)
			throw new Error("VT pin or baseline changed during verification");
		renameSync(join(stage, "pin"), PIN);
		try {
			renameSync(join(stage, "baseline"), BASELINE);
		} catch (error) {
			renameSync(backup, PIN);
			throw error;
		}
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

function update(version: string) {
	validateVersion(version);
	const original = readFileSync(PIN, "utf8");
	const { publicKey, version: pinned } = JSON.parse(original) as Pin;
	validateVersion(pinned);
	if (compareVersions(version, pinned) < 0)
		throw new Error(`release ${version} is older than the pinned ${pinned}`);

	const baseline = readFileSync(BASELINE, "utf8");
	const previous = readBaseline(baseline, pinned);
	if (!releases().includes(version))
		throw new Error(`unknown release tag: vt-${version}`);
	const framework = `ghostty-vt-${version}.xcframework.zip`;
	const source = [
		`libghostty-vt-${version}.tar.gz`,
		`libghostty-vt-${version}-deps.tar.gz`,
	];
	const dir = signedRelease(version, publicKey, [
		framework,
		`${framework}.minisig`,
		...source,
	]);
	verifySignature(publicKey, join(dir, framework), framework);
	const text = withScratch((scratch) => {
		execFileSync("/usr/bin/unzip", ["-q", join(dir, framework), "-d", scratch]);
		const mac = join(scratch, "ghostty-vt.xcframework/macos-arm64_x86_64");
		assertCopy(mac);
		const signed = (name: string) => ({
			sha256: digest(join(dir, name)),
			signature: digest(join(dir, `${name}.minisig`)),
		});
		const pin = {
			version,
			publicKey,
			signed: { [SUMS]: signed(SUMS), [framework]: signed(framework) },
			source: Object.fromEntries(
				source.map((name) => [name, digest(join(dir, name))]),
			),
			macos: {
				library: digest(join(mac, "libghostty-vt.a")),
				headers: headerDigest(join(mac, "Headers")),
				functions: headerFunctions(join(mac, "Headers")),
			},
		};
		const next = join(scratch, "pin.json");
		writeFileSync(next, `${JSON.stringify(pin, null, "\t")}\n`);
		// The intake of the zmx build must accept the new pin as well.
		const intake = join(ROOT, "scripts/lib/vt-release.py");
		const args = ["-I", intake, next, dir, join(scratch, "out")];
		if (spawnSync("python3", args, { stdio: "inherit" }).status !== 0)
			throw new Error(`the build refuses the source of ${version}`);
		return readFileSync(next, "utf8");
	});
	if (version === pinned) {
		if (
			JSON.stringify(JSON.parse(text)) !== JSON.stringify(JSON.parse(original))
		)
			throw new Error("Same version differs from the pinned release");
		console.log(`  Verified libghostty-vt ${version}`);
		return;
	}
	const today = execFileSync("date", ["+%Y-%m-%d"], { encoding: "utf8" });
	let updated = baseline
		.replace(/^upstream_version=.*$/m, `upstream_version=${version}`)
		.replace(/^last_sync=.*$/m, `last_sync=${today.trim()}`);
	if (previous.from !== pinned) {
		updated = updated
			.replace(/^previous_version=.*\n/m, "")
			.replace(/^additions_since=.*$/m, `$&\nprevious_version=${pinned}`);
	}
	writePair(original, baseline, text, updated);
	console.log(`  Pinned libghostty-vt ${version} (was ${pinned})`);
}

/** The surface of the application and the library, from the signed source. */
function surfaceOf(version: string, pin: Pin) {
	const top = `libghostty-vt-${version}`;
	const dir = signedRelease(version, pin.publicKey, [`${top}.tar.gz`]);
	if (
		version === pin.version &&
		(digest(join(dir, SUMS)) !== pin.signed[SUMS]?.sha256 ||
			digest(join(dir, `${SUMS}.minisig`)) !== pin.signed[SUMS]?.signature ||
			digest(join(dir, `${top}.tar.gz`)) !== pin.source[`${top}.tar.gz`])
	)
		throw new Error(`${SUMS} of ${version} is not the pinned one`);
	return withScratch((scratch) => {
		execFileSync("tar", ["-xzf", join(dir, `${top}.tar.gz`), "-C", scratch]);
		const root = join(scratch, top);
		const paths = surfacePaths(
			readdirSync(root, { recursive: true, encoding: "utf8" }),
		);
		const files = new Map(
			paths.map((path) => [path, readFileSync(join(root, path), "utf8")]),
		);
		const headers = paths.filter((path) => path.startsWith(SOURCES.vt));
		return [
			...extractSurface(files, true),
			...headers.flatMap((path) =>
				extractConstants(files.get(path) as string, path),
			),
		];
	});
}

function audit(): number {
	const pin = readPin();
	const baseline = readFileSync(BASELINE, "utf8");
	const { from, to, previous } = readBaseline(baseline, pin.version);
	const docs = `libghostty-vt-${to}-docs.zip`;
	console.log(`DOCS|${join(signedRelease(to, pin.publicKey, [docs]), docs)}`);
	const items = surfaceOf(to, pin);
	if (previous !== from) {
		const delta = diffSurface(surfaceOf(previous, pin), items);
		for (const { before, after } of delta.changed)
			console.log(
				`PREVIOUS|CHANGED|${after.kind}|${after.name}|${before.value} -> ${after.value}`,
			);
		for (const old of delta.removed)
			console.log(`PREVIOUS|REMOVED|${old.kind}|${old.name}`);
	}
	return surfaceBump(
		"vt-additions",
		{ label: from, items: surfaceOf(from, pin) },
		{ label: to, items },
		join(ROOT, SURFACE_DISPOSITIONS),
	);
}

function main([mode, ...extra]: string[]): number {
	if (!mode || extra.length > 0)
		throw new Error("usage: 49-vendor-vt.ts <version> | --newest | --audit");
	if (mode !== "--newest" && !Bun.which("minisign"))
		throw new Error("minisign is required to verify a VT release");
	if (mode === "--audit") return audit();
	if (mode === "--newest") console.log(newest());
	else update(mode);
	return 0;
}

if (import.meta.main)
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		console.error(`ERROR: ${(error as Error).message}`);
		process.exitCode = 1;
	}
