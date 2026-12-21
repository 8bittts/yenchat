// `53-tracked-host.ts --write` writes each derivation from the tracked copy
// and the upstream blob at the engine pin, with no generated tree
// (`_docs/16-rebuild.md` → Tracked host). The upstream bytes come from the
// committed copy and derivation, verified by the blob id the row pins, so an
// unchanged copy gives a byte-identical derivation and an edited copy needs
// only the edit and `--write`.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import {
	derivationTexts,
	loadPlan,
	upstreamBytes,
	writeHost,
} from "../scripts/rebuild/53-tracked-host";
import {
	applyDiff,
	gitBlobId,
	makeDiff,
} from "../scripts/rebuild/lib/tracked-diff";
import {
	DERIVATIONS_DIR,
	derivationPath,
	type HostFile,
	INHERITED_DIR,
} from "../scripts/rebuild/lib/tracked-host";

const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "yen-403-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function files(dir: string): string[] {
	const out: string[] = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) out.push(...files(p));
		else out.push(p);
	}
	return out.sort();
}

function put(dir: string, path: string, data: string): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), data);
}

function sh(dir: string, args: string[]): void {
	const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const UPSTREAM = "import GhosttyKit\nlet a = 1\n";
const BRANDED = "import YENKit\nlet a = 1\n";
const PATH = "macos/Sources/A.swift";
const HOST = `${INHERITED_DIR}/${PATH}`;

function patchedFile(): HostFile {
	return {
		path: PATH,
		cls: "inherited-patched",
		host: HOST,
		targets: ["YEN"],
		order: 1,
		step: "ADM-1",
		upstreamBlob: gitBlobId(Buffer.from(UPSTREAM)),
		upstreamPath: PATH,
		via: [],
		link: null,
		regular: false,
	};
}

/** A git repository holding one patched copy and its derivation, committed. */
function committedRepo(name: string, copy: string, withDiff: boolean): string {
	const dir = join(scratch, name);
	mkdirSync(dir, { recursive: true });
	sh(dir, ["init", "-q"]);
	put(dir, HOST, copy);
	if (withDiff)
		put(
			dir,
			derivationPath(PATH),
			makeDiff(Buffer.from(UPSTREAM), Buffer.from(copy), PATH, PATH) as string,
		);
	sh(dir, ["add", "-A"]);
	sh(dir, [
		"-c",
		"user.name=fixture",
		"-c",
		"user.email=fixture@localhost",
		"commit",
		"-q",
		"-m",
		"fixture",
	]);
	return dir;
}

describe("derivations come from the copy and the pinned blob", () => {
	test("every committed derivation is what its copy and blob give, with no generated tree", () => {
		const texts = derivationTexts(root, null);
		const onDisk = files(join(root, DERIVATIONS_DIR)).map((p) =>
			relative(root, p),
		);
		expect(texts.length).toBeGreaterThan(100);
		expect(texts.map(([p]) => p).sort()).toEqual(onDisk);
		for (const [path, text] of texts)
			expect(`${path}\n${text}`).toBe(
				`${path}\n${readFileSync(join(root, path), "utf8")}`,
			);
	}, 60_000);

	test("an edited copy takes its upstream bytes from the committed copy and derivation", () => {
		const dir = committedRepo("edited", BRANDED, true);
		writeFileSync(join(dir, HOST), `${BRANDED}let b = 2\n`);
		const f = patchedFile();
		expect(upstreamBytes(dir, f, null).toString("utf8")).toBe(UPSTREAM);
		const diff = makeDiff(
			upstreamBytes(dir, f, null),
			readFileSync(join(dir, HOST)),
			PATH,
			PATH,
		) as string;
		expect(
			gitBlobId(
				Buffer.from(
					applyDiff(readFileSync(join(dir, HOST), "utf8"), diff, true),
				),
			),
		).toBe(f.upstreamBlob as string);
	});

	test("a copy edited for the first time takes its upstream bytes from its committed self", () => {
		const dir = committedRepo("first-edit", UPSTREAM, false);
		writeFileSync(join(dir, HOST), BRANDED);
		expect(upstreamBytes(dir, patchedFile(), null).toString("utf8")).toBe(
			UPSTREAM,
		);
	});

	test("an upstream blob no source holds fails closed and names the clone flag", () => {
		const dir = join(scratch, "no-source");
		put(dir, HOST, "let unrelated = 3\n");
		expect(() => upstreamBytes(dir, patchedFile(), null)).toThrow(
			/--ghostty-repo/,
		);
	});
});

describe("--write needs no generated tree", () => {
	const copy = join(scratch, "repo");
	for (const top of [
		"rebuild",
		"yen-app",
		"yen-terminal/overlays",
		"yen-terminal/customizations",
	])
		cpSync(join(root, top), join(copy, top), {
			recursive: true,
			verbatimSymlinks: true,
		});
	// The copy is a repository with the committed host, as a checkout is.
	sh(copy, ["init", "-q"]);
	sh(copy, ["add", "-A"]);
	sh(copy, [
		"-c",
		"user.name=fixture",
		"-c",
		"user.email=fixture@localhost",
		"commit",
		"-q",
		"-m",
		"fixture",
	]);

	test("a write over the committed host changes no byte", () => {
		expect(existsSync(join(copy, "yen-terminal/ghostty"))).toBe(false);
		writeHost(copy, null);
		for (const p of files(join(root, "yen-app")))
			expect(`${relative(root, p)} same`).toBe(
				`${relative(root, p)} ${readFileSync(p).equals(readFileSync(join(copy, relative(root, p)))) ? "same" : "differs"}`,
			);
		expect(files(join(copy, "yen-app")).length).toBe(
			files(join(root, "yen-app")).length,
		);
	}, 60_000);

	test("an edit of a patched copy needs only --write, and its derivation reverses to the pin", () => {
		const f = loadPlan(copy).plan.find(
			(x) => x.cls === "inherited-patched" && x.path.endsWith(".swift"),
		) as HostFile;
		const host = join(copy, f.host as string);
		writeFileSync(host, `${readFileSync(host, "utf8")}// one native edit\n`);
		writeHost(copy, null);
		const diff = readFileSync(join(copy, derivationPath(f.path)), "utf8");
		expect(diff).toContain("+// one native edit");
		expect(
			gitBlobId(Buffer.from(applyDiff(readFileSync(host, "utf8"), diff, true))),
		).toBe(f.upstreamBlob as string);
	}, 60_000);
});
