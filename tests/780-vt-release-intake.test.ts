import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// zmx compiles the signed source release of the terminal library. The intake
// checks the pinned digests and the signature first and unpacks nothing when
// one of them is wrong. A release made here, with a key made here, goes through it.

setDefaultTimeout(60_000);

const intake = join(import.meta.dir, "../scripts/lib/vt-release.py");
const root = mkdtempSync(join(tmpdir(), "yen-780-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const VERSION = "9.8.7";
const SOURCE = `libghostty-vt-${VERSION}`;
const SUMS = "SHA256SUMS";

function run(command: string, args: string[], cwd = root) {
	const r = spawnSync(command, args, { cwd, encoding: "utf8" });
	expect(r.status, `${command}: ${r.stdout}${r.stderr}`).toBe(0);
}
const digest = (path: string) =>
	createHash("sha256").update(readFileSync(path)).digest("hex");

function key(name: string): string {
	const files = ["-p", `${name}.pub`, "-s", `${name}.key`];
	// The release key is an Ed25519 key.
	run("minisign", ["-G", "-E", "-W", "-f", ...files]);
	return readFileSync(join(root, `${name}.pub`), "utf8").split("\n")[1] ?? "";
}
const publicKey = key("release");
key("other");

function sign(dir: string, name: string) {
	const signature = `${SUMS}.minisig`;
	rmSync(join(dir, signature), { force: true });
	const secret = join(root, `${name}.key`);
	run("minisign", ["-S", "-s", secret, "-x", signature, "-m", SUMS], dir);
}

function pack(dir: string, top: string, text: string) {
	mkdirSync(join(root, "stage", top), { recursive: true });
	writeFileSync(join(root, "stage", top, "file"), text);
	const archive = join(dir, `${top}.tar.gz`);
	run("tar", ["-czf", archive, "-C", join(root, "stage"), top]);
}

/** Checksums as the release lists them. */
function list(dir: string) {
	const names = [`${SOURCE}.tar.gz`, `${SOURCE}-deps.tar.gz`];
	writeFileSync(
		join(dir, SUMS),
		names.map((name) => `${digest(join(dir, name))}  ${name}\n`).join(""),
	);
}

function release() {
	const dir = mkdtempSync(join(root, "release-"));
	pack(dir, SOURCE, "engine");
	pack(dir, `${SOURCE}-deps`, "packages");
	list(dir);
	sign(dir, "release");
	return dir;
}

function pinOf(dir: string) {
	return {
		version: VERSION,
		publicKey,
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
			sign(dir, "other");
			pin.signed = pinOf(dir).signed;
		},
		"has no valid signature of the pinned key",
	],
	[
		"an archive that the pin names and the signed list does not",
		(dir: string, pin: Pin) => {
			pack(dir, SOURCE, "another engine");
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
