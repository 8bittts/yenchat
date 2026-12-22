// The guest steps and the judge of the reference-test run
// (`_docs/16-rebuild.md` → Reference tests in the guest): 8 reference test
// files of this checkout run under a pushed `bun` in a guest with no
// developer tools, against the product files of the staged signed candidate.
// The tests find the product files by repository path, so the run builds a
// tree whose product paths are copies of the bundle's files (as
// `100-offline-matrix.ts` does on the host), and whose other files are the
// pushed test and support files. The control changes one product file in a
// copy of the bundle, so that two named tests must fail. Nothing here launches
// the app, answers a prompt, or puts a real python3, git or compiler on PATH.

import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { withoutPrivateTokens } from "../17-guest-evaluation";
import { RUN_DIR } from "./guest-run";
import type { EssBy, EssJudge, ScfRow } from "./guest-sessions-ess";

export const GT_RECORDS = "rebuild/guest/tests";
export const GT_DIR = `${RUN_DIR}/gt`;
export const INSTALLER = "Install Command Line Developer Tools";
export const INSTALL_FLAG =
	"/private/tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress";
export const DEVELOPER_PATHS = [
	"/var/db/xcode_select_link",
	"/Library/Developer/CommandLineTools",
	"/Applications/Xcode.app",
];
/** Each test file's limit; the slowest file takes about 60 s on the host. */
export const FILE_LIMIT_SECONDS = 300;

export interface GtPlan {
	control: boolean;
	summary: string;
}

export const GT_RUNS: Record<string, GtPlan> = {
	"gt-candidate": {
		control: false,
		summary: "the staged signed candidate's own product files",
	},
	"gt-control": {
		control: true,
		summary:
			"a copy of the staged candidate with one option removed from the fixed ssh option list",
	},
};

const CLI = "yen-cli";
const NOTICES = "yen-terminal/customizations/notices";
const MARK = "yen-terminal/customizations/icons/YENMenuMark.svg";
const VERSION = "public/stable/version.json";
/** The tree folders that hold product files. */
export const PRODUCT_ROOTS = [CLI, "yen-terminal", "public"];

/** Each eligible test file, in run order, and the product paths it reads. */
export const GT_FILES: Record<string, string[]> = {
	"tests/172-cli-sessions-remote.test.ts": [CLI, NOTICES, MARK],
	"tests/176-cli-sessions-remote-contract.test.ts": [CLI],
	"tests/177-cli-sessions-remote-listing-attach.test.ts": [CLI],
	"tests/180-cli-sessions-subshell-exits.test.ts": [CLI],
	"tests/182-cli-sessions-status-dropping-transport.test.ts": [CLI],
	"tests/183-cli-sessions-reconnect-mark.test.ts": [CLI],
	"tests/184-cli-sessions-tailscale-check.test.ts": [CLI],
	"tests/258-cli-command-contracts.test.ts": [CLI, VERSION],
};

/** The checkout files the tests need beside themselves: the preload, the fixtures, and the two repository files tests read. */
export const GT_SUPPORT = [
	"bunfig.toml",
	"tests/01-preload.ts",
	"tests/fixtures/cli-bundle.ts",
	"tests/fixtures/fake-ssh.sh",
	"tests/fixtures/pid.ts",
	"tests/fixtures/sessions-remote-harness.ts",
	"scripts/lib/bundle-resource-phases/02-cli-resources.sh",
	"scripts/lib/privileged-action-surface-baseline.txt",
];

/** The control's change: this product file loses this line of the fixed ssh options. */
export const CONTROL_FILE = "yen-cli/lib/sessions-remote.sh";
/** The tests the control must fail: each checks every fixed option. */
export const CONTROL_FAILS = [
	"yen sessions --host: every connection's ssh options > attach passes the fixed options with their values and no host key override",
	"yen sessions --host: every connection's ssh options > list passes the fixed options with their values and no host key override",
];

// ------------------------------------------------------------ product files

export interface BundleEntry {
	path: string;
	type: string;
	sha256?: string;
}

/** One product file: its path in the tree, its path in the bundle, and the candidate manifest's digest. */
export interface ProductFile {
	tree: string;
	bundle: string;
	sha256: string;
}

const R = "Contents/Resources/";
const SAFE_PATH = /^[A-Za-z0-9._/-]+$/;

/** The tree path of a bundle file the tests read, or null. */
export function treePathOf(bundle: string): string | null {
	if (!bundle.startsWith(R)) return null;
	const x = bundle.slice(R.length);
	if (/^(commands|lib|fixtures)\//.test(x) || x === "bin/yen")
		return `${CLI}/${x}`;
	const notice = /^Notices\/([^/]+\.txt)$/.exec(x);
	if (notice) return `${NOTICES}/${notice[1]}`;
	if (x === "YENMenuMark.svg") return MARK;
	if (x === "yen/version.json") return VERSION;
	return null;
}

/** The product files, from the candidate manifest (`rebuild/build/candidate/root.json`), sorted by tree path. */
export function productFiles(manifest: BundleEntry[]): ProductFile[] {
	const out: ProductFile[] = [];
	for (const e of manifest) {
		if (e.type !== "file") continue;
		const tree = treePathOf(e.path);
		if (tree === null) continue;
		if (!SAFE_PATH.test(tree) || !SAFE_PATH.test(e.path))
			throw new Error(`unsafe product path ${e.path}`);
		if (!/^[0-9a-f]{64}$/.test(e.sha256 ?? ""))
			throw new Error(`no digest for ${e.path}`);
		out.push({ tree, bundle: e.path, sha256: e.sha256 as string });
	}
	return out.sort((a, b) => (a.tree < b.tree ? -1 : a.tree > b.tree ? 1 : 0));
}

const under = (path: string, roots: string[]) =>
	roots.some((r) => path === r || path.startsWith(`${r}/`));

/** The digest the guest prints for these roots: `shasum -a 256` lines of each file in byte order, digested. */
export function productDigest(
	files: Record<string, string>,
	roots: string[],
): string {
	const lines = Object.keys(files)
		.filter((p) => under(p, roots))
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		.map((p) => `${files[p]}  ${p}\n`)
		.join("");
	return sha256(lines);
}

// ------------------------------------------------------------ guest steps

export interface GtStep {
	name: string;
	script: string;
	/** The harness limit for the step. */
	seconds: number;
	/** What the step usually takes in the guest, for the queue. */
	expected: number;
}

export interface GtPins {
	tools_sha256: string;
	manifest_sha256: string;
	app_sha256: string;
}

/** Where the steps run; a test points them at a scratch folder. */
export interface GtWhere {
	runDir: string;
	dir: string;
	developerPaths: string[];
	limit: number;
	/** The folder name of the bundle in the app archive. */
	app: string;
}

export const GUEST: GtWhere = {
	runDir: RUN_DIR,
	dir: GT_DIR,
	developerPaths: DEVELOPER_PATHS,
	limit: FILE_LIMIT_SECONDS,
	app: "YEN.app",
};

const safe = (s: string) => {
	if (!SAFE_PATH.test(s)) throw new Error(`unsafe shell word ${s}`);
	return s;
};
const q = (s: string) => `'${safe(s)}'`;
const hex = (s: string, what: string) => {
	if (!/^[0-9a-f]{64}$/.test(s)) throw new Error(`bad ${what} digest`);
	return s;
};

/** The start of every step: strict mode, the folder, and the one way to stop. */
function head(w: GtWhere): string {
	return `set -eu
G=${q(w.dir)}
STOPPED=""
stop() { STOPPED=1; echo "stopped=$1"; exit 1; }
trap 'rc=$?; if [ "$rc" -ne 0 ] && [ -z "$STOPPED" ]; then echo "stopped=unexpected-exit-$rc"; fi' EXIT
pd() { find "$@" -type f | LC_ALL=C sort | while read -r p; do shasum -a 256 "$p"; done | shasum -a 256 | cut -d' ' -f1; }
installer_count() { ps -A -o comm= | grep -c '${INSTALLER}' || true; }
`;
}

function toolsScript(w: GtWhere, pins: GtPins): string {
	return `${head(w)}cd ${q(w.runDir)}
[ "$(shasum -a 256 tools.tgz | cut -d' ' -f1)" = "${hex(pins.tools_sha256, "tools")}" ] || stop tools-digest
[ ! -e "$G" ] || stop stale-folder
mkdir -p "$G/tools"
tar -xzf tools.tgz -C "$G/tools" || stop tools-unpack
cd "$G/tools"
[ "$(shasum -a 256 manifest.sha | cut -d' ' -f1)" = "${hex(pins.manifest_sha256, "manifest")}" ] || stop manifest-digest
shasum -a 256 -c -s manifest.sha || stop manifest-check
listed=$(sed 's/^[0-9a-f]*  //' manifest.sha | LC_ALL=C sort)
present=$(find . -type f ! -path ./manifest.sha | sed 's|^\\./||' | LC_ALL=C sort)
[ "$listed" = "$present" ] || stop manifest-files
echo "manifest=verified"
echo "manifest_files=$(wc -l < manifest.sha | tr -d ' ')"
echo "bun_sha256=$(shasum -a 256 bin/bun | cut -d' ' -f1)"
echo "bun_version=$(./bin/bun --version)"
if [ -e /Applications/YEN.app ] || ls "$HOME/Library/Preferences" 2>/dev/null | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi
echo "marker=gt-tools"
`;
}

function devtoolsScript(w: GtWhere): string {
	return `${head(w)}for p in ${w.developerPaths.map(q).join(" ")}; do
  if [ -e "$p" ] || [ -L "$p" ]; then stop developer-path-present; fi
done
[ -z "\${DEVELOPER_DIR:-}" ] || stop developer-dir-set
echo "developer_dir=absent"
[ "$(installer_count)" = 0 ] || stop installer-before
[ ! -e ${q(INSTALL_FLAG)} ] || stop install-in-progress
echo "installer_before=0"
echo "marker=gt-devtools"
`;
}

function stageScript(w: GtWhere, pins: GtPins): string {
	return `${head(w)}cd ${q(w.runDir)}
[ "$(shasum -a 256 app.tgz | cut -d' ' -f1)" = "${hex(pins.app_sha256, "app")}" ] || stop app-digest
echo "archive_sha256=verified"
echo "archive_quarantine=$(xattr app.tgz | grep -c com.apple.quarantine || true)"
mkdir "$G/stage"
tar -xzf app.tgz -C "$G/stage" || stop app-unpack
C="$G/stage/${safe(w.app)}"
[ -d "$C" ] || stop no-app
echo "app_quarantine=$(xattr -r "$C" | grep -c com.apple.quarantine || true)"
echo "codesign=$(codesign --verify --deep --strict "$C" > /dev/null 2>&1 && echo verified || echo failed)"
echo "bundle_id=$(defaults read "$C/Contents/Info.plist" CFBundleIdentifier)"
echo "version=$(defaults read "$C/Contents/Info.plist" CFBundleShortVersionString)"
echo "commit=$(defaults read "$C/Contents/Info.plist" YENCommit)"
echo "executable_sha256=$(shasum -a 256 "$C/Contents/MacOS/yen" | cut -d' ' -f1)"
echo "marker=gt-stage"
`;
}

const CONTROL_BUNDLE_FILE = `${R}lib/sessions-remote.sh`;

function controlScript(w: GtWhere): string {
	const pattern = "-o ForwardX11=no \\\\$";
	return `${head(w)}mkdir "$G/control"
ditto "$G/stage/${safe(w.app)}" "$G/control/${safe(w.app)}" || stop control-copy
F="$G/control/${safe(w.app)}/${CONTROL_BUNDLE_FILE}"
[ "$(grep -c -e '${pattern}' "$F" || true)" = 1 ] || stop control-line-absent
sed -i '' '/${pattern}/d' "$F" || stop control-edit
[ "$(grep -c -e 'ForwardX11' "$F" || true)" = 0 ] || stop control-edit-left
echo "control_file=${CONTROL_BUNDLE_FILE}"
echo "control_sha256=$(shasum -a 256 "$F" | cut -d' ' -f1)"
echo "marker=gt-control-copy"
`;
}

function treeScript(w: GtWhere, control: boolean): string {
	return `${head(w)}A="$G/${control ? "control" : "stage"}/${safe(w.app)}"
T="$G/tree"
mkdir "$T"
cp -Rp "$G/tools/repo/." "$T/" || stop tree-repo
for r in ${PRODUCT_ROOTS.map(q).join(" ")}; do [ ! -e "$T/$r" ] || stop product-root-pushed; done
while read -r tree bundle; do
  [ -f "$A/$bundle" ] && [ ! -L "$A/$bundle" ] || stop product-file-absent
  mkdir -p "$T/$(dirname "$tree")"
  cp -p "$A/$bundle" "$T/$tree" || stop product-copy
done < "$G/tools/product.map"
cd "$T"
echo "product_files=$(find ${PRODUCT_ROOTS.map(q).join(" ")} -type f | wc -l | tr -d ' ')"
find ${PRODUCT_ROOTS.map(q).join(" ")} -type f | LC_ALL=C sort | while read -r p; do echo "product.$p=$(shasum -a 256 "$p" | cut -d' ' -f1)"; done
echo "marker=gt-tree"
`;
}

function testsScript(w: GtWhere, files: string[]): string {
	const list = files.map((f) => {
		const roots = GT_FILES[f];
		if (!roots) throw new Error(`no product roots for ${f}`);
		return `${q(f)}:${roots.join(",")}`;
	});
	for (const l of list)
		if (!/^'[A-Za-z0-9._/-]+':[A-Za-z0-9._/,-]+$/.test(l))
			throw new Error(`unsafe test entry ${l}`);
	return `${head(w)}T="$G/tree"
mkdir "$G/home" "$G/tmp" "$G/junit"
export HOME="$G/home" TMPDIR="$G/tmp/" PATH="$G/tools/bin:/usr/bin:/bin:/usr/sbin:/sbin" BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 NO_COLOR=1
unset DEVELOPER_DIR 2>/dev/null || true
cd "$T"
sample() {
  while [ ! -e "$G/sampler.stop" ]; do
    f=absent; [ ! -e ${q(INSTALL_FLAG)} ] || f=present
    echo "$(installer_count) $f" >> "$G/samples.txt"
    sleep 1
  done
}
sample &
sp=$!
i=0
for entry in ${list.join(" ")}; do
  f="\${entry%%:*}"
  roots=$(printf '%s' "\${entry#*:}" | tr ',' ' ')
  i=$((i + 1))
  s=$(date +%s)
  set +e
  /usr/bin/perl -e 'alarm shift; exec @ARGV' ${w.limit} "$G/tools/bin/bun" test --reporter=junit --reporter-outfile="$G/junit/$i.xml" "./$f" > "$G/junit/$i.log" 2>&1
  rc=$?
  set -e
  echo "file.$i=$f"
  echo "file.$i.exit=$rc"
  echo "file.$i.seconds=$(( $(date +%s) - s ))"
  echo "file.$i.product_sha256=$(pd $roots)"
done
touch "$G/sampler.stop"
wait "$sp" || true
echo "samples=$(wc -l < "$G/samples.txt" | tr -d ' ')"
echo "installer_seen=$(awk '$1 != 0' "$G/samples.txt" | wc -l | tr -d ' ')"
echo "install_flag_seen=$(grep -c present "$G/samples.txt" || true)"
echo "marker=gt-tests"
`;
}

function collectScript(w: GtWhere, files: string[]): string {
	return `${head(w)}i=0
while [ "$i" -lt ${files.length} ]; do
  i=$((i + 1))
  [ -f "$G/junit/$i.log" ] || stop no-test-log
  if [ -s "$G/junit/$i.xml" ]; then echo "junit.$i=$(base64 -i "$G/junit/$i.xml" | tr -d '\\n')"; else echo "junit.$i=none"; fi
  echo "log.$i.bytes=$(wc -c < "$G/junit/$i.log" | tr -d ' ')"
done
echo "marker=gt-collect"
`;
}

function afterScript(w: GtWhere): string {
	return `${head(w)}echo "installer_after=$(installer_count)"
if [ -e ${q(INSTALL_FLAG)} ]; then echo "install_flag_after=present"; else echo "install_flag_after=absent"; fi
d=absent
for p in ${w.developerPaths.map(q).join(" ")}; do if [ -e "$p" ] || [ -L "$p" ]; then d=present; fi; done
echo "developer_dir_after=$d"
if [ -e /Applications/YEN.app ]; then echo "yen_after=present"; else echo "yen_after=absent"; fi
cd "$G/tree"
echo "product_after_sha256=$(pd ${PRODUCT_ROOTS.map(q).join(" ")})"
echo "marker=gt-after"
`;
}

/** The steps of one run, in order. */
export function gtSteps(
	run: string,
	pins: GtPins,
	w: GtWhere = GUEST,
	files: string[] = Object.keys(GT_FILES),
): GtStep[] {
	const plan = GT_RUNS[run];
	if (!plan) throw new Error(`unknown run ${run}`);
	const tests = Math.max(60, files.length * w.limit + 60);
	return [
		{
			name: "gt-tools",
			script: toolsScript(w, pins),
			seconds: 300,
			expected: 20,
		},
		{
			name: "gt-devtools",
			script: devtoolsScript(w),
			seconds: 60,
			expected: 2,
		},
		{
			name: "gt-stage",
			script: stageScript(w, pins),
			seconds: 600,
			expected: 60,
		},
		...(plan.control
			? [
					{
						name: "gt-control-copy",
						script: controlScript(w),
						seconds: 300,
						expected: 30,
					},
				]
			: []),
		{
			name: "gt-tree",
			script: treeScript(w, plan.control),
			seconds: 300,
			expected: 10,
		},
		{
			name: "gt-tests",
			script: testsScript(w, files),
			seconds: tests,
			expected: 300,
		},
		{
			name: "gt-collect",
			script: collectScript(w, files),
			seconds: 120,
			expected: 5,
		},
		{ name: "gt-after", script: afterScript(w), seconds: 60, expected: 5 },
	];
}

// ------------------------------------------------------------ the tools archive

/** The `manifest.sha` text for the tools folder: `shasum -a 256` lines, sorted by path. */
export function manifestText(files: Record<string, string>): string {
	return Object.keys(files)
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		.map((p) => {
			if (!SAFE_PATH.test(p) || p === "manifest.sha")
				throw new Error(`unsafe tools path ${p}`);
			return `${hex(files[p] as string, p)}  ${p}\n`;
		})
		.join("");
}

/** The `product.map` text: one `tree bundle` line per product file. */
export function productMapText(files: ProductFile[]): string {
	return files.map((f) => `${f.tree} ${f.bundle}\n`).join("");
}

// ------------------------------------------------------------ the record

export type TestResult = "passed" | "failed" | "skipped";

export interface GtTest {
	name: string;
	result: TestResult;
}

export interface GtFile {
	file: string;
	exit: number;
	seconds: number;
	/** The digest of the product files this file reads, taken in the tree after it ran. */
	product_sha256: string;
	tests: GtTest[];
}

export interface GtRecord {
	id: string;
	control: boolean;
	candidate: {
		commit: string;
		manifest_sha256: string;
		tar_sha256: string;
		archive_sha256: string;
		executable_sha256: string;
	};
	bun: { sha256: string; version: string };
	/** The pushed tools archive, its manifest, and the digest of the `bun` it holds. */
	tools: {
		sha256: string;
		manifest_sha256: string;
		files: number;
		bun_sha256: string;
	};
	/** Each product file in the tree before the tests, by tree path. */
	product: Record<string, string>;
	product_after_sha256: string;
	files: GtFile[];
	/** The markers of every step, without the product lines and the JUnit reports. */
	steps: Record<string, Record<string, string>>;
}

const decode = (s: string) =>
	s
		.replaceAll("&quot;", '"')
		.replaceAll("&apos;", "'")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");

/** Every test of a JUnit report, by name (`describe > test`), in report order. */
export function junitTests(xml: string): GtTest[] {
	const out: GtTest[] = [];
	for (const m of xml.matchAll(
		/<testcase ([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g,
	)) {
		const attr = (k: string) =>
			decode(new RegExp(`(?:^| )${k}="([^"]*)"`).exec(m[1] ?? "")?.[1] ?? "");
		const body = m[2] ?? "";
		const name = [attr("classname"), attr("name")].filter(Boolean).join(" > ");
		const result: TestResult = /<(?:failure|error)\b/.test(body)
			? "failed"
			: /<skipped\b/.test(body)
				? "skipped"
				: "passed";
		out.push({ name, result });
	}
	return out;
}

export interface GtInputs {
	candidate: GtRecord["candidate"];
	tools: GtRecord["tools"];
}

/** The tree's product files from the tree step's `product.<path>` markers. */
function productOf(tree: Record<string, string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(tree))
		if (k.startsWith("product.")) out[k.slice("product.".length)] = v;
	return out;
}

/**
 * Each test file's exit, time, product digest and tests, from the tests and
 * collect steps. Some test names quote an invented address or account, which
 * no record may hold, so each name is stripped as it is read.
 */
function filesOf(
	tests: Record<string, string>,
	collect: Record<string, string>,
	guestNames: string[],
): GtFile[] {
	const files: GtFile[] = [];
	for (let i = 1; tests[`file.${i}`] !== undefined; i += 1) {
		const xml = collect[`junit.${i}`] ?? "none";
		files.push({
			file: tests[`file.${i}`] as string,
			exit: Number(tests[`file.${i}.exit`]),
			seconds: Number(tests[`file.${i}.seconds`]),
			product_sha256: tests[`file.${i}.product_sha256`] ?? "",
			tests:
				xml === "none"
					? []
					: junitTests(Buffer.from(xml, "base64").toString("utf8")).map(
							(t) => ({
								...t,
								name: withoutPrivateTokens(t.name, guestNames),
							}),
						),
		});
	}
	return files;
}

const BULK = (k: string) =>
	k.startsWith("product.") || k.startsWith("junit.") || /^file\.\d+/.test(k);

/** The record of one run from the markers of its steps; `guestNames` are the user and host names it may not hold. */
export function recordFrom(
	run: string,
	seen: Record<string, Record<string, string>>,
	inputs: GtInputs,
	guestNames: string[],
): GtRecord {
	const plan = GT_RUNS[run];
	if (!plan) throw new Error(`unknown run ${run}`);
	const steps: Record<string, Record<string, string>> = {};
	for (const [name, kv] of Object.entries(seen))
		steps[name] = Object.fromEntries(
			Object.entries(kv).filter(([k]) => !BULK(k)),
		);
	return {
		id: run,
		control: plan.control,
		candidate: inputs.candidate,
		bun: {
			sha256: seen["gt-tools"]?.bun_sha256 ?? "",
			version: seen["gt-tools"]?.bun_version ?? "",
		},
		tools: inputs.tools,
		product: productOf(seen["gt-tree"] ?? {}),
		product_after_sha256: seen["gt-after"]?.product_after_sha256 ?? "",
		files: filesOf(
			seen["gt-tests"] ?? {},
			seen["gt-collect"] ?? {},
			guestNames,
		),
		steps,
	};
}

// ------------------------------------------------------------ the judge

export interface GtExpect {
	/** The product files of the candidate manifest. */
	product: ProductFile[];
	/** The pinned candidate: its commit, manifest and executable. */
	candidate: {
		commit: string;
		manifest_sha256: string;
		executable_sha256: string;
	};
}

/** Each test file's fact: every one of its tests passed, in a file that finished. */
export function gtFacts(
	record: GtRecord,
): { fact: string; holds: boolean; observed: string }[] {
	return Object.keys(GT_FILES).map((file) => {
		const f = record.files.find((x) => x.file === file);
		if (!f) return { fact: file, holds: false, observed: "did not run" };
		const failed = f.tests.filter((t) => t.result === "failed");
		const skipped = f.tests.filter((t) => t.result === "skipped");
		const holds =
			f.exit === 0 &&
			f.tests.length > 0 &&
			failed.length === 0 &&
			skipped.length === 0;
		const observed =
			f.tests.length === 0
				? `exit ${f.exit} with no test`
				: `${f.tests.length - failed.length - skipped.length} of ${f.tests.length} passed, exit ${f.exit}${failed.length > 0 ? `; failed: ${failed.map((t) => t.name).join("; ")}` : ""}${skipped.length > 0 ? `; skipped ${skipped.length}` : ""}`;
		return { fact: file, holds, observed };
	});
}

/** The steps a run must show, in order. */
export function stepNames(run: string): string[] {
	return gtSteps(run, {
		tools_sha256: "0".repeat(64),
		manifest_sha256: "0".repeat(64),
		app_sha256: "0".repeat(64),
	}).map((s) => s.name);
}

function stepFindings(record: GtRecord): string[] {
	const out: string[] = [];
	const names = stepNames(record.id);
	const got = Object.keys(record.steps);
	for (const name of names)
		if (record.steps[name]?.marker !== name)
			out.push(`step ${name} has no marker`);
	for (const name of got)
		if (!names.includes(name) && name !== "identify")
			out.push(`step ${name} is not a step of the run`);
	return out;
}

function guardFindings(record: GtRecord): string[] {
	const s = record.steps;
	const out: string[] = [];
	const want: [string, string, string][] = [
		["gt-tools", "manifest", "verified"],
		["gt-tools", "yen_before", "absent"],
		["gt-devtools", "developer_dir", "absent"],
		["gt-devtools", "installer_before", "0"],
		["gt-stage", "archive_sha256", "verified"],
		["gt-stage", "codesign", "verified"],
		["gt-tests", "installer_seen", "0"],
		["gt-tests", "install_flag_seen", "0"],
		["gt-after", "installer_after", "0"],
		["gt-after", "install_flag_after", "absent"],
		["gt-after", "developer_dir_after", "absent"],
		["gt-after", "yen_after", "absent"],
	];
	for (const [step, key, value] of want)
		if (s[step]?.[key] !== value)
			out.push(
				`${step} ${key} is ${s[step]?.[key] ?? "missing"}, not ${value}`,
			);
	if (!(Number(s["gt-tests"]?.samples) > 0))
		out.push("gt-tests took no process sample");
	return out;
}

function candidateFindings(record: GtRecord, expect: GtExpect): string[] {
	const out: string[] = [];
	const c = record.candidate;
	if (c.commit !== expect.candidate.commit)
		out.push(`names candidate ${c.commit}, not ${expect.candidate.commit}`);
	if (c.manifest_sha256 !== expect.candidate.manifest_sha256)
		out.push("names another candidate manifest");
	if (c.executable_sha256 !== expect.candidate.executable_sha256)
		out.push("the staged executable is not the pinned candidate's");
	if (record.steps["gt-stage"]?.executable_sha256 !== c.executable_sha256)
		out.push("the stage step saw another executable");
	if (
		!/^[0-9a-f]{64}$/.test(record.tools.bun_sha256) ||
		record.bun.sha256 !== record.tools.bun_sha256
	)
		out.push("the guest's bun is not the pushed bun the manifest pins");
	if (!/^\d+\.\d+\.\d+/.test(record.bun.version))
		out.push("the guest's bun printed no version");
	if (record.steps["gt-tools"]?.manifest_files !== String(record.tools.files))
		out.push("the guest checked another number of tools files");
	return out;
}

/** The tree's product paths against the manifest's: none missing, none extra. */
function productSetFindings(
	got: Record<string, string>,
	want: Map<string, string>,
): string[] {
	return [
		...[...want.keys()]
			.filter((p) => got[p] === undefined)
			.map((p) => `product ${p} is absent from the tree`),
		...Object.keys(got)
			.filter((p) => !want.has(p))
			.map((p) => `product ${p} is not a candidate file`),
	];
}

/** The contract sees the manifest's digests; the control differs in its one file, which is the edited copy's. */
function productDigestFindings(
	record: GtRecord,
	want: Map<string, string>,
): string[] {
	const got = record.product;
	const differ = [...want]
		.filter(([p, d]) => got[p] !== undefined && got[p] !== d)
		.map(([p]) => p);
	if (!record.control)
		return differ.map(
			(p) => `product ${p} differs from the candidate manifest`,
		);
	const out: string[] = [];
	if (differ.length !== 1 || differ[0] !== CONTROL_FILE)
		out.push(
			`the control changes ${differ.join(", ") || "nothing"}, not ${CONTROL_FILE} alone`,
		);
	if (record.steps["gt-control-copy"]?.control_sha256 !== got[CONTROL_FILE])
		out.push("the control file in the tree is not the edited copy's");
	return out;
}

/** Each file's product digest, and the after step's, equal the digest of the tree the record names. */
function productStillFindings(record: GtRecord): string[] {
	const got = record.product;
	const out = record.files
		.filter((f) => {
			const roots = GT_FILES[f.file];
			return (
				roots !== undefined && f.product_sha256 !== productDigest(got, roots)
			);
		})
		.map((f) => `${f.file}: the product files changed while it ran`);
	if (record.product_after_sha256 !== productDigest(got, PRODUCT_ROOTS))
		out.push("the product files changed during the run");
	return out;
}

/** The product map the run should have seen: the manifest's, with the control's one file changed. */
function productFindings(record: GtRecord, expect: GtExpect): string[] {
	const want = new Map(expect.product.map((p) => [p.tree, p.sha256]));
	return [
		...productSetFindings(record.product, want),
		...productDigestFindings(record, want),
		...productStillFindings(record),
	];
}

/** The control stands only when each named test failed and some test failed. */
function controlFindings(record: GtRecord): string[] {
	if (!record.control) return [];
	const all = record.files.flatMap((f) => f.tests);
	// Reversed, so that the first test of a name wins.
	const byName = new Map(all.toReversed().map((t) => [t.name, t]));
	const out: string[] = [];
	for (const name of CONTROL_FAILS) {
		const t = byName.get(name);
		if (t?.result !== "failed")
			out.push(
				`the control's test "${name}" ${t ? t.result : "did not run"}, so the control proves nothing`,
			);
	}
	if (all.length > 0 && all.every((t) => t.result === "passed"))
		out.push("every test of the control passed");
	return out;
}

function fileFindings(record: GtRecord): string[] {
	const out: string[] = [];
	const order = record.files.map((f) => f.file);
	if (canonicalJson(order) !== canonicalJson(Object.keys(GT_FILES)))
		out.push(`ran ${order.join(", ") || "no file"}, not the planned files`);
	for (const f of record.files) {
		if (f.tests.length === 0) out.push(`${f.file}: no test reported`);
		if (f.exit !== 0 && f.exit !== 1)
			out.push(`${f.file}: exit ${f.exit}, so it did not finish`);
	}
	return [...out, ...controlFindings(record)];
}

/** Why the record does not stand; empty when it stands. */
export function gtFindings(record: GtRecord, expect: GtExpect): string[] {
	const plan = GT_RUNS[record.id];
	if (!plan) return [`${record.id}: not a planned run`];
	if (plan.control !== record.control)
		return [`${record.id}: control is ${record.control}`];
	return [
		...stepFindings(record),
		...guardFindings(record),
		...candidateFindings(record, expect),
		...productFindings(record, expect),
		...fileFindings(record),
	].map((f) => `${record.id}: ${f}`);
}

// ------------------------------------------------------------ the rows

export const GT_CANDIDATE = "gt-candidate";
export const GT_CONTROL = "gt-control";
export const GT_AWAITS =
	"coded and tested in the desk slice; waits for its first guest run";
export const ESS_FILE = "rebuild/rows/entry-sessions.jsonl";

const F = (n: string) => {
	const file = Object.keys(GT_FILES).find((f) => f.startsWith(`tests/${n}-`));
	if (!file) throw new Error(`no planned test file ${n}`);
	return file;
};
const judge = (...files: string[]): EssJudge => ({
	by: [
		{ run: GT_CANDIDATE, facts: files.map(F) },
		{ run: GT_CONTROL, facts: [] },
	] satisfies EssBy[],
});

/** The rows this run judges, by rows file: each names the test files whose every test must pass. */
export const GT_JUDGES: Record<string, Record<string, EssJudge>> = {
	[ESS_FILE]: {
		"ESS-attach-exit-status": judge("180"),
		"ESS-reconnecting-mark-cli": judge("183"),
		"ESS-remote-attach-failure-under-login": judge("182"),
		"ESS-remote-command-fixed-text": judge("172"),
		"ESS-remote-kill-stays-local": judge("172", "176"),
		"ESS-remote-reconnect-backoff": judge("172", "177"),
		"ESS-remote-signals-clean-up": judge("172", "177"),
		"ESS-remote-status-in-band": judge("182"),
		"ESS-retry-unreachable-flag": judge("172", "177"),
		"ESS-tailscale-check-approval": judge("184"),
	},
};

/** The SCF rows of the records: one fact per test file. */
export function gtScf(records: GtRecord[]): ScfRow[] {
	return records.flatMap((r) =>
		gtFacts(r).map((f) => ({
			run: r.id,
			session: "tests",
			stage: "run",
			fact: f.fact,
			result: f.holds ? "holds" : "fails",
			cause: "none",
			observed: f.observed,
			record: `${GT_RECORDS}/${r.id}.json`,
		})),
	);
}

/** The runs whose record is absent or does not stand, with the reason. */
export function gtNotStanding(
	records: GtRecord[],
	expect: GtExpect,
): Map<string, string> {
	const out = new Map<string, string>();
	const byId = new Map<string, GtRecord>(records.map((r) => [r.id, r]));
	for (const run of Object.keys(GT_RUNS)) {
		const r = byId.get(run);
		if (!r) {
			out.set(run, `awaits its first record: ${GT_AWAITS}`);
			continue;
		}
		const n = gtFindings(r, expect).length;
		if (n > 0) out.set(run, `has ${n} findings in 119-guest-tests.ts --check`);
	}
	return out;
}
