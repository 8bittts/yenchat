import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { headerDigest } from "../scripts/rebuild/lib/vt-inputs";
import { CONFIG, surfaceFiles, VT } from "./fixtures/upstream-surface";
import { digest, releaseMaker, SUMS } from "./fixtures/vt-release";

// /update-yen moves the pin of the signed terminal library. These releases are
// made here and signed with a key made here; `curl` and `git` are stand-ins.

setDefaultTimeout(120_000);

const repo = join(import.meta.dir, "..");
const root = mkdtempSync(join(tmpdir(), "yen-793-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const releases = releaseMaker(root);
const served = join(root, "served");
const bin = join(root, "bin");
mkdirSync(bin);
const stub = (name: string, body: string) =>
	writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
stub(
	"curl",
	`while [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done
cp "$SERVED/\${1#https://release.files.ghostty.org/libghostty-vt/}" "$out"`,
);
stub(
	"git",
	'[ "$1 $2" = "ls-remote --tags" ] && [ -f "$TAGS" ] && cat "$TAGS"',
);

const zipName = (version: string) => `ghostty-vt-${version}.xcframework.zip`;
const sourceName = (version: string) => `libghostty-vt-${version}`;
const MAC = "macos-arm64_x86_64";

/** Publishes a release whose source holds this configuration and these headers. */
function publish(version: string, config = CONFIG(), header = VT) {
	const dir = join(served, version);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const source = sourceName(version);
	const files = Object.fromEntries(surfaceFiles(config));
	const names = {
		docs: `${source}-docs.zip`,
		source: `${source}.tar.gz`,
		packages: `${source}-deps.tar.gz`,
		zip: zipName(version),
	};
	releases.tar(dir, source, { ...files, "include/ghostty/vt/a.h": header });
	releases.tar(dir, `${source}-deps`, { file: "packages" });
	releases.zip(dir, names.docs, `${source}-docs`, { "index.html": "guide" });
	releases.zip(dir, names.zip, "ghostty-vt.xcframework", {
		[`${MAC}/libghostty-vt.a`]: `library ${version}`,
		[`${MAC}/Headers/module.modulemap`]: "module",
		[`${MAC}/Headers/ghostty/vt.h`]: VT,
		[`${MAC}/Headers/ghostty/vt/a.h`]: header,
	});
	releases.list(dir, Object.values(names));
	releases.sign(dir, "release");
	releases.sign(dir, "release", names.zip);
	return dir;
}

/** The pin of a published release, read from its files. */
function pinOf(version: string) {
	const dir = join(served, version);
	const out = mkdtempSync(join(root, "framework-"));
	spawnSync("unzip", ["-q", join(dir, zipName(version)), "-d", out]);
	const mac = join(out, "ghostty-vt.xcframework", MAC);
	const signed = (name: string) => ({
		sha256: digest(join(dir, name)),
		signature: digest(join(dir, `${name}.minisig`)),
	});
	const source = [
		`${sourceName(version)}.tar.gz`,
		`${sourceName(version)}-deps.tar.gz`,
	];
	return {
		version,
		publicKey: releases.publicKey,
		signed: {
			[SUMS]: signed(SUMS),
			[zipName(version)]: signed(zipName(version)),
		},
		source: Object.fromEntries(
			source.map((name) => [name, digest(join(dir, name))]),
		),
		macos: {
			library: digest(join(mac, "libghostty-vt.a")),
			headers: headerDigest(join(mac, "Headers")),
			functions: Array.from({ length: 10 }, (_, i) => `ghostty_vt_f${i}`),
		},
	};
}

const PIN = "yen-vt/vt-inputs.json";
const BASELINE = "yen-terminal/.vt-baseline";
const DECISIONS = "rebuild/host/surface-dispositions.tsv";

/** A checkout that pins this release, with a cache of its own. */
function checkout(version: string, since = version) {
	const dir = mkdtempSync(join(root, "checkout-"));
	cpSync(join(repo, "scripts"), join(dir, "scripts"), { recursive: true });
	for (const path of ["yen-vt", "yen-terminal", "rebuild/host", "tmp"])
		mkdirSync(join(dir, path), { recursive: true });
	const write = (path: string, text: string) =>
		writeFileSync(join(dir, path), text);
	const read = (path: string) => readFileSync(join(dir, path), "utf8");
	write(PIN, `${JSON.stringify(pinOf(version), null, "\t")}\n`);
	write(
		BASELINE,
		`# header\nupstream_version=${version}\nlast_sync=2026-01-02\nadditions_since=${since}\nprovenance_verification=signed\n`,
	);
	write(DECISIONS, "# none\n");
	const run = (script: string, ...args: string[]) => {
		const r = spawnSync(join(dir, "scripts", script), args, {
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				SERVED: served,
				YEN_VENDOR_ALLOW_UNKNOWN_STATUS: "1",
				TAGS: join(dir, "tags"),
				TMPDIR: join(dir, "tmp"),
				YEN_VENDOR_CACHE: join(dir, "cache"),
			},
		});
		return { out: `${r.stdout}${r.stderr}`, status: r.status };
	};
	const tags = (...names: string[]) =>
		write(
			"tags",
			names.map((name) => `${"a".repeat(40)}\trefs/tags/${name}\n`).join(""),
		);
	tags("vt-1.2.0", "vt-1.3.0", "vt-1.10.0");
	return {
		dir,
		read,
		run,
		tags,
		vt: (...args: string[]) => run("49-vendor-vt.ts", ...args),
		write,
	};
}

const OPTION =
	"#pragma once\ntypedef enum {\n    GHOSTTY_NEW_OPTION = 3,\n} E;\n";
publish("1.2.0", undefined, "#pragma once\n");
publish("1.10.0", CONFIG('@"one-added-key": bool = true,\n'), OPTION);

describe("the newest release", () => {
	test("is the highest number, and no candidate or peeled tag", () => {
		const c = checkout("1.2.0");
		c.tags(
			"vt-1.9.0",
			"vt-1.10.0",
			"vt-1.10.0^{}",
			"vt-1.11.0-rc1",
			"vt-1.2.0",
		);
		expect(c.vt("--newest")).toEqual({ out: "1.10.0\n", status: 0 });
	});

	test.each([
		["no release", [], "names no release"],
		["none as new as the pin", ["vt-1.1.9"], "older than the pinned 1.2.0"],
	])("is unknown when the tags name %s", (_, names, reason) => {
		const c = checkout("1.2.0");
		c.tags(...names);
		const r = c.vt("--newest");
		expect(r.out).toContain(reason);
		expect(r.status).toBe(1);
	});

	test("is unknown when the tags cannot be read", () => {
		const c = checkout("1.2.0");
		rmSync(join(c.dir, "tags"));
		expect(c.vt("--newest").status).toBe(1);
	});
});

describe("an update of the pin", () => {
	test.each(["vt-1.11", "vt-2.0.0oops", "vt-01.0.0"])(
		"refuses to report current beside unknown %s",
		(tag) => {
			const c = checkout("1.2.0");
			c.tags("vt-1.2.0", tag);
			const result = c.vt("--newest");
			expect(result.status).toBe(1);
			expect(result.out).toContain(tag);
		},
	);
	test("a direct update requires the exact release tag before downloading", () => {
		const c = checkout("1.2.0");
		c.tags("vt-1.2.0", "vt-1.10.0-rc1");
		const original = [c.read(PIN), c.read(BASELINE)];
		const result = c.vt("1.10.0");
		expect(result.status).toBe(1);
		expect(result.out).toContain("vt-1.10.0");
		expect(result.out).not.toContain("Downloading");
		expect([c.read(PIN), c.read(BASELINE)]).toEqual(original);
	});
	test("a missing verifier is a tool error before any download", () => {
		const c = checkout("1.2.0");
		const original = [c.read(PIN), c.read(BASELINE)];
		const r = spawnSync(
			process.execPath,
			[join(c.dir, "scripts/49-vendor-vt.ts"), "--audit"],
			{
				cwd: c.dir,
				encoding: "utf8",
				env: {
					...process.env,
					PATH: bin,
					SERVED: served,
					YEN_VENDOR_ALLOW_UNKNOWN_STATUS: "1",
					YEN_VENDOR_CACHE: join(c.dir, "cache"),
				},
			},
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("minisign");
		expect(r.stderr).not.toContain("Downloading");
		expect([c.read(PIN), c.read(BASELINE)]).toEqual(original);
	});
	test("a malformed baseline cannot leave a new pin behind", () => {
		const c = checkout("1.2.0");
		c.write(BASELINE, c.read(BASELINE).replace("upstream_version=", "lost="));
		const original = [c.read(PIN), c.read(BASELINE)];
		expect(c.vt("1.10.0").status).toBe(1);
		expect([c.read(PIN), c.read(BASELINE)]).toEqual(original);
	});
	test("pins every file that a build reads", () => {
		const c = checkout("1.2.0");
		const r = c.vt("1.10.0");
		expect(r.status, r.out).toBe(0);
		expect(c.read(PIN)).toBe(
			`${JSON.stringify(pinOf("1.10.0"), null, "\t")}\n`,
		);
		expect(c.read(BASELINE)).toMatch(
			/^# header\nupstream_version=1\.10\.0\nlast_sync=(?!2026-01-02)\d{4}-\d\d-\d\d\nadditions_since=1\.2\.0\nprovenance_verification=signed\n$/,
		);
	});

	const broken = "1.3.0";
	const file = (name: string) => join(served, broken, name);
	const resign = () => {
		const { source } = pinOf(broken);
		releases.list(join(served, broken), [
			...Object.keys(source),
			zipName(broken),
		]);
		releases.sign(join(served, broken), "release");
	};
	test.each([
		[
			"a list that another key signed",
			() => releases.sign(join(served, broken), "other"),
			`${SUMS} has no valid signature of the pinned key`,
		],
		[
			"a framework that another key signed",
			() => releases.sign(join(served, broken), "other", zipName(broken)),
			`${zipName(broken)} has no valid signature of the pinned key`,
		],
		[
			"a framework that the list does not name so",
			() => {
				appendFileSync(file(zipName(broken)), "x");
				releases.sign(join(served, broken), "release", zipName(broken));
			},
			`${SUMS} lists another digest for ${zipName(broken)}`,
		],
		[
			"packages that the list does not name so",
			() => appendFileSync(file(`${sourceName(broken)}-deps.tar.gz`), "x"),
			`${SUMS} lists another digest for ${sourceName(broken)}-deps.tar.gz`,
		],
		[
			"no source",
			() => rmSync(file(`${sourceName(broken)}.tar.gz`)),
			`${sourceName(broken)}.tar.gz`,
		],
		[
			"a source of another release, in a signed list",
			() => {
				const dir = join(served, broken);
				releases.tar(dir, sourceName("1.2.0"), { file: "old" });
				cpSync(
					join(dir, `${sourceName("1.2.0")}.tar.gz`),
					file(`${sourceName(broken)}.tar.gz`),
				);
				resign();
			},
			`does not hold ${sourceName(broken)}`,
		],
	])("changes nothing for a release with %s", (_, change, reason) => {
		publish(broken);
		change();
		const c = checkout("1.2.0");
		const before = [c.read(PIN), c.read(BASELINE)];
		const r = c.vt(broken);
		expect(r.out).toContain(reason);
		expect(r.status).toBe(1);
		expect([c.read(PIN), c.read(BASELINE)]).toEqual(before);
	});

	test.each([
		["1.1.0", "older than the pinned 1.2.0"],
		["1.10", "not a release version: 1.10"],
	])("refuses the version %s", (version, reason) => {
		const c = checkout("1.2.0");
		const r = c.vt(version);
		expect(r.out).toContain(reason);
		expect(r.status).toBe(1);
	});

	test("the digest of the headers names each file and its content", () => {
		// The digest of the pinned release was recorded with this rule.
		const dir = mkdtempSync(join(root, "headers-"));
		mkdirSync(join(dir, "ghostty/vt"), { recursive: true });
		writeFileSync(join(dir, "module.modulemap"), "not a header");
		writeFileSync(join(dir, "ghostty/vt.h"), "a");
		writeFileSync(join(dir, "ghostty/vt/b.h"), "b");
		const parts = [
			["ghostty/vt.h", digest(join(dir, "ghostty/vt.h"))],
			["ghostty/vt/b.h", digest(join(dir, "ghostty/vt/b.h"))],
		] as const;
		const bytes = join(root, "header-bytes");
		writeFileSync(
			bytes,
			Buffer.concat(
				parts.flatMap(([name, sum]) => [
					Buffer.from(`${name}\0`),
					Buffer.from(sum, "hex"),
				]),
			),
		);
		expect(headerDigest(dir)).toBe(digest(bytes));
	});
});

describe("the audit of the additions", () => {
	const key = "config-key\tone-added-key\tpending\tthe operator decides\n";
	const option = "vt-constant\tGHOSTTY_NEW_OPTION\tadopt\tthe pane sets it\n";

	test("passes when each addition of the source and the headers has an answer", () => {
		const c = checkout("1.10.0", "1.2.0");
		c.write(DECISIONS, key + option);
		const r = c.vt("--audit");
		expect(r.out).toContain("ADDED|config-key|one-added-key|bool = true\n");
		expect(r.out).toContain("ADDED|vt-constant|GHOSTTY_NEW_OPTION|3\n");
		expect(r.out).toMatch(/^DOCS\|.*libghostty-vt-1\.10\.0-docs\.zip$/m);
		expect(r.out).toContain(
			"RAN|vt-additions|from=1.2.0 to=1.10.0 added=2 removed=0 changed=0 disposed=2 findings=0\n",
		);
		expect(r.status).toBe(0);
	});

	test.each([
		["config-key one-added-key", option],
		["vt-constant GHOSTTY_NEW_OPTION", key],
	])("fails without an answer for %s", (name, decisions) => {
		const c = checkout("1.10.0", "1.2.0");
		c.write(DECISIONS, decisions);
		const r = c.vt("--audit");
		expect(r.out).toContain(`FAIL|added ${name}: no disposition`);
		expect(r.out).not.toContain("RAN|");
		expect(r.status).toBe(1);
	});

	test("fails when the published list is not the pinned one", () => {
		const c = checkout("1.10.0", "1.2.0");
		c.write(DECISIONS, key + option);
		const pin = JSON.parse(c.read(PIN));
		pin.signed[SUMS].sha256 = "0".repeat(64);
		c.write(PIN, JSON.stringify(pin));
		const r = c.vt("--audit");
		expect(r.out).toContain(`${SUMS} of 1.10.0 is not the pinned one`);
		expect(r.status).toBe(1);
	});

	test("fails when another key signed the release before the additions", () => {
		releases.sign(publish("1.5.0"), "other");
		const r = checkout("1.10.0", "1.5.0").vt("--audit");
		expect(r.out).toContain(`${SUMS} has no valid signature of the pinned key`);
		expect(r.status).toBe(1);
	});

	test("fails when the pin and its baseline name two releases", () => {
		const c = checkout("1.10.0", "1.2.0");
		c.write(PIN, JSON.stringify(pinOf("1.2.0")));
		const r = c.vt("--audit");
		expect(r.out).toContain("pins 1.2.0 and");
		expect(r.status).toBe(1);
	});

	test("reports changed function definitions and ignores formatting", () => {
		publish(
			"1.6.0",
			undefined,
			"GHOSTTY_API int ghostty_example(int value);\nGHOSTTY_API int ghostty_same(int value);",
		);
		publish(
			"1.7.0",
			undefined,
			"GHOSTTY_API void ghostty_example(float value);\nGHOSTTY_API int ghostty_same(  int\n value );",
		);
		const result = checkout("1.7.0", "1.6.0").vt("--audit");
		expect(result.out).toContain(
			"CHANGED|vt-function|ghostty_example|int ghostty_example(int value) -> void ghostty_example(float value)",
		);
		expect(result.out).not.toContain("CHANGED|vt-function|ghostty_same");
	});
	test("a previously introduced constant still reports its change at the next bump", () => {
		publish(
			"1.11.0",
			CONFIG('@"one-added-key": bool = true,\n'),
			OPTION.replace("= 3", "= 4"),
		);
		const c = checkout("1.10.0", "1.2.0");
		c.write(DECISIONS, key + option);
		c.tags("vt-1.10.0", "vt-1.11.0");
		expect(c.vt("1.11.0").status).toBe(0);
		const result = c.vt("--audit");
		expect(result.out).toContain(
			"CHANGED|vt-constant|GHOSTTY_NEW_OPTION|3 -> 4",
		);
	});
	test("reads each constant of a header, and no name in a comment", () => {
		const header = `#ifndef GHOSTTY_VT_A_H
#define GHOSTTY_VT_A_H
#define GHOSTTY_MODE_ONE ghostty_mode_new(9001, false)
/** GHOSTTY_IN_A_COMMENT,
    GHOSTTY_ALONE_IN_A_COMMENT,
 */
typedef enum GHOSTTY_ENUM_TYPED {
    GHOSTTY_FIRST,
    GHOSTTY_SECOND = 2, // GHOSTTY_NOT_ME
    GHOSTTY_LAST
} E;
#endif
`;
		publish("1.4.0", undefined, header);
		const c = checkout("1.4.0", "1.2.0");
		const added = c
			.vt("--audit")
			.out.split("\n")
			.filter((line) => line.startsWith("ADDED|"));
		expect(added.sort()).toEqual([
			"ADDED|vt-constant|GHOSTTY_FIRST|",
			"ADDED|vt-constant|GHOSTTY_LAST|",
			"ADDED|vt-constant|GHOSTTY_MODE_ONE|ghostty_mode_new(9001, false)",
			"ADDED|vt-constant|GHOSTTY_SECOND|2",
		]);
	});
});

describe("14-vendor.sh vt", () => {
	/** A checkout whose updater answers with this version and records its calls. */
	function vendor(newest: string, ...args: string[]) {
		const c = checkout("1.2.0");
		writeFileSync(
			join(c.dir, "scripts/49-vendor-vt.ts"),
			`#!/bin/bash
[ "$1" = --newest ] || { echo "UPDATED to $*"; exit 0; }
[ -n "${newest}" ] && echo "${newest}"
`,
			{ mode: 0o755 },
		);
		writeFileSync(
			join(c.dir, "scripts/11-sync-vendor-audit.sh"),
			"#!/bin/bash\n",
			{ mode: 0o755 },
		);
		return { ...c, result: () => c.run("14-vendor.sh", "vt", ...args) };
	}

	test("is current at the newest release", () => {
		const r = vendor("1.2.0", "--check").result();
		expect(r.out).toContain("Current (1.2.0)");
		expect(r.out).toContain("Vendors checked: 1");
		expect(r.status).toBe(0);
	});

	test("is behind an older one, and a check downloads nothing", () => {
		const r = vendor("1.10.0", "--check").result();
		expect(r.out).toContain("Update available: 1.2.0 -> 1.10.0");
		expect(r.out).toMatch(/Behind: +1/);
		expect(r.out).not.toContain("UPDATED");
		expect(r.status).toBe(1);
	});

	test("updates to the newest release", () => {
		const r = vendor("1.10.0").result();
		expect(r.out).toContain("UPDATED to 1.10.0\n");
		expect(r.out).toMatch(/Updated: +1/);
		expect(r.status).toBe(0);
	});

	test("is unknown when the newest release is", () => {
		const r = vendor("", "--check").result();
		expect(r.out).toMatch(/Unknown: +1/);
		expect(r.status).toBe(1);
	});

	test("refuses an update on unknown tags even with the tool override", () => {
		const r = vendor("").result();
		expect(r.out).toMatch(/Unknown: +1/);
		expect(r.status).toBe(1);
	});

	test("fails when the pin and its baseline name two releases", () => {
		const c = vendor("1.10.0");
		c.write(PIN, JSON.stringify({ ...pinOf("1.2.0"), version: "1.1.0" }));
		const r = c.result();
		expect(r.out).toContain("vt-inputs.json pins 1.1.0");
		expect(r.out).not.toContain("UPDATED");
		expect(r.status).toBe(1);
	});
});
