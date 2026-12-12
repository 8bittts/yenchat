// The reference replay (`_docs/16-rebuild.md` → Source inventory): a fact
// about the 1.313 reference is read from the overlay replay of the reference
// tree at `app.commit`, never from the live generated tree, which carries
// later patches. A missing or changed replay input fails closed.

import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJsonl, sha256 } from "../scripts/lib/rebuild-data";
import { admission } from "../scripts/rebuild/37-admission-order";
import { extractReference } from "../scripts/rebuild/60-persisted-state";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import {
	REPLAY_CACHE_ENV,
	REPLAY_PREPARE,
	type ReplayReference,
	referenceReplayRoot,
	replayKey,
	verifyReplayCache,
	writeReplayManifest,
} from "../scripts/rebuild/lib/reference-replay";
import {
	MIRROR_DIR,
	readSourceRows,
} from "../scripts/rebuild/lib/upgrade-corpus";

const repoRoot = join(import.meta.dir, "..");
const reference = JSON.parse(
	readFileSync(join(repoRoot, "rebuild/reference.json"), "utf8"),
) as ReplayReference;
const scratch: string[] = [];
const tmp = () => {
	const dir = mkdtempSync(join(tmpdir(), "yen-replay-test-"));
	scratch.push(dir);
	return dir;
};
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe("a missing replay input fails closed", () => {
	test("no cache names the one command that prepares it", () => {
		const cache = tmp();
		expect(() => referenceReplayRoot(repoRoot, { cacheRoot: cache })).toThrow(
			/reference replay unavailable/,
		);
		expect(() => referenceReplayRoot(repoRoot, { cacheRoot: cache })).toThrow(
			REPLAY_PREPARE,
		);
		expect(REPLAY_PREPARE).toStartWith(
			"bun scripts/rebuild/lib/reference-replay.ts --engine-archive",
		);
	});

	test("an absent or wrong engine archive is refused before any replay", () => {
		const cache = tmp();
		expect(() =>
			referenceReplayRoot(repoRoot, {
				cacheRoot: cache,
				archive: join(cache, "absent.tar.gz"),
			}),
		).toThrow(/engine archive is missing/);
		const wrong = join(cache, "engine.tar.gz");
		writeFileSync(wrong, "not the archive");
		expect(() =>
			referenceReplayRoot(repoRoot, { cacheRoot: cache, archive: wrong }),
		).toThrow(/does not match the reference/);
		expect(existsSync(join(cache, replayKey(reference)))).toBe(false);
	});

	test("the cache location can be moved only by its variable", () => {
		expect(REPLAY_CACHE_ENV).toBe("YEN_REFERENCE_REPLAY_CACHE");
	});
});

describe("a cached replay is used only when its digest holds", () => {
	function fixtureCache(): { dir: string; file: string } {
		const dir = join(tmp(), replayKey(reference));
		const file = join(dir, "repo", MIRROR_DIR, "src/a.zig");
		mkdirSync(join(dir, "repo", MIRROR_DIR, "src"), { recursive: true });
		writeFileSync(file, "const a = 1;\n");
		writeReplayManifest(dir, reference);
		return { dir, file };
	}

	test("an unchanged cache gives its replica root", () => {
		const { dir } = fixtureCache();
		expect(verifyReplayCache(dir, reference)).toBe(join(dir, "repo"));
	});

	test("a changed, added or removed file refuses the cache", () => {
		const changed = fixtureCache();
		writeFileSync(changed.file, "const a = 2;\n");
		expect(() => verifyReplayCache(changed.dir, reference)).toThrow(
			/changed after it was written/,
		);
		const added = fixtureCache();
		writeFileSync(join(added.dir, "repo", MIRROR_DIR, "extra.zig"), "");
		expect(() => verifyReplayCache(added.dir, reference)).toThrow(
			/changed after it was written/,
		);
		const removed = fixtureCache();
		rmSync(removed.file);
		expect(() => verifyReplayCache(removed.dir, reference)).toThrow(
			/changed after it was written/,
		);
	});

	test("a cache of another app commit or engine archive is refused", () => {
		const { dir } = fixtureCache();
		expect(() =>
			verifyReplayCache(dir, {
				...reference,
				app: { ...reference.app, commit: "0".repeat(40) },
			}),
		).toThrow(/another reference/);
		expect(() =>
			verifyReplayCache(dir, {
				...reference,
				engine: { ...reference.engine, source_archive_sha256: "0".repeat(64) },
			}),
		).toThrow(/another reference/);
	});

	test("a cache made by another trace script is refused", () => {
		const { dir } = fixtureCache();
		const path = join(dir, "manifest.json");
		const manifest = JSON.parse(readFileSync(path, "utf8"));
		writeFileSync(
			path,
			JSON.stringify({ ...manifest, trace_script_sha256: "0".repeat(64) }),
		);
		expect(() => verifyReplayCache(dir, reference)).toThrow(
			/another trace script/,
		);
	});

	test("two runs that prepare at once leave one whole cache", () => {
		// Each run stages its replay in its own folder and renames it into place;
		// the run that loses the rename keeps the winner's folder.
		const cacheRoot = tmp();
		const a = join(cacheRoot, ".work-a", "cache");
		const b = join(cacheRoot, ".work-b", "cache");
		for (const staged of [a, b]) {
			mkdirSync(join(staged, "repo", MIRROR_DIR), { recursive: true });
			writeFileSync(join(staged, "repo", MIRROR_DIR, "a.zig"), "a\n");
			writeReplayManifest(staged, reference);
		}
		const dir = join(cacheRoot, replayKey(reference));
		renameSync(a, dir);
		expect(() => renameSync(b, dir)).toThrow();
		expect(verifyReplayCache(dir, reference)).toBe(join(dir, "repo"));
	});
});

describe("reference-derived sets read the replay, not the live tree", () => {
	const patched = "src/apprt/embedded.zig";
	const row = readSourceRows(repoRoot).find(
		(r) => r.root === "mirror" && r.path === patched,
	);
	/**
	 * The precondition: the live tree carries the two engine patches made after
	 * the reference (embedded-cursor, background-image-decode), so a reader of
	 * the live tree could not give the reference's sets. False only when the
	 * tree is absent under the opt-out.
	 */
	const livePatched = (): boolean => {
		const live = join(repoRoot, MIRROR_DIR);
		if (
			!requireGeneratedPath(
				join(live, patched),
				"the live-tree precondition",
				"run scripts/10-update-ghostty.sh",
			)
		)
			return false;
		const rows = readSourceRows(repoRoot);
		for (const path of [patched, "src/renderer/generic.zig"]) {
			const inventory = rows.find(
				(r) => r.root === "mirror" && r.path === path,
			);
			expect(sha256(readFileSync(join(live, path)))).not.toBe(
				String(inventory?.sha256),
			);
		}
		return true;
	};

	test("the replay holds the reference bytes of a file the live tree patches", () => {
		expect(row).toBeDefined();
		livePatched();
		const replay = referenceReplayRoot(repoRoot);
		expect(sha256(readFileSync(join(replay, MIRROR_DIR, patched)))).toBe(
			String(row?.sha256),
		);
	});

	test("the persisted-state tokens and the admission order are the committed ones", () => {
		livePatched();
		const record = JSON.parse(
			readFileSync(join(repoRoot, "rebuild/upgrade/state-tokens.json"), "utf8"),
		) as {
			tokens: Record<string, string[]>;
			corpus: { tracked: number; mirror: number };
		};
		const extracted = extractReference(repoRoot);
		expect(extracted.corpus).toEqual(record.corpus);
		expect(extracted.tokens).toEqual(record.tokens);
		const again = admission(repoRoot);
		expect(again.findings).toEqual([]);
		expect(
			canonicalJsonl(
				[...again.rows].sort((a, b) =>
					String(a.id).localeCompare(String(b.id)),
				),
			),
		).toBe(
			readFileSync(join(repoRoot, "rebuild/rows/host-admission.jsonl"), "utf8"),
		);
	}, 120_000);
});
