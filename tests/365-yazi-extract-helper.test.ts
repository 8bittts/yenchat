import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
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

// "Extract here" in the file browser runs this helper as a background task. It
// extracts beside the archive with macOS bsdtar, drops __MACOSX, places one
// top-level entry as itself, wraps several in a folder named after the archive,
// and gives a taken name a _N suffix the way yazi names copies. Each folder
// keeps its extracted mode after the move, and no hidden work folder remains,
// whether the extraction worked or not.

setDefaultTimeout(90_000);

const helper = join(
	import.meta.dir,
	"../yen-terminal/customizations/bin/yen-yazi-extract",
);
const read = (path: string) => readFileSync(path, "utf8");

const scratch: string[] = [];
afterEach(() => {
	for (const dir of scratch.splice(0)) {
		spawnSync("chmod", ["-R", "u+rwx", dir]);
		rmSync(dir, { recursive: true, force: true });
	}
}, 30_000);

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

	// Yazi keeps the task's standard input open, so a prompt would wait there.
	test("an encrypted archive fails without a prompt and leaves nothing behind", async () => {
		const { dir, src } = workspace();
		put(join(src, "secret.txt"), "s\n");
		const made = spawnSync("bsdtar", [
			...["--format", "zip", "--options", "zip:encryption=zipcrypt"],
			...["--passphrase", "pw", "-cf", join(dir, "secret.zip")],
			...["-C", src, "secret.txt"],
		]);
		expect([made.status, String(made.stderr)]).toEqual([0, ""]);

		const child = spawn(helper, [join(dir, "secret.zip")], {
			stdio: ["pipe", "ignore", "pipe"],
			timeout: 60_000,
			killSignal: "SIGKILL",
		});
		let stderr = "";
		child.stderr?.on("data", (text) => {
			stderr += text;
		});
		const status = await new Promise((done) => child.on("close", done));
		expect(stderr).toContain(
			"secret.zip: encrypted archives are not supported",
		);
		expect(stderr.length).toBeLessThan(400);
		expect(status).toBe(1);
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
});

/** Packs `entries` of `src` after `modes` is set on them, and extracts beside the archive. */
function roundTrip(
	name: string,
	entries: string[],
	modes: Record<string, number>,
	spoil?: (archive: string) => void,
	mask: "022" | "077" = "022",
) {
	const { dir, src } = workspace();
	for (const file of ["pack/inner/a.txt", "other/b.txt"])
		put(join(src, file), `${file}\n`);
	for (const [path, mode] of Object.entries(modes))
		chmodSync(join(src, path), mode);
	const packed = join(dir, name);
	archive(packed, src, entries);
	spoil?.(packed);
	const r = spawnSync(
		"/bin/sh",
		["-c", 'umask "$1" && exec "$2" "$3"', "extract", mask, helper, packed],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
	);
	return { dir, r };
}
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

test("the file browser honors the restricted extraction mask", () => {
	const { dir, r } = roundTrip(
		"private.tar",
		["pack"],
		{
			"pack/inner": 0o555,
			pack: 0o555,
		},
		undefined,
		"077",
	);
	expect([r.status, r.stderr]).toEqual([0, ""]);
	expect([mode(join(dir, "pack")), mode(join(dir, "pack/inner"))]).toEqual([
		"500",
		"500",
	]);
});

describe("yen-yazi-extract keeps folder modes", () => {
	test("one private folder, and one read-only folder that holds a read-only folder", () => {
		const own = roundTrip("own.tar", ["pack"], { pack: 0o700 });
		expect([own.r.status, own.r.stderr]).toEqual([0, ""]);
		expect(mode(join(own.dir, "pack"))).toBe("700");

		const { dir, r } = roundTrip("pack.tar", ["pack"], {
			"pack/inner": 0o555,
			pack: 0o555,
		});
		expect([r.status, r.stderr]).toEqual([0, ""]);
		expect(listing(dir)).toEqual(["pack", "pack.tar"]);
		expect(readFileSync(join(dir, "pack/inner/a.txt"), "utf8")).toBe(
			"pack/inner/a.txt\n",
		);
		expect([mode(join(dir, "pack")), mode(join(dir, "pack/inner"))]).toEqual([
			"555",
			"555",
		]);
	});

	test("several read-only folders, packed from a read-only folder", () => {
		const { dir, r } = roundTrip("two.tar", ["."], {
			other: 0o555,
			pack: 0o500,
			".": 0o555,
		});
		expect([r.status, r.stderr]).toEqual([0, ""]);
		expect(listing(dir)).toEqual(["two", "two.tar"]);
		expect(listing(join(dir, "two"))).toEqual(["other", "pack"]);
		expect([mode(join(dir, "two/other")), mode(join(dir, "two/pack"))]).toEqual(
			["555", "500"],
		);
	});

	test("a damaged archive with read-only folders leaves nothing behind", () => {
		const { dir, r } = roundTrip(
			"pack.tar",
			["pack", "other"],
			{ "pack/inner": 0o555, pack: 0o500 },
			(packed) => {
				// Cut inside the last file's header, after the read-only folders.
				const bytes = readFileSync(packed);
				const at = bytes.indexOf("other/b.txt");
				expect(at).toBeGreaterThan(0);
				writeFileSync(packed, bytes.subarray(0, at + 200));
			},
		);
		expect(r.status).toBe(1);
		expect(listing(dir)).toEqual(["pack.tar"]);
	});
});
