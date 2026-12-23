import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TreeEntry } from "../scripts/rebuild/lib/host-git";
import type { ManifestEntry } from "../scripts/rebuild/lib/host-inherited";
import { mergeCopies } from "../scripts/rebuild/lib/inherited-merge";
import { gitBlobId, makeDiff } from "../scripts/rebuild/lib/tracked-diff";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "yen-merge-"));
	dirs.push(root);
	mkdirSync(join(root, "yen-app/inherited"), { recursive: true });
	const entries: ManifestEntry[] = [];
	const from = new Map<string, TreeEntry>();
	const to = new Map<string, TreeEntry>();
	const blobs = new Map<string, Buffer>();
	const committed = new Map<string, Buffer>();
	function add(name: string, old: string, current: string, next: string) {
		const path = `macos/${name}`;
		const host = `yen-app/inherited/${name}`;
		const file = join(root, host);
		writeFileSync(file, current);
		committed.set(host, Buffer.from(current));
		function put(tree: Map<string, TreeEntry>, text: string) {
			const bytes = Buffer.from(text);
			const blob = gitBlobId(bytes);
			blobs.set(blob, bytes);
			tree.set(path, { path, blob, mode: "100644" });
			return blob;
		}
		entries.push({ host, path, blob: put(from, old) });
		put(to, next);
		return file;
	}
	return {
		add,
		entries,
		to,
		blobs,
		merge: () =>
			mergeCopies(
				root,
				entries,
				from,
				to,
				() => blobs,
				(host) => committed.get(host) ?? null,
			),
	};
}

test("merge local edits with branded upstream changes and retain missing final newline", () => {
	const f = fixture();
	const file = f.add(
		"YEN.swift",
		"Ghostty local\nkeep\nold",
		"YEN custom\nkeep\nold",
		"Ghostty local\nkeep\nGHOSTTY com.mitchellh.ghostty https://ghostty.org github.com/ghostty-org/ghostty",
	);
	f.entries.push({ host: "engine", path: "include/ghostty.h", blob: "unused" });
	expect(f.merge()).toBe(1);
	expect(readFileSync(file, "utf8")).toBe(
		"YEN custom\nkeep\nYEN com.yenchat.yen https://yen.chat github.com/ghostty-org/ghostty",
	);
	expect(f.merge()).toBe(0);
});

test("retry an upstream replacement beside a local insertion only on an exact match", () => {
	const f = fixture();
	const old = "before\nold\n\nend\n";
	const local = "before\nold\n\nlocal\n\nend\n";
	const next = "before\nnew\n\nend\n";
	const file = f.add("Tabs.swift", old, local, next);
	const diff = makeDiff(
		Buffer.from(old),
		Buffer.from(local),
		"macos/Tabs.swift",
		"yen-app/inherited/Tabs.swift",
	);
	const dir = join(dirname(file), "../derivations");
	mkdirSync(dir);
	writeFileSync(join(dir, "Tabs.swift.diff"), diff ?? "");
	expect(f.merge()).toBe(1);
	const merged = "before\nnew\n\nlocal\n\nend\n";
	expect(readFileSync(file, "utf8")).toBe(merged);
	expect(f.merge()).toBe(0);
	expect(readFileSync(file, "utf8")).toBe(merged);
	const unrecorded = merged.replace("local", "other");
	writeFileSync(file, unrecorded);
	const changedDiff = makeDiff(
		Buffer.from(old),
		Buffer.from(local.replace("local", "other")),
		"macos/Tabs.swift",
		"yen-app/inherited/Tabs.swift",
	);
	writeFileSync(join(dir, "Tabs.swift.diff"), changedDiff ?? "");
	expect(f.merge).toThrow(/Tabs.swift.*conflict/);
	expect(readFileSync(file, "utf8")).toBe(unrecorded);
	const edited = merged.replace("new", "another edit");
	writeFileSync(file, edited);
	expect(f.merge).toThrow(/Tabs.swift.*conflict/);
	expect(readFileSync(file, "utf8")).toBe(edited);
});

test("a later conflict names the copy and leaves every file untouched", () => {
	const f = fixture();
	const a = f.add("A.swift", "old", "old", "Ghostty");
	const b = f.add("B.swift", "old", "ours", "theirs");
	expect(f.merge).toThrow(/B.swift.*conflict/);
	expect(readFileSync(a, "utf8")).toBe("old");
	expect(readFileSync(b, "utf8")).toBe("ours");
});

test("binary changes take exact bytes only when the local copy agrees", () => {
	const f = fixture();
	const file = f.add("icon.png", "\0Ghostty", "\0Ghostty", "\0Ghostty new");
	expect(f.merge()).toBe(1);
	expect(readFileSync(file, "utf8")).toBe("\0Ghostty new");
	writeFileSync(file, "\0ours");
	expect(f.merge).toThrow(/icon.png.*conflict/);
});

test("reject missing paths, stale pins, bad bytes and symlink targets", () => {
	const f = fixture();
	const file = f.add("A.swift", "old", "old", "new");
	const entry = f.entries[0] as ManifestEntry;
	const pin = entry.blob;
	entry.blob = "0".repeat(40);
	expect(f.merge).toThrow(/A.swift.*pin/);
	entry.blob = pin;
	f.blobs.set(pin, Buffer.from("wrong"));
	expect(f.merge).toThrow(/A.swift.*blob/);
	f.blobs.set(pin, Buffer.from("old"));
	unlinkSync(file);
	symlinkSync("outside", file);
	expect(f.merge).toThrow(/A.swift.*regular/);
	f.to.clear();
	expect(f.merge).toThrow(/A.swift.*missing/);
});

test("an upstream edit to a previously branded line is clean", () => {
	const f = fixture();
	const file = f.add("Name.swift", "Ghostty", "YEN", "Ghostty app");
	expect(f.merge()).toBe(1);
	expect(readFileSync(file, "utf8")).toBe("YEN app");
});

test("reject traversal, duplicate destinations and upstream symlinks", () => {
	const f = fixture();
	f.add("A.swift", "old", "old", "new");
	const entry = f.entries[0] as ManifestEntry;
	const host = entry.host;
	entry.host = "yen-app/inherited/../outside";
	expect(f.merge).toThrow(/unsafe/);
	entry.host = host;
	f.entries.push({ ...entry, path: "alias" });
	expect(f.merge).toThrow(/duplicate/);
	f.entries.pop();
	const target = f.to.get(entry.path) as TreeEntry;
	target.mode = "120000";
	expect(f.merge).toThrow(/A.swift.*mode/);
});
