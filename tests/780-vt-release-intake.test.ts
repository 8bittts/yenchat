import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, releaseMaker, SUMS } from "./fixtures/vt-release";

// zmx compiles the signed source release of the terminal library. The intake
// checks the pinned digests and the signature first and unpacks nothing when
// one of them is wrong. A release made here, with a key made here, goes through it.

setDefaultTimeout(60_000);

const intake = join(import.meta.dir, "../scripts/lib/vt-release.py");
const root = mkdtempSync(join(tmpdir(), "yen-780-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const VERSION = "9.8.7";
const SOURCE = `libghostty-vt-${VERSION}`;
const releases = releaseMaker(root);

function release() {
	const dir = mkdtempSync(join(root, "release-"));
	releases.tar(dir, SOURCE, { file: "engine" });
	releases.tar(dir, `${SOURCE}-deps`, { file: "packages" });
	releases.list(dir, [`${SOURCE}.tar.gz`, `${SOURCE}-deps.tar.gz`]);
	releases.sign(dir, "release");
	return dir;
}

function pinOf(dir: string) {
	return {
		version: VERSION,
		publicKey: releases.publicKey,
		signed: {
			[SUMS]: {
				sha256: digest(join(dir, SUMS)),
				signature: digest(join(dir, `${SUMS}.minisig`)),
			},
		},
		source: {
			[`${SOURCE}.tar.gz`]: digest(join(dir, `${SOURCE}.tar.gz`)),
			[`${SOURCE}-deps.tar.gz`]: digest(join(dir, `${SOURCE}-deps.tar.gz`)),
		} as Record<string, string>,
	};
}

function unpack(dir: string, pin: object) {
	const file = join(mkdtempSync(join(root, "run-")), "pin.json");
	writeFileSync(file, JSON.stringify(pin));
	const out = join(file, "../out");
	const r = spawnSync("python3", ["-I", intake, file, dir, out], {
		encoding: "utf8",
	});
	return { status: r.status, error: r.stderr, out };
}

test("a release with the pinned digests and a valid signature is unpacked", () => {
	const dir = release();
	const r = unpack(dir, pinOf(dir));
	expect(r.status, r.error).toBe(0);
	expect(readFileSync(join(r.out, "engine/file"), "utf8")).toBe("engine");
	expect(readFileSync(join(r.out, "packages/file"), "utf8")).toBe("packages");
});

type Pin = ReturnType<typeof pinOf>;
const changed = (dir: string, name: string) =>
	appendFileSync(join(dir, name), "x");

test.each([
	[
		"a changed source archive",
		(dir: string) => changed(dir, `${SOURCE}.tar.gz`),
		`${SOURCE}.tar.gz does not have its pinned digest`,
	],
	[
		"a changed package archive",
		(dir: string) => changed(dir, `${SOURCE}-deps.tar.gz`),
		`${SOURCE}-deps.tar.gz does not have its pinned digest`,
	],
	[
		"a changed checksum list",
		(dir: string) => changed(dir, SUMS),
		`${SUMS} does not have its pinned digest`,
	],
	[
		"a changed signature",
		(dir: string) => changed(dir, `${SUMS}.minisig`),
		`${SUMS}.minisig does not have its pinned digest`,
	],
	[
		"a missing signature",
		(dir: string) => rmSync(join(dir, `${SUMS}.minisig`)),
		`release file missing: ${SUMS}.minisig`,
	],
	[
		"a missing package archive",
		(dir: string) => rmSync(join(dir, `${SOURCE}-deps.tar.gz`)),
		`release file missing: ${SOURCE}-deps.tar.gz`,
	],
	[
		"a list that another key signed, with that signature pinned",
		(dir: string, pin: Pin) => {
			releases.sign(dir, "other");
			pin.signed = pinOf(dir).signed;
		},
		"has no valid signature of the pinned key",
	],
	[
		"an archive that the pin names and the signed list does not",
		(dir: string, pin: Pin) => {
			releases.tar(dir, SOURCE, { file: "another engine" });
			pin.source = pinOf(dir).source;
		},
		`${SUMS} lists another digest for ${SOURCE}.tar.gz`,
	],
	[
		"a pin without the digest of an archive",
		(_: string, pin: Pin) => {
			delete pin.source[`${SOURCE}.tar.gz`];
		},
		`no pinned digest for ${SOURCE}.tar.gz`,
	],
])("nothing is unpacked from %s", (_, change, reason) => {
	const dir = release();
	const pin = pinOf(dir);
	change(dir, pin);
	const r = unpack(dir, pin);
	expect(r.error).toContain(reason);
	expect(r.status).toBe(1);
	expect(existsSync(join(r.out, "engine"))).toBe(false);
	expect(existsSync(join(r.out, "packages"))).toBe(false);
});
