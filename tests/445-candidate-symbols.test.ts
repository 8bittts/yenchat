import {
	afterAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import { packBundle, packRecord } from "../scripts/rebuild/86-candidate-root";
import { bundleManifest } from "../scripts/rebuild/lib/candidate-root-build";
import { appWithSymbols } from "./fixtures/app-with-symbols";

setDefaultTimeout(60_000);

// A signed release is made from the packed candidate, on a Mac that may no
// longer hold the build. The pack therefore carries the dSYMs, its tracked
// record names their archive's digest, and the signing phase signs nothing
// until that archive is there and has the digest.

const repoRoot = join(import.meta.dir, "..");
const PHASE = "scripts/lib/finalize-build-phases/03-sign.sh";
const LIBRARY = "scripts/lib/build-paths.sh";
const RECORD = "rebuild/build/candidate/pack.json";
const APP_TAR = "YEN-candidate.tar";
const SYMBOLS_TAR = "YEN-candidate-dSYMs.tar";
const COMMIT = "c".repeat(40);

const mac = describe.skipIf(process.platform !== "darwin");
const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "yen-candidate-symbols-"));
	temps.push(dir);
	return dir;
};
const digest = (path: string) => sha256(readFileSync(path));

const receiptOf = (app: string) => ({
	commit: COMMIT,
	host_inputs: { sha256: "sha256:h" },
	bundle: { manifest_sha256: sha256(canonicalJson(bundleManifest(app))) },
});

mac("the candidate pack", () => {
	test("holds the dSYMs in their own archive, named by digest in both records", () => {
		const dir = temp();
		const app = appWithSymbols(join(dir, "products"));
		const keep = join(dir, "keep");
		const receipt = receiptOf(app);
		const lines = packBundle(app, keep, receipt);
		const symbols = digest(join(keep, SYMBOLS_TAR));
		expect(lines).toContain(
			`RAN|candidate-root|packed symbols sha256=${symbols}`,
		);
		expect(readFileSync(join(keep, "YEN-candidate.txt"), "utf8")).toContain(
			`\nsymbols_sha256=${symbols}\n`,
		);
		expect(
			packRecord(receipt, digest(join(keep, APP_TAR)), symbols),
		).toMatchObject({ symbols_sha256: symbols });
		const list = (tar: string) =>
			spawnSync("/usr/bin/tar", ["-tf", join(keep, tar)], { encoding: "utf8" })
				.stdout.split("\n")
				.filter(Boolean)
				.map((l) => l.split("/")[0]);
		expect([...new Set(list(SYMBOLS_TAR))]).toEqual(["YEN.app.dSYM"]);
		expect([...new Set(list(APP_TAR))]).toEqual(["YEN.app"]);
	});

	test("is not written without the dSYM, or with the dSYM of another build", () => {
		const dir = temp();
		const products = join(dir, "products");
		const app = appWithSymbols(products);
		rmSync(join(products, "YEN.app.dSYM"), { recursive: true });
		const keep = join(dir, "keep");
		const pack = () => packBundle(app, keep, receiptOf(app));
		expect(pack).toThrow("no dSYM for Contents/MacOS/yen: YEN.app.dSYM");
		appWithSymbols(join(dir, "other"), "another build");
		spawnSync("/bin/cp", ["-R", join(dir, "other/YEN.app.dSYM"), products]);
		expect(pack).toThrow("is of another build than Contents/MacOS/yen");
		expect(existsSync(keep)).toBe(false);
	});
});

mac("the signing phase on an app given with --app", () => {
	let root = "";
	let folder = "";
	const at = (path: string) => join(root, path);
	const put = (path: string, text: string) => {
		mkdirSync(dirname(at(path)), { recursive: true });
		writeFileSync(at(path), text);
	};

	beforeEach(() => {
		root = temp();
		folder = at("unpacked");
		const app = appWithSymbols(at("products"));
		writeFileSync(
			join(app, "Contents/Info.plist"),
			'<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>9.001</string><key>CFBundleVersion</key><string>9001</string></dict></plist>',
		);
		const receipt = receiptOf(app);
		packBundle(app, folder, receipt);
		put(
			RECORD,
			canonicalJson(
				packRecord(
					receipt,
					digest(join(folder, APP_TAR)),
					digest(join(folder, SYMBOLS_TAR)),
				),
			),
		);
		spawnSync("/usr/bin/tar", ["-xpf", join(folder, APP_TAR), "-C", folder]);
		mkdirSync(at("scripts/lib"), { recursive: true });
		mkdirSync(at("tmp"));
		copyFileSync(join(repoRoot, LIBRARY), at(LIBRARY));
		// The test's archive lies in temporary storage, and its app holds only the
		// main executable; the library refuses an empty list of helpers.
		appendFileSync(
			at(LIBRARY),
			'\ncheck_archive_location() { :; }\nHELPER_EXECUTABLES=("Contents/MacOS/yen")\n',
		);
	}, 60_000);

	/** The phase up to its path-name check, as finalize-build.sh sources it. */
	const sign = () => {
		const text = readFileSync(join(repoRoot, PHASE), "utf8");
		const end = text.indexOf("# A signature seals the bytes of each path name");
		expect(end).toBeGreaterThan(0);
		const program = [
			"set -eo pipefail",
			`REPO_ROOT="${root}"; FINALIZE_APP="${folder}/YEN.app"; EXPECTED_COMMIT=${COMMIT}`,
			`BUILD_PATH="$FINALIZE_APP"; SYMBOLS_PATH="${folder}"`,
			'require_finalize_source() { [ -f "$1" ] || exit 1; }',
			text.slice(0, end),
			"echo READY-TO-SIGN",
		].join("\n");
		const r = spawnSync("/bin/bash", ["-c", program], {
			encoding: "utf8",
			env: {
				...process.env,
				TMPDIR: at("tmp"),
				YEN_SYMBOL_ARCHIVE_DIR: at("archive"),
			},
		});
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	};
	const refused = (message: string) => {
		const r = sign();
		expect(r.out).toContain(message);
		expect(r.out).not.toContain("READY-TO-SIGN");
		expect(r.status).toBe(1);
		expect(existsSync(at("archive"))).toBe(false);
		expect(readdirSync(at("tmp"))).toEqual([]);
	};
	const record = (change: Record<string, unknown>) =>
		put(
			RECORD,
			JSON.stringify({
				...JSON.parse(readFileSync(at(RECORD), "utf8")),
				...change,
			}),
		);

	test("archives the pack's dSYMs and leaves no copy behind", () => {
		const r = sign();
		expect(r.out).toContain("READY-TO-SIGN");
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`RAN|candidate-symbols|sha256=${digest(join(folder, SYMBOLS_TAR))}`,
		);
		expect(r.out).toContain("RAN|archive-symbols|release=9.001-9001 uuid=");
		expect(readdirSync(at("tmp"))).toEqual([]);
	});

	test("signs nothing without the archive, even with a loose dSYM beside the app", () => {
		rmSync(join(folder, SYMBOLS_TAR));
		spawnSync("/bin/cp", ["-R", at("products/YEN.app.dSYM"), folder]);
		refused(`no ${SYMBOLS_TAR} beside the app`);
	});

	test("signs nothing when the archive has another digest", () => {
		appendFileSync(join(folder, SYMBOLS_TAR), "x");
		refused("the archive of the dSYMs is not the one the pack record names");
	});

	test("signs nothing when the record is missing or names no symbols", () => {
		record({ symbols_sha256: undefined });
		refused("the pack record names no symbols_sha256");
		rmSync(at(RECORD));
		refused("the pack record names no symbols_sha256");
	});

	test("signs nothing when the record is of another commit", () => {
		record({ commit: "d".repeat(40) });
		refused("the pack record is of another commit than the app");
	});
});
