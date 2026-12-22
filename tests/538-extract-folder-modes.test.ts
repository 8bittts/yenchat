import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// "Extract here" with an archive whose folders the user may not write: the
// files arrive, each folder keeps the mode the archive gives it, and no hidden
// work folder stays behind, whether the extraction worked or not.

const HELPER = join(
	import.meta.dir,
	"../yen-terminal/customizations/bin/yen-yazi-extract",
);
const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) {
		spawnSync("chmod", ["-R", "u+rwx", root]);
		spawnSync("/bin/rm", ["-r", root]);
	}
}, 30_000);

function workspace() {
	const root = mkdtempSync(join(tmpdir(), "yen-extract-modes-"));
	roots.push(root);
	const dir = join(root, "to here");
	const src = join(root, "src");
	mkdirSync(dir);
	mkdirSync(src);
	return { dir, src };
}

/** Packs `entries` of `src` after `modes` is set on them, and extracts beside the archive. */
function roundTrip(
	name: string,
	entries: string[],
	modes: Record<string, number>,
	spoil?: (archive: string) => void,
) {
	const { dir, src } = workspace();
	for (const file of ["pack/inner/a.txt", "other/b.txt"]) {
		mkdirSync(join(src, file, ".."), { recursive: true });
		writeFileSync(join(src, file), `${file}\n`);
	}
	for (const [path, mode] of Object.entries(modes))
		chmodSync(join(src, path), mode);
	const archive = join(dir, name);
	const made = spawnSync("bsdtar", ["-cf", archive, "-C", src, ...entries]);
	expect(made.status).toBe(0);
	spoil?.(archive);
	const r = spawnSync(HELPER, [archive], { encoding: "utf8" });
	return { dir, r };
}
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
const listing = (dir: string) => readdirSync(dir).sort();

describe("yen-yazi-extract keeps folder modes", () => {
	test("one read-only folder that holds a read-only folder", () => {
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

	test("one private folder stays private", () => {
		const { dir, r } = roundTrip("pack.tar", ["pack"], { pack: 0o700 });
		expect([r.status, r.stderr]).toEqual([0, ""]);
		expect(mode(join(dir, "pack"))).toBe("700");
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
			(archive) => {
				// Cut inside the last file's header, after the read-only folders.
				const bytes = readFileSync(archive);
				const at = bytes.indexOf("other/b.txt");
				expect(at).toBeGreaterThan(0);
				writeFileSync(archive, bytes.subarray(0, at + 200));
			},
		);
		expect(r.status).toBe(1);
		expect(listing(dir)).toEqual(["pack.tar"]);
	});
});
