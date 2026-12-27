import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { put, REPO } from "./fixtures/engine-prep-tree";

// Each case starts shells or tools, which are slow on a busy Mac.
setDefaultTimeout(60_000);

// The bundled zmx is built from the signed library release that the app pins,
// so its id must change with that pin, with the script that verifies it and
// with the recipe, and with nothing else.

const RECIPE = "scripts/48-vendor-zmx.sh";
const INTAKE = "scripts/lib/vt-release.py";
const PIN = "yen-vt/vt-inputs.json";
const roots: string[] = [];
afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Pin = {
	version: string;
	publicKey: string;
	signed: Record<string, { sha256: string; signature: string }>;
	source: Record<string, string>;
	macos: { library: string; headers: string };
};
const readPin = (): Pin => JSON.parse(readFileSync(join(REPO, PIN), "utf8"));

/** A tree with only what the recipe reads; it has no engine mirror. */
function tree(): string {
	const root = mkdtempSync(join(tmpdir(), "yen-476-"));
	roots.push(root);
	for (const rel of ["scripts/lib", RECIPE, PIN])
		cpSync(join(REPO, rel), join(root, rel), { recursive: true });
	return root;
}

function print(root: string) {
	const r = spawnSync("/bin/bash", [join(root, RECIPE), "--print-input-id"], {
		encoding: "utf8",
	});
	return { status: r.status, out: r.stdout.trim(), error: r.stderr };
}
function id(root: string): string {
	const r = print(root);
	expect(r.status, `${r.out}${r.error}`).toBe(0);
	expect(r.out).toMatch(/^vt-\d+\.\d+\.\d+-[0-9a-f]{16}$/);
	return r.out;
}
const withPin = (root: string, change: (pin: Pin) => void) => {
	const pin = readPin();
	change(pin);
	put(root, PIN, JSON.stringify(pin));
	return id(root);
};

describe("the zmx engine input id", () => {
	test("covers the pinned release, its verification and the recipe", () => {
		const pin = readPin();
		const digest = (data: string | Uint8Array) =>
			createHash("sha256").update(data).digest("hex");
		const parts = [
			pin.publicKey,
			pin.signed.SHA256SUMS?.sha256,
			pin.source[`libghostty-vt-${pin.version}.tar.gz`],
			pin.source[`libghostty-vt-${pin.version}-deps.tar.gz`],
			digest(readFileSync(join(REPO, INTAKE))),
			digest(readFileSync(join(REPO, RECIPE))),
		];
		expect(id(REPO)).toBe(
			`vt-${pin.version}-${digest(parts.join("\n")).slice(0, 16)}`,
		);
	});

	test("changes with each kind of input", () => {
		const root = tree();
		const seen = new Set([id(root)]);
		for (const rel of [RECIPE, INTAKE]) {
			appendFileSync(join(root, rel), "\n");
			seen.add(id(root));
		}
		const { version } = readPin();
		for (const change of [
			(pin: Pin) => {
				pin.publicKey = "other";
			},
			(pin: Pin) => {
				pin.signed.SHA256SUMS = { sha256: "0".repeat(64), signature: "" };
			},
			(pin: Pin) => {
				pin.source[`libghostty-vt-${version}.tar.gz`] = "0".repeat(64);
			},
			(pin: Pin) => {
				pin.source[`libghostty-vt-${version}-deps.tar.gz`] = "0".repeat(64);
			},
		])
			seen.add(withPin(root, change));
		expect(seen.size).toBe(7);
	});

	test("ignores the engine mirror, its preparation and the app's own library build", () => {
		const root = tree();
		const before = id(root);
		put(root, "yen-terminal/ghostty/src/lib_vt.zig", "// mirror\n");
		put(root, "yen-terminal/prepare-engine.sh", "# driver\n");
		put(root, "scripts/lib/engine-prep/patches/new.new", "// patch\n");
		expect(
			withPin(root, (pin) => {
				pin.macos.library = "0".repeat(64);
			}),
		).toBe(before);
	});

	test("fails when the pin lacks a source archive", () => {
		const root = tree();
		const pin = readPin();
		pin.source = {};
		put(root, PIN, JSON.stringify(pin));
		expect(print(root)).toMatchObject({ status: 1, out: "" });
	});
});
