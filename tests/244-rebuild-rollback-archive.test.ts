import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import {
	ARCHIVE_MANIFEST,
	type ArchiveManifest,
	type ArchivePins,
	archiveFindings,
	expectedItems,
	type HeldFile,
	manifestFindings,
	namedInputs,
	scanArchive,
} from "../scripts/rebuild/lib/rollback-archive";

const scratch = mkdtempSync(join(tmpdir(), "yen-rollback-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const DMG = "the signed release\n";
const ZIP = "the Sparkle artifact\n";
const TOOL = "#!/bin/sh\n";
const ENGINE = "the engine archive\n";

/** Pins of a small release: one vendored tool, two Zig packages, one host tool. */
function pins(): ArchivePins {
	return {
		declared: {
			schema: 1,
			app_commit: "a".repeat(40),
			engine: { commit: "b".repeat(40), archive_sha256: sha256(ENGINE) },
			zmx: {
				commit: "c".repeat(40),
				archive_sha256: sha256("zmx\n"),
				build_input_id: "engine-b",
			},
			release_record: {
				commit: "d".repeat(40),
				path: "public/stable/version.json",
				sha256: sha256("{}\n"),
			},
			toolchain: { zig: "0.17.0", xcode_build: "X1", sdk_build: "S1" },
			files: [
				{
					name: "engine.tar.gz",
					role: "engine-archive",
					sha256: sha256(ENGINE),
				},
				{ name: "zmx.tar.gz", role: "zmx-archive", sha256: sha256("zmx\n") },
				{
					name: "public/stable/version.json",
					role: "release-record",
					sha256: sha256("{}\n"),
				},
				{ name: "SUPublicEDKey", role: "sparkle-key", sha256: sha256("key\n") },
				{ name: "vendor/fd/fd", role: "vendored", sha256: sha256(TOOL) },
			],
			host_tools: [
				{
					name: "msgfmt",
					path: "/opt/homebrew/Cellar/gettext/1.0/bin/msgfmt",
					sha256: sha256("msgfmt"),
					version: "msgfmt 1.0",
				},
			],
			fetched: { zig_packages: "", swift_packages: "" },
		},
		release: {
			version: "1.313",
			sha256: sha256(DMG),
			url: "https://example.com/v1.313/yen-1313.dmg",
		},
		sparkle: {
			revision: "e".repeat(40),
			version: "2.9.6",
			checksum: sha256(ZIP),
		},
		zigPackages: ["pkg-1-aaaa", "pkg-2-bbbb"],
		toolchain: { macos: "M1", xcode: "X1", sdk: "S1", bun: "1.4.5" },
	};
}

const CONTENT: Record<string, string> = {
	"app/SUPublicEDKey": "key\n",
	"app/source.tar": "the app commit\n",
	"app/version.json": "{}\n",
	"release/yen-1313.dmg": DMG,
	"sources/engine.tar.gz": ENGINE,
	"sources/zmx.tar.gz": "zmx\n",
	"swift/Sparkle-for-Swift-Package-Manager.zip": ZIP,
	"swift/Sparkle.git.tar": "the Sparkle revision\n",
	"toolchain/zig-0.17.0.tar.xz": "zig\n",
	"vendor/fd/fd": TOOL,
	"zig-packages/pkg-1-aaaa.tar.gz": "one\n",
	"zig-packages/pkg-2-bbbb.tar.gz": "two\n",
};

function manifest(): ArchiveManifest {
	const p = pins();
	return {
		schema: 1,
		release: "1.313",
		app_commit: p.declared.app_commit,
		files: expectedItems(p).map((item): HeldFile => {
			const text = CONTENT[item.path];
			if (text === undefined) throw new Error(`no content for ${item.path}`);
			return {
				...item,
				bytes: text.length,
				sha256: sha256(text),
				executable: item.path === "vendor/fd/fd",
			};
		}),
		named: namedInputs(p),
	};
}

const TEXT = canonicalJson(manifest());

/** A new archive folder that matches the manifest, then changed by `edit`. */
function archive(edit: (dir: string) => void = () => undefined): string {
	const dir = mkdtempSync(join(scratch, "archive-"));
	for (const [path, text] of Object.entries(CONTENT)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	chmodSync(join(dir, "vendor/fd/fd"), 0o755);
	writeFileSync(join(dir, ARCHIVE_MANIFEST), TEXT);
	edit(dir);
	return dir;
}

const verify = (dir: string) =>
	archiveFindings(manifest(), TEXT, scanArchive(dir));

describe("what the archive must hold", () => {
	test("every pinned input has a place, and nothing else does", () => {
		expect(expectedItems(pins()).map((i) => i.path)).toEqual(
			Object.keys(CONTENT).sort(),
		);
	});

	test("pins that name no Zig package are no pins", () => {
		expect(() => expectedItems({ ...pins(), zigPackages: [] })).toThrow(
			"the pins name no Zig package",
		);
	});

	test("Xcode, the SDK, macOS, bun and each host tool are named with a reason", () => {
		const named = namedInputs(pins());
		expect(named.map((n) => n.name)).toEqual([
			"Xcode",
			"bun",
			"macOS",
			"macOS SDK",
			"msgfmt",
		]);
		expect(named.every((n) => n.why.length > 20 && n.version !== "")).toBe(
			true,
		);
		expect(named.find((n) => n.name === "msgfmt")?.sha256).toBe(
			sha256("msgfmt"),
		);
	});
});

describe("the manifest against the repository's pins", () => {
	const changed = (edit: (m: ArchiveManifest) => void) => {
		const m = manifest();
		edit(m);
		return manifestFindings(m, pins());
	};
	const file = (m: ArchiveManifest, path: string): HeldFile => {
		const f = m.files.find((x) => x.path === path);
		if (!f) throw new Error(path);
		return f;
	};

	test("the manifest of the pins has no finding", () => {
		expect(changed(() => undefined)).toEqual([]);
	});

	test("the manifest as the file holds it, with sorted keys, has no finding", () => {
		expect(manifestFindings(JSON.parse(TEXT), pins())).toEqual([]);
	});

	test("a pinned input the manifest lacks", () => {
		expect(
			changed((m) => {
				m.files = m.files.filter((f) => f.path !== "sources/zmx.tar.gz");
			}),
		).toEqual(["the manifest lacks sources/zmx.tar.gz"]);
	});

	test("a file no pin names", () => {
		expect(
			changed((m) => {
				m.files.push({ ...file(m, "vendor/fd/fd"), path: "vendor/fd/extra" });
			}),
		).toEqual(["vendor/fd/extra is no input the repository pins"]);
	});

	test("a file listed twice", () => {
		expect(
			changed((m) => {
				m.files.push({ ...file(m, "vendor/fd/fd") });
			}),
		).toEqual(["vendor/fd/fd is listed twice"]);
	});

	test("a digest other than the pinned SHA-256", () => {
		expect(
			changed((m) => {
				file(m, "release/yen-1313.dmg").sha256 = sha256("another");
			}),
		).toEqual(["release/yen-1313.dmg does not carry its pinned digest"]);
	});

	test("a digest other than the checksum the Swift package declares", () => {
		expect(
			changed((m) => {
				file(m, "swift/Sparkle-for-Swift-Package-Manager.zip").sha256 =
					sha256("another");
			}),
		).toEqual([
			"swift/Sparkle-for-Swift-Package-Manager.zip does not carry its pinned digest",
		]);
	});

	test("a pin of another kind", () => {
		expect(
			changed((m) => {
				file(m, "app/source.tar").pin.kind = "version";
			}),
		).toEqual([
			"app/source.tar is accepted by another pin than the repository's",
		]);
	});

	test("a pin of another value", () => {
		expect(
			changed((m) => {
				file(m, "app/source.tar").pin.value = "f".repeat(40);
			}),
		).toEqual([
			"app/source.tar is accepted by another pin than the repository's",
		]);
	});

	test("another role", () => {
		expect(
			changed((m) => {
				file(m, "app/source.tar").role = "vendored";
			}),
		).toEqual(["app/source.tar has role vendored, the pins give app-source"]);
	});

	test("an item without a digest", () => {
		expect(
			changed((m) => {
				file(m, "app/source.tar").sha256 = "";
			}),
		).toEqual(["app/source.tar has no digest or no bytes"]);
	});

	test("an item without bytes", () => {
		expect(
			changed((m) => {
				file(m, "app/source.tar").bytes = 0;
			}),
		).toEqual(["app/source.tar has no digest or no bytes"]);
	});

	test("a named input that is missing", () => {
		expect(
			changed((m) => {
				m.named = m.named.filter((n) => n.name !== "Xcode");
			}),
		).toEqual(["the named inputs are not the ones the repository pins"]);
	});

	test("another app commit", () => {
		expect(
			changed((m) => {
				m.app_commit = "f".repeat(40);
			}),
		).toEqual(["the manifest is for another app commit"]);
	});

	test("another release", () => {
		expect(
			changed((m) => {
				m.release = "1.312";
			}),
		).toEqual(["the manifest is for another release"]);
	});
});

describe("an archive folder against the manifest", () => {
	test("the archive the manifest describes has no finding", () => {
		expect(verify(archive())).toEqual([]);
	});

	test("an empty folder fails for every file", () => {
		const dir = mkdtempSync(join(scratch, "empty-"));
		expect(verify(dir)).toHaveLength(Object.keys(CONTENT).length + 1);
	});

	test("a manifest that lists no file", () => {
		const dir = archive();
		expect(
			archiveFindings({ ...manifest(), files: [] }, TEXT, scanArchive(dir))[0],
		).toBe("the manifest lists no file");
	});

	test("a removed input", () => {
		const dir = archive((d) =>
			rmSync(join(d, "zig-packages/pkg-2-bbbb.tar.gz")),
		);
		expect(verify(dir)).toEqual([
			"the archive lacks zig-packages/pkg-2-bbbb.tar.gz",
		]);
	});

	test("one changed byte of the same size", () => {
		const dir = archive((d) =>
			writeFileSync(join(d, "sources/zmx.tar.gz"), "zmy\n"),
		);
		expect(verify(dir)).toEqual([
			"sources/zmx.tar.gz does not have the manifest's digest",
		]);
	});

	test("another size", () => {
		const dir = archive((d) =>
			writeFileSync(join(d, "sources/zmx.tar.gz"), "zmx zmx\n"),
		);
		expect(verify(dir)).toEqual([
			"sources/zmx.tar.gz has 8 bytes, the manifest says 4",
		]);
	});

	test("an input the manifest does not list", () => {
		const dir = archive((d) =>
			writeFileSync(join(d, "zig-packages/pkg-3-cccc.tar.gz"), "three\n"),
		);
		expect(verify(dir)).toEqual([
			"zig-packages/pkg-3-cccc.tar.gz is in the archive but not in the manifest",
		]);
	});

	test("a symlink in place of a file, even to the right bytes", () => {
		const dir = archive((d) => {
			writeFileSync(join(scratch, "outside"), "zmx\n");
			rmSync(join(d, "sources/zmx.tar.gz"));
			symlinkSync(join(scratch, "outside"), join(d, "sources/zmx.tar.gz"));
		});
		expect(verify(dir)).toEqual(["sources/zmx.tar.gz is not a regular file"]);
	});

	test("a tool that lost its executable bit", () => {
		const dir = archive((d) => chmodSync(join(d, "vendor/fd/fd"), 0o644));
		expect(verify(dir)).toEqual([
			"vendor/fd/fd has another executable bit than the manifest's",
		]);
	});

	test("an archive without its manifest copy", () => {
		const dir = archive((d) => rmSync(join(d, ARCHIVE_MANIFEST)));
		expect(verify(dir)).toEqual([`the archive lacks ${ARCHIVE_MANIFEST}`]);
	});

	test("an archive whose manifest copy is another text", () => {
		const dir = archive((d) =>
			writeFileSync(join(d, ARCHIVE_MANIFEST), "{}\n"),
		);
		expect(verify(dir)).toEqual([
			`the archive's ${ARCHIVE_MANIFEST} is not the committed manifest`,
		]);
	});
});
