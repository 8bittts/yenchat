// Pin the official libghostty-vt distribution (`_docs/16-rebuild.md` →
// Official distribution): download every file of the release
// `rebuild/reference.json` pins into one fresh folder, require the pinned
// minisign key on independent official pages, verify `SHA256SUMS` with
// minisign and each file against it and its own signature, read the source
// and dependency tarballs, the licenses and each XCFramework slice's
// architectures, and compile a probe that requires the header version to
// equal the version the linked library reports. Writes the record and the
// `official-distribution` acceptance rows (OFD).
//
// Usage: bun scripts/rebuild/10-official-artifact.ts --work <empty dir> [--check]
//   The work folder must be empty and outside the repository and the home
//   folder. `--check` compares a fresh run with the committed files.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { OFFLINE_RECORD } from "./27-offline-rebuild";
import {
	parseOutput,
	probeSource,
	runProbe,
	versionDifference,
} from "./32-vt-build-info";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, freshDir, mustRun, REPO_ROOT } from "./lib/host";
import {
	checkEmptyWork,
	KEY_SOURCES,
	OFD_ROWS,
	OFFICIAL_RECORD,
	OWNER_DOC,
	type ReleasePin,
	releasePin,
	requireMinisign,
	verifyRelease,
} from "./lib/official-release";

const TEST_FILE = "tests/203-rebuild-official-artifact.test.ts";

/** Fetch each key source and require the pinned key in it. */
function keySources(work: string, pin: ReleasePin): Row[] {
	return KEY_SOURCES.map((template) => {
		const url = template.replace("{v}", pin.version);
		const dir = freshDir(work, "ofd-key-source");
		const path = join(dir, "page");
		mustRun("curl", ["-fsSL", "--proto", "=https", "-o", path, url]);
		if (!readFileSync(path, "utf8").includes(pin.public_key)) {
			throw new Error(`${url} does not publish the pinned minisign key`);
		}
		return { publishes_key: true, url };
	});
}

/** Download SHA256SUMS, every pinned file and each signature into one fresh folder. */
function fetchRelease(work: string, pin: ReleasePin): string {
	const dir = freshDir(work, "ofd-release");
	const names = ["SHA256SUMS", ...pin.artifacts.map((a) => a.name)];
	for (const name of names.flatMap((n) => [n, `${n}.minisig`])) {
		mustRun("curl", [
			"-fsSL",
			"--proto",
			"=https",
			"-o",
			join(dir, name),
			`${pin.release_dir}${name}`,
		]);
	}
	return dir;
}

interface Library {
	identifier: string;
	binary: string;
	platform: string;
	variant: string | null;
}

/**
 * Compile the build-info probe of `32-vt-build-info.ts` against the macOS
 * slice and fail unless its header version equals the version the linked
 * library reports and the pin.
 */
export function versionProbe(
	xcframework: string,
	libraries: Library[],
	version: string,
	scratch: string,
): Row {
	const mac = libraries.find((l) => l.platform === "macos" && !l.variant);
	if (!mac) throw new Error("XCFramework has no macOS library");
	const output = runProbe(
		freshDir(scratch, "ofd-probe"),
		join(xcframework, mac.identifier, "Headers"),
		join(xcframework, mac.binary),
		probeSource([]),
	);
	const values = parseOutput(output);
	const difference = versionDifference(values);
	if (difference) throw new Error(difference);
	const library = values.ghostty_version?.value as string;
	if (library !== version) {
		throw new Error(
			`the linked library reports ${library}, the pin is ${version}`,
		);
	}
	return {
		arch: mustRun("uname", ["-m"]).trim(),
		header_version: values.HEADER_GHOSTTY_VT_VERSION?.value,
		library_version: library,
		slice: mac.identifier,
	};
}

interface Requirement {
	key: string;
	requirement: string;
	expected: string;
	check: string;
	pending?: string;
	holds?: (record: Row) => boolean;
	evidence: string;
}

type Files = { name: string; role: string; signature: string }[];
type Licenses = { archive: string; path: string; kinds: string[] }[];
type Libraries = { identifier: string; archs: string[]; platform: string }[];

function files(record: Row): Files {
	return record.files as Files;
}

const PLAN_PIN =
	"For the direct build, pin the official release artifact, verify its signed checksum and record its license and architecture.";
const PLAN_SIGN =
	"Verify `SHA256SUMS` with minisign against upstream's published key, then verify each file against `SHA256SUMS`, and fail closed when the signature tool is missing.";
const PLAN_RELEASE =
	"Use the release XCFramework and the release source tarball: never a tip build, and never the archive GitHub generates for a tag.";
const PLAN_DEPS =
	"Pin the dependency tarball as well, so the library rebuilds with no network.";
const PLAN_VERSION =
	"Compare the header version with the version the linked library reports in the build audit, and fail on a difference.";
const PLAN_START =
	"Compare the header version with the version the linked library reports at app start, and fail on a difference.";

export const REQUIREMENTS: Requirement[] = [
	{
		key: "pin.xcframework",
		requirement: PLAN_PIN,
		expected:
			"The XCFramework zip of the pinned version is in the signed SHA256SUMS with the digest rebuild/reference.json pins, and its digest and its own signature verify.",
		check: "automated",
		holds: (r) =>
			files(r).some(
				(f) => f.role === "xcframework" && f.signature === "verified",
			),
		evidence: "files[role=xcframework].signature",
	},
	{
		key: "pin.license",
		requirement: PLAN_PIN,
		expected:
			"Every license file inside the release archives is recorded with its digest and kind; the library's own MIT license is the source tarball's top-level LICENSE, because the XCFramework zip holds none.",
		check: "automated",
		holds: (r) =>
			(r.licenses as Licenses).some(
				(l) =>
					l.path === `libghostty-vt-${r.version}/LICENSE` &&
					l.kinds.includes("MIT"),
			),
		evidence: "licenses",
	},
	{
		key: "pin.architecture",
		requirement: PLAN_PIN,
		expected:
			"Each XCFramework library's architectures, read with lipo, equal the ones its Info.plist declares, and the macOS slice holds arm64.",
		check: "automated",
		holds: (r) =>
			((r.xcframework as Row).libraries as Libraries).some(
				(l) => l.platform === "macos" && l.archs.includes("arm64"),
			),
		evidence: "xcframework.libraries",
	},
	{
		key: "sums.signature",
		requirement: PLAN_SIGN,
		expected:
			"SHA256SUMS has the pinned digest and verifies with minisign against the key that at least two independent official pages publish.",
		check: "automated",
		holds: (r) =>
			(r.sha256sums as Row).signature === "verified" &&
			((r.key as Row).sources as Row[]).length >= 2,
		evidence: "sha256sums, key.sources",
	},
	{
		key: "sums.files",
		requirement: PLAN_SIGN,
		expected:
			"The release folder holds exactly SHA256SUMS, the pinned files and their signatures; each file's digest equals its SHA256SUMS line and its own signature verifies.",
		check: "automated",
		holds: (r) =>
			files(r).length > 0 && files(r).every((f) => f.signature === "verified"),
		evidence: "files",
	},
	{
		key: "sums.tool-missing",
		requirement: PLAN_SIGN,
		expected:
			"Verification stops with `minisign is not installed` before it reads any file when the signature tool cannot run.",
		check: "automated",
		evidence: `${TEST_FILE}: a missing minisign fails`,
	},
	{
		key: "release.source-tarball",
		requirement: PLAN_RELEASE,
		expected:
			"The source tarball unpacks to libghostty-vt-<version>/ and holds LIB_VERSION, which the archive GitHub generates for a tag lacks.",
		check: "automated",
		holds: (r) => (r.source_tarball as Row).lib_version === r.version,
		evidence: "source_tarball",
	},
	{
		key: "release.no-tip",
		requirement: PLAN_RELEASE,
		expected:
			"Every file name, LIB_VERSION, each slice's GHOSTTY_VT_VERSION and the version the linked library reports equal the pinned release version.",
		check: "automated",
		holds: (r) => (r.version_probe as Row).library_version === r.version,
		evidence: "version, version_probe",
	},
	{
		key: "deps.pinned",
		requirement: PLAN_DEPS,
		expected:
			"The signed dependency tarball holds exactly the packages the source tarball's deps/libghostty-vt.txt lists, each under the hash its build.zig.zon pins.",
		check: "automated",
		holds: (r) => ((r.dependency_tarball as Row).packages as Row[]).length > 0,
		evidence: "dependency_tarball",
	},
	{
		key: "deps.offline-rebuild",
		requirement: PLAN_DEPS,
		expected:
			"zig build --system <deps folder> from the two verified tarballs builds the library in a clean root with the network off.",
		check: "automated",
		holds: (r) => {
			const o = r.offline_rebuild as Row | undefined;
			return (
				o?.status === "rebuilt" &&
				o.network_denied === true &&
				o.public_symbols_equal === true &&
				o.headers_equal === true
			);
		},
		evidence: `offline_rebuild (summary of ${OFFLINE_RECORD})`,
	},
	{
		key: "version.build-audit",
		requirement: PLAN_VERSION,
		expected:
			"A probe compiled against the pinned macOS slice prints GHOSTTY_VT_VERSION and ghostty_version(), and the audit fails when they differ.",
		check: "automated",
		holds: (r) =>
			(r.version_probe as Row).header_version ===
			(r.version_probe as Row).library_version,
		evidence: "version_probe",
	},
	{
		key: "version.app-start",
		requirement: PLAN_START,
		expected:
			"The candidate app compares the GHOSTTY_VT_VERSION it compiled against with ghostty_version() at start and stops on a difference; a native test drives the comparison with a differing library version.",
		check: "automated",
		pending:
			"This version ships on the extracted host and does not link the library; the comparison waits with the direct backend.",
		evidence: "",
	},
];

function fixtureText(record: Row): string {
	return `libghostty-vt ${record.version} release files at ${record.release_dir}, pinned in rebuild/reference.json.`;
}

/**
 * The summary of the offline rebuild record (27-offline-rebuild.ts) that the
 * official record carries, with the digest of the record it summarizes. A
 * missing record leaves the summary out, so deps.offline-rebuild fails.
 */
export function offlineSummary(text: string | null): Row | undefined {
	if (text === null) return undefined;
	const o = JSON.parse(text) as Row;
	const denial = o.network_denial as Row;
	const comparison = o.comparison as Row;
	const byArch = (comparison.symbols as Row).by_arch as Record<
		string,
		{ public_equal: boolean }
	>;
	return {
		headers_equal: comparison.headers_equal === true,
		network_denied:
			(denial.curl_inside as Row).exit !== 0 &&
			(denial.zig_fetch_inside as Row).exit !== 0,
		public_symbols_equal: Object.values(byArch).every((a) => a.public_equal),
		record: OFFLINE_RECORD,
		sha256: sha256(text),
		status: o.status,
		version: o.version,
	};
}

/** One acceptance row per requirement; a proof that does not hold in the record fails. */
export function ofdRows(record: Row): Row[] {
	return REQUIREMENTS.map((req) => {
		const pending = req.pending !== undefined;
		if (!pending && req.holds && !req.holds(record)) {
			throw new Error(`OFD-${req.key}: the record does not show it`);
		}
		return {
			candidate_evidence: pending
				? null
				: req.holds
					? `${OFFICIAL_RECORD}: ${req.evidence}`
					: req.evidence,
			check: req.check,
			evidence: pending ? "unverified" : "executed",
			expected: req.expected,
			fixture: fixtureText(record),
			id: `OFD-${req.key}`,
			...(req.pending ? { notes: req.pending } : {}),
			owner: OWNER_DOC,
			reference_evidence: null,
			requirement: req.requirement,
			status: pending ? "pending" : "pass",
		};
	});
}

/** The archives of the release that hold no license file. */
export function archivesWithoutLicense(record: Row): string[] {
	const withLicense = new Set(
		(record.licenses as Licenses).map((l) => l.archive),
	);
	return files(record)
		.map((f) => f.name)
		.filter((n) => /\.(zip|tar\.gz)$/.test(n) && !withLicense.has(n))
		.sort();
}

function main(): void {
	const check = process.argv.includes("--check");
	const pin = releasePin();
	const work = checkEmptyWork(argValue("--work"));
	const tool = "minisign";
	requireMinisign(tool);
	const sources = keySources(work, pin);
	const dir = fetchRelease(work, pin);
	const { facts, xcframework } = verifyRelease(dir, pin, {
		minisign: tool,
		scratch: work,
	});
	const probe = versionProbe(
		xcframework,
		(facts.xcframework as { libraries: Library[] }).libraries,
		pin.version,
		work,
	);
	const record: Row = {
		...facts,
		evidence: "executed",
		key: { public_key: pin.public_key, sources },
		release_dir: pin.release_dir,
		version_probe: probe,
	};
	const offlinePath = join(REPO_ROOT, OFFLINE_RECORD);
	const offline = offlineSummary(
		existsSync(offlinePath) ? readFileSync(offlinePath, "utf8") : null,
	);
	if (offline) record.offline_rebuild = offline;
	record.archives_without_license = archivesWithoutLicense(record);
	const rows = ofdRows(record);
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[OFFICIAL_RECORD, canonicalJson(record)],
			[OFD_ROWS, canonicalJsonl(rows)],
		],
		check,
	);
	const receipt = `files=${files(record).length} signatures=${files(record).length + 1} key_sources=${sources.length} licenses=${(record.licenses as Licenses).length} slices=${((record.xcframework as Row).libraries as Libraries).length} packages=${((record.dependency_tarball as Row).packages as Row[]).length} rows=${rows.length} headers=${probe.header_version} library=${probe.library_version}`;
	if (check && stale > 0) {
		console.error(`FAIL|official-distribution|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|official-distribution|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
