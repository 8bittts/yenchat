import { afterEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

declare const Bun: { TOML: { parse: (source: string) => unknown } };

// YEN 2.000 no longer bundles yazi's `ya` client. Yazi runs an opener only as
// a shell command (`sh -c`, yazi v26.9.1 yazi-actor/src/mgr/open_do.rs and
// yazi-scheduler/src/process/shell.rs), so "Extract here" runs a bundled
// helper instead of publishing an `extract-native` message through `ya`.
// The helper keeps the extract rules the old plugin had: extract beside the
// archive with macOS bsdtar, drop __MACOSX, place one top-level entry as
// itself, wrap several in a folder named after the archive, and give a taken
// name a _N suffix the way yazi names copies.

const repoRoot = process.cwd();
const configDir = join(repoRoot, "yen-terminal/customizations/yazi-config");
const binDir = join(repoRoot, "yen-terminal/customizations/bin");
const helper = join(binDir, "yen-yazi-extract");
const read = (path: string) => readFileSync(path, "utf8");

function filesUnder(dir: string, suffix: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...filesUnder(path, suffix));
		else if (name.endsWith(suffix)) out.push(path);
	}
	return out;
}

function runCommands(): string[] {
	const runs: string[] = [];
	for (const file of ["yazi.toml", "keymap.toml"]) {
		const text = read(join(configDir, file));
		for (const m of text.matchAll(/\brun\s*=\s*("([^"]*)"|'([^']*)')/g)) {
			runs.push(m[2] ?? m[3] ?? "");
		}
		for (const m of text.matchAll(/\brun\s*=\s*\[([^\]]*)\]/g)) {
			for (const item of (m[1] ?? "").matchAll(/"([^"]*)"/g)) {
				runs.push(item[1] ?? "");
			}
		}
	}
	return runs;
}

describe("the file browser config calls no ya", () => {
	test("no opener or key runs ya", () => {
		const runs = runCommands();
		expect(runs.length).toBeGreaterThan(5);
		const callsYa = runs.filter((run) =>
			run
				.replace(/^shell\s+(--\S+\s+)*(--\s+)?/, "")
				.split(/;|&&|\|\||\|/)
				.some((part) => /^\s*ya(\s|$)/.test(part)),
		);
		expect(callsYa).toEqual([]);
	});

	test("no plugin, init script or helper starts ya or waits for a ya message", () => {
		const sources = [
			...filesUnder(configDir, ".lua"),
			...readdirSync(binDir).map((name) => join(binDir, name)),
		];
		const hits = sources.filter((path) => {
			const text = read(path);
			return (
				/Command\(\s*["']ya["']\s*\)/.test(text) ||
				/ps\.sub_remote\(/.test(text) ||
				/^\s*(exec\s+)?ya\s/m.test(text)
			);
		});
		expect(hits.map((path) => path.slice(repoRoot.length + 1))).toEqual([]);
		expect(existsSync(join(configDir, "plugins/extract-native.yazi"))).toBe(
			false,
		);
		expect(read(join(configDir, "init.lua"))).not.toContain("extract-native");
	});

	test("Extract here runs the bundled helper as a background task", () => {
		const config = Bun.TOML.parse(read(join(configDir, "yazi.toml"))) as {
			opener: Record<string, Array<Record<string, unknown>>>;
		};
		expect(config.opener.extract).toEqual([
			{ run: "yen-yazi-extract %s", desc: "Extract here (native)" },
		]);
	});

	test("every preset opener that calls ya is replaced, so none is offered", () => {
		// Yazi v26.9.1's preset yazi-default.toml calls ya in three openers:
		// extract, download (ya emit download) and trash (ya pub trash-restore,
		// ya pub trash-empty). A user [opener] key replaces the preset rules of
		// the same name whole (yazi-shim/src/toml/traits.rs, HashMap
		// deserialize_over_with), so an empty list offers nothing.
		const config = Bun.TOML.parse(read(join(configDir, "yazi.toml"))) as {
			opener: Record<string, Array<Record<string, unknown>>>;
		};
		for (const name of ["extract", "download", "trash"]) {
			expect(Object.hasOwn(config.opener, name), name).toBe(true);
		}
		expect(config.opener.download).toEqual([]);
		expect(config.opener.trash).toEqual([]);
	});

	test("the bundle ships the helper and the release check requires it", () => {
		const phase = read(
			join(repoRoot, "scripts/lib/bundle-resource-phases/04-yazi.sh"),
		);
		expect(phase).toContain('"$CUSTOMIZATIONS_DIR/bin/yen-yazi-extract"');
		expect(phase).toContain(
			'chmod 755 "$APP_PATH/Contents/Resources/bin/yen-yazi-extract"',
		);
		const detect = read(join(repoRoot, "scripts/05-detect-failures.sh"));
		expect(detect).toContain(
			'[ ! -f "$RESOURCES/bin/yen-yazi-extract" ] || [ ! -x "$RESOURCES/bin/yen-yazi-extract" ] && fail "Archive extract helper not bundled"',
		);
		expect(statSync(helper).mode & 0o111).not.toBe(0);
	});
});

const scratch: string[] = [];
afterEach(() => {
	for (const dir of scratch.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function workspace(): { dir: string; src: string } {
	const root = mkdtempSync(join(tmpdir(), "yen-extract-test-"));
	scratch.push(root);
	const dir = join(root, "folder with space");
	const src = join(root, "src");
	mkdirSync(dir);
	mkdirSync(src);
	return { dir, src };
}

function put(path: string, text: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

function archive(
	out: string,
	src: string,
	entries: string[],
	format = "",
): void {
	const args = [
		...(format ? ["--format", format] : []),
		"-cf",
		out,
		"-C",
		src,
		...entries,
	];
	if (out.endsWith(".gz")) args.unshift("-z");
	const made = spawnSync("bsdtar", args, { encoding: "utf8" });
	if (made.status !== 0) throw new Error(made.stderr);
}

function extract(...archives: string[]) {
	const run = spawnSync(helper, archives, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
	return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

const listing = (dir: string) => readdirSync(dir).sort();

describe("yen-yazi-extract", () => {
	test("one top-level file lands beside the archive, then as stem_1.ext", () => {
		const { dir, src } = workspace();
		put(join(src, "notes.txt"), "one\n");
		archive(join(dir, "notes.zip"), src, ["notes.txt"], "zip");

		expect(extract(join(dir, "notes.zip")).status).toBe(0);
		expect(extract(join(dir, "notes.zip")).status).toBe(0);
		expect(listing(dir)).toEqual(["notes.txt", "notes.zip", "notes_1.txt"]);
		expect(read(join(dir, "notes_1.txt"))).toBe("one\n");
	});

	test("one top-level folder lands as itself, then as name_1", () => {
		const { dir, src } = workspace();
		put(join(src, "pack/inner/a.txt"), "a\n");
		put(join(src, "pack/.hidden"), "h\n");
		archive(join(dir, "pack.tar"), src, ["pack"]);

		expect(extract(join(dir, "pack.tar")).status).toBe(0);
		expect(extract(join(dir, "pack.tar")).status).toBe(0);
		expect(listing(dir)).toEqual(["pack", "pack.tar", "pack_1"]);
		expect(listing(join(dir, "pack_1"))).toEqual([".hidden", "inner"]);
		expect(read(join(dir, "pack/inner/a.txt"))).toBe("a\n");
	});

	test("several entries land in a folder named after the archive", () => {
		const { dir, src } = workspace();
		put(join(src, "a.txt"), "a\n");
		put(join(src, "b.txt"), "b\n");
		put(join(src, ".env.example"), "e\n");
		archive(join(dir, "bundle.tar.gz"), src, [
			"a.txt",
			"b.txt",
			".env.example",
		]);

		expect(extract(join(dir, "bundle.tar.gz")).status).toBe(0);
		expect(extract(join(dir, "bundle.tar.gz")).status).toBe(0);
		expect(listing(dir)).toEqual(["bundle", "bundle.tar.gz", "bundle_1"]);
		expect(listing(join(dir, "bundle"))).toEqual([
			".env.example",
			"a.txt",
			"b.txt",
		]);
	});

	test("macOS metadata is dropped before the entries are counted", () => {
		const { dir, src } = workspace();
		put(join(src, "photo.txt"), "p\n");
		put(join(src, "__MACOSX/._photo.txt"), "meta\n");
		archive(join(dir, "photo.zip"), src, ["photo.txt", "__MACOSX"], "zip");

		expect(extract(join(dir, "photo.zip")).status).toBe(0);
		expect(listing(dir)).toEqual(["photo.txt", "photo.zip"]);
	});

	test("an encrypted archive fails without a prompt and leaves nothing behind", () => {
		const { dir, src } = workspace();
		put(join(src, "secret.txt"), "s\n");
		const made = spawnSync(
			"bsdtar",
			[
				"--format",
				"zip",
				"--options",
				"zip:encryption=zipcrypt",
				"--passphrase",
				"pw",
				"-cf",
				join(dir, "secret.zip"),
				"-C",
				src,
				"secret.txt",
			],
			{ encoding: "utf8" },
		);
		expect(made.status).toBe(0);

		const run = extract(join(dir, "secret.zip"));
		expect(run.status).toBe(1);
		expect(run.stderr).toContain(
			"secret.zip: encrypted archives are not supported",
		);
		expect(run.stderr.length).toBeLessThan(400);
		expect(listing(dir)).toEqual(["secret.zip"]);
	});

	test("a damaged archive fails and leaves nothing behind, and the next archive still extracts", () => {
		const { dir, src } = workspace();
		put(join(dir, "broken.zip"), "not an archive\n");
		put(join(src, "ok.txt"), "ok\n");
		archive(join(dir, "ok.tar"), src, ["ok.txt"]);

		const run = extract(join(dir, "broken.zip"), join(dir, "ok.tar"));
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("broken.zip");
		expect(listing(dir)).toEqual(["broken.zip", "ok.tar", "ok.txt"]);
	});

	test("an empty archive fails and leaves nothing behind", () => {
		const { dir, src } = workspace();
		archive(join(dir, "empty.tar"), src, ["."]);
		const run = extract(join(dir, "empty.tar"));
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("empty.tar: no files extracted");
		expect(listing(dir)).toEqual(["empty.tar"]);
	});

	test("a name that starts with a dash is a file, not an option", () => {
		const { dir, src } = workspace();
		put(join(src, "-x.txt"), "x\n");
		archive(join(dir, "-x.tar"), src, ["./-x.txt"]);
		const run = spawnSync(helper, ["-x.tar"], { cwd: dir, encoding: "utf8" });
		expect(run.status).toBe(0);
		expect(listing(dir)).toEqual(["-x.tar", "-x.txt"]);
	});

	test("finishes while the caller keeps standard input open, as yazi does", async () => {
		const { dir, src } = workspace();
		put(join(src, "secret.txt"), "s\n");
		spawnSync("bsdtar", [
			"--format",
			"zip",
			"--options",
			"zip:encryption=zipcrypt",
			"--passphrase",
			"pw",
			"-cf",
			join(dir, "secret.zip"),
			"-C",
			src,
			"secret.txt",
		]);
		const child = spawn(helper, [join(dir, "secret.zip")], {
			stdio: ["pipe", "ignore", "ignore"],
		});
		const code = await new Promise<number | null>((resolve) => {
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				resolve(null);
			}, 10_000);
			child.on("exit", (exitCode) => {
				clearTimeout(timer);
				resolve(exitCode);
			});
		});
		expect(code).toBe(1);
	}, 15_000);
});
