import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { machoOf, type Spec, variant } from "./fixtures/link-macho";

// `scripts/rebuild/107-link-variant.ts` on small executables and archives
// (`_docs/16-rebuild.md` → Second build): it admits a later build only under
// the link-variant rule, judges archives as the equality rule does, writes
// nothing, and removes what it unpacks.

const ROOT = join(import.meta.dir, "..");
const SCRIPT = "scripts/rebuild/107-link-variant.ts";
const temp = mkdtempSync(join(tmpdir(), "yen-310-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function run(args: string[]) {
	const r = spawnSync("bun", [SCRIPT, ...args], {
		cwd: ROOT,
		encoding: "utf8",
	});
	return { status: r.status, out: r.stdout, err: r.stderr };
}

function file(name: string, bytes: Buffer): string {
	const path = join(temp, name);
	writeFileSync(path, bytes);
	return path;
}

/** An archive of `YEN.app` with an Info.plist, a signature record and an executable that seals it. */
function archive(name: string, spec: (record: string) => Spec): string {
	const dir = join(temp, `${name}-src`);
	const app = join(dir, "YEN.app/Contents");
	mkdirSync(join(app, "MacOS"), { recursive: true });
	mkdirSync(join(app, "_CodeSignature"), { recursive: true });
	writeFileSync(
		join(app, "Info.plist"),
		'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string></dict></plist>\n',
	);
	const record = `record of ${name}\n`;
	writeFileSync(join(app, "_CodeSignature/CodeResources"), record);
	writeFileSync(join(app, "MacOS/yen"), machoOf(spec(record)));
	const tar = join(temp, `${name}.tar`);
	const r = spawnSync("/usr/bin/tar", ["-cf", tar, "-C", dir, "YEN.app"]);
	if (r.status !== 0) throw new Error("tar -cf failed");
	return tar;
}

const signed =
	(swap: boolean, extra: Partial<Spec> = {}) =>
	(record: string) =>
		variant(swap, { signed: "<plist/>", record, ...extra });

describe("two executables", () => {
	test("the two variants of the stub slots are admitted", () => {
		const r = run([
			"--first",
			file("a", machoOf(variant(false))),
			"--later",
			file("b", machoOf(variant(true))),
		]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("RAN|link-variant|unsigned size=");
		expect(r.out).toContain("differing=20 uuid=16 stub_loads=4");
		expect(r.out).toContain("RAN|link-variant|admitted findings=0");
	});

	test("a later executable with another byte is refused", () => {
		const later = machoOf(variant(true));
		later[0x3000] = 1;
		const r = run([
			"--first",
			file("c", machoOf(variant(false))),
			"--later",
			file("d", later),
		]);
		expect(r.status).toBe(1);
		expect(r.err).toContain(
			"FINDING|link-variant|0x3000 (__TEXT): a byte outside LC_UUID and the stubs' GOT loads differs",
		);
		expect(r.out).not.toContain("admitted");
	});
});

describe("two archives", () => {
	test("a later build whose executable is a link variant is admitted, and the unpacked files are removed", () => {
		const dir = join(temp, "unpack-1");
		const r = run([
			"--first-tar",
			archive("first", signed(false)),
			"--later-tar",
			archive("later", signed(true)),
			"--dir",
			dir,
		]);
		expect(r.err).toBe("");
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"RAN|link-variant|seal slots=1 resealed_is_first_bytes=false",
		);
		expect(r.out).toContain("RAN|link-variant|admitted findings=0");
		expect(readdirSync(dir)).toEqual([]);
	});

	test("a later build whose selector stubs bind another symbol is refused", () => {
		const r = run([
			"--first-tar",
			archive("first-2", signed(false)),
			"--later-tar",
			archive("other", signed(true, { objc: [2, 2, 2] })),
			"--dir",
			join(temp, "unpack-2"),
		]);
		expect(r.status).toBe(1);
		expect(r.err).toContain("binds /usr/lib/libobjc.A.dylib(1) _objc_retain");
		expect(r.err).toContain(
			"FINDING|link-variant|the first build's executable is not the later one with the first build's record sealed",
		);
	});

	test("a later executable that does not hold its record's digest is refused", () => {
		const r = run([
			"--first-tar",
			archive("first-3", signed(false)),
			"--later-tar",
			archive("unsealed", signed(true, { record: "" })),
			"--dir",
			join(temp, "unpack-3"),
		]);
		expect(r.status).toBe(1);
		expect(r.out).toContain("RAN|link-variant|seal slots=0");
	});

	test("a folder that is not empty is refused", () => {
		const dir = join(temp, "unpack-4");
		mkdirSync(dir);
		writeFileSync(join(dir, "kept"), "x");
		const r = run([
			"--first-tar",
			archive("first-4", signed(false)),
			"--later-tar",
			archive("later-4", signed(true)),
			"--dir",
			dir,
		]);
		expect(r.status).toBe(1);
		expect(r.err).toContain("is not empty");
		expect(readFileSync(join(dir, "kept"), "utf8")).toBe("x");
	});
});

test("without both inputs the script prints its usage and fails", () => {
	const r = run(["--first", "x"]);
	expect(r.status).toBe(1);
	expect(r.err).toContain("FAIL|link-variant|usage:");
});

test("the scripts index names both modes", () => {
	const readme = readFileSync(
		join(ROOT, "scripts/00-scripts-readme.md"),
		"utf8",
	);
	expect(readme).toContain(
		"| `rebuild/107-link-variant.ts --first <exe> --later <exe>`",
	);
	expect(readme).toContain(
		"| `rebuild/107-link-variant.ts --first-tar <a> --later-tar <b> ...`",
	);
});
