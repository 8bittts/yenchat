import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
	lstatSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { REPO_ROOT } from "./host";
import type { TreeEntry } from "./host-git";
import type { ManifestEntry } from "./host-inherited";
import { gitBlobId } from "./tracked-diff";
import { INHERITED_DIR } from "./tracked-host";

function brandRules(): string {
	const script = readFileSync(
		join(REPO_ROOT, "yen-terminal/prepare-engine.sh"),
		"utf8",
	);
	const names = script.match(/brand\.sed" <<'RULES'\n(.*?)\nRULES\n/s)?.[1];
	if (!names) throw new Error("missing name rules in prepare-engine.sh");
	const urls = readFileSync(
		join(REPO_ROOT, "scripts/lib/engine-prep/brand-urls.sed"),
		"utf8",
	);
	if (!urls.trim()) throw new Error("missing URL rules in brand-urls.sed");
	return `${names}\n${urls}`;
}

function brand(bytes: Buffer, rules: string): Buffer {
	const result = spawnSync("sed", ["-e", rules], {
		input: bytes,
		env: { ...process.env, LC_ALL: "C" },
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.status !== 0)
		throw result.error ?? new Error(result.stderr.toString());
	return result.stdout;
}

type CommittedCopy = (host: string) => Buffer | null;

function merge(
	committed: CommittedCopy,
	host: string,
	current: Buffer,
	old: Buffer,
	next: Buffer,
	rules: string,
): Buffer {
	if ([current, old, next].some((b) => b.includes(0) || !isUtf8(b))) {
		if (current.equals(old) || current.equals(next)) return next;
		throw new Error(`${host}: binary conflict`);
	}
	const base = brand(old, rules);
	const incoming = brand(next, rules);
	if (base.equals(incoming) || current.equals(incoming)) return current;
	if (current.equals(base)) return incoming;
	const merged = mergeText(host, current, base, incoming);
	if (merged) return merged;

	// On retry Git can group an applied replacement with an adjacent local insertion.
	const recorded = committed(host);
	if (
		recorded &&
		!recorded.equals(current) &&
		!recorded.includes(0) &&
		isUtf8(recorded) &&
		mergeText(host, recorded, base, incoming)?.equals(current)
	)
		return current;
	throw new Error(`${host}: merge conflict`);
}

function mergeText(
	host: string,
	current: Buffer,
	base: Buffer,
	incoming: Buffer,
): Buffer | null {
	const dir = mkdtempSync(join(tmpdir(), "yen-inherited-"));
	try {
		const files = [current, base, incoming].map((bytes, i) => {
			const file = join(dir, String(i));
			writeFileSync(file, bytes);
			return file;
		});
		const result = spawnSync("git", ["merge-file", "-p", ...files], {
			maxBuffer: 64 * 1024 * 1024,
		});
		if (result.error) throw result.error;
		if (result.status !== 0) {
			if (
				result.status !== null &&
				result.status > 0 &&
				result.status <= 127 &&
				result.stderr.length === 0
			)
				return null;
			const detail = result.stderr.toString().trim();
			throw new Error(`${host}: ${detail || "git merge-file failed"}`);
		}
		return result.stdout;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function checkedBlob(
	blobs: Map<string, Buffer>,
	oid: string,
	host: string,
): Buffer {
	const bytes = blobs.get(oid);
	if (!bytes || gitBlobId(bytes) !== oid)
		throw new Error(`${host}: invalid blob ${oid}`);
	return bytes;
}

type Tree = Map<string, TreeEntry>;

function changedCopies(entries: ManifestEntry[], from: Tree, to: Tree) {
	const copies = entries.filter((e) => e.host.startsWith(`${INHERITED_DIR}/`));
	if (!copies.length) throw new Error("no inherited copies");
	const seen = new Set<string>();
	return copies.flatMap(({ host, path, blob }) => {
		if (normalize(host) !== host || seen.has(host))
			throw new Error(`${host}: unsafe or duplicate copy`);
		seen.add(host);
		const old = from.get(path);
		const next = to.get(path);
		if (!old || old.blob !== blob)
			throw new Error(`${host}: upstream pin mismatch for ${path}`);
		if (!next) throw new Error(`${host}: missing upstream path ${path}`);
		if (!/^100(644|755)$/.test(old.mode) || old.mode !== next.mode)
			throw new Error(`${host}: unsupported upstream file mode change`);
		return next.blob === blob ? [] : [{ host, blob, target: next.blob }];
	});
}

interface Replacement {
	file: string;
	bytes: Buffer;
	current: Buffer;
	mode: number;
}

function replaceCopies(root: string, writes: Replacement[]): void {
	if (!writes.length) return;
	const dir = mkdtempSync(join(root, INHERITED_DIR, ".merge-"));
	try {
		const staged = writes.map(({ file, bytes, mode }, index) => {
			const temp = join(dir, String(index));
			writeFileSync(temp, bytes, { mode: mode & 0o777 });
			return { temp, file };
		});
		for (const { file, current } of writes) {
			if (realpathSync(file) !== file || !readFileSync(file).equals(current))
				throw new Error(`${file}: changed during merge`);
		}
		for (const { temp, file } of staged) renameSync(temp, file);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export function mergeCopies(
	root: string,
	entries: ManifestEntry[],
	from: Tree,
	to: Tree,
	read: (ids: string[]) => Map<string, Buffer>,
	committed: CommittedCopy,
): number {
	const changes = changedCopies(entries, from, to);
	if (!changes.length) return 0;
	const blobs = read(changes.flatMap((c) => [c.blob, c.target]));
	const rules = brandRules();
	const writes: Replacement[] = [];
	const base = realpathSync(root);
	for (const { host, blob, target } of changes) {
		const file = join(base, host);
		const stat = lstatSync(file, { throwIfNoEntry: false });
		if (!stat?.isFile() || stat.nlink !== 1 || realpathSync(file) !== file)
			throw new Error(`${host}: expected a regular file without links`);
		const current = readFileSync(file);
		const bytes = merge(
			committed,
			host,
			current,
			checkedBlob(blobs, blob, host),
			checkedBlob(blobs, target, host),
			rules,
		);
		if (!bytes.equals(current))
			writes.push({ file, bytes, current, mode: stat.mode });
	}
	replaceCopies(base, writes);
	return writes.length;
}
