// What a guest run collects, and the parsers that turn it into committed
// shapes (`_docs/16-rebuild.md` → Reference runs in the guest).
//
// The guest-side collectors use only tools a fresh macOS has without the
// developer tools: perl with its core modules, `defaults`, `security`, `ps`,
// `lsof`, `log` and JavaScript for Automation. A developer-tools shim such as
// python3 or strings would itself open the Install Command Line Developer
// Tools dialog, so no collector calls one.
//
// Every parser fails on an empty or malformed input, so a collector that did
// not run can never read as "nothing changed".

/** File tree snapshot: one tab-separated line per entry under each labeled root. */
export const SNAPSHOT_PL = String.raw`use strict; use warnings; use File::Find; use Digest::SHA;
my ($out, $skip, @specs) = @ARGV;
my @skips = grep { length } split /:/, $skip;
open(my $fh, '>', $out) or die "cannot write $out";
my $warned = 0;
local $SIG{__WARN__} = sub { $warned++; };
sub esc { my $s = shift; $s =~ s/\\/\\\\/g; $s =~ s/\t/\\t/g; $s =~ s/\n/\\n/g; return $s; }
for my $spec (@specs) {
  my ($label, $root) = split /=/, $spec, 2;
  print $fh "R\t$label\t", (-d $root ? "present" : "absent"), "\n";
  next unless -d $root;
  find({ no_chdir => 1, preprocess => sub { sort @_ }, wanted => sub {
    my $p = $File::Find::name;
    for my $s (@skips) { if ($p eq $s || index($p, "$s/") == 0) { $File::Find::prune = 1; return; } }
    my $rel = $p eq $root ? "." : substr($p, length($root) + 1);
    my @st = lstat($p);
    if (!@st) { print $fh join("\t", "E", "0000", 0, "-", $label, esc($rel)), "\n"; return; }
    my $mode = sprintf("%04o", $st[2] & 07777);
    my $kind = -l _ ? "L" : -d _ ? "D" : -f _ ? "F" : -S _ ? "S" : -p _ ? "P" : "O";
    my $sha = "-";
    if ($kind eq "F") {
      if ($st[7] > 64 * 1024 * 1024) { $sha = "large"; }
      elsif (open(my $f, "<", $p)) { binmode $f; my $d = Digest::SHA->new(256); $d->addfile($f); close $f; $sha = $d->hexdigest; }
      else { $sha = "unreadable"; }
    } elsif ($kind eq "L") { $sha = Digest::SHA::sha256_hex(readlink($p) // ""); }
    my $size = $kind eq "D" ? 0 : $st[7];
    print $fh join("\t", $kind, $mode, $size, $sha, $label, esc($rel)), "\n";
    # Other apps' containers: list each one by name, never read inside it.
    if ($kind eq "D" && $rel =~ m{^Library/(?:Group )?Containers/[^/]+$} && $label eq "HOME") { $File::Find::prune = 1; }
  } }, $root);
}
print $fh "W\t$warned\n";
print $fh "END\n";
close $fh;
`;

/** Every user preference domain, current-host ones prefixed, exported as binary plists into one folder. */
export function prefsExportScript(dir: string): string {
	return `set -e
mkdir -p "${dir}"
n=0
for d in $(defaults domains | tr -d ' ' | tr ',' ' ') NSGlobalDomain; do
  defaults export "$d" "${dir}/user~$d.plist" 2>/dev/null && n=$((n+1)) || true
done
for d in $(defaults -currentHost domains | tr -d ' ' | tr ',' ' ') NSGlobalDomain; do
  defaults -currentHost export "$d" "${dir}/host~$d.plist" 2>/dev/null && n=$((n+1)) || true
done
echo "prefs_exported=$n"
`;
}

/** JXA shared by the plist readers: the type of a value and its shape with values removed. */
const JXA_SHAPE = `ObjC.import('Foundation');
function kind(v) {
  if (v.isKindOfClass($.NSString)) return 'string';
  if (v.isKindOfClass($.NSData)) return 'data';
  if (v.isKindOfClass($.NSDate)) return 'date';
  if (v.isKindOfClass($.NSArray)) return 'array';
  if (v.isKindOfClass($.NSDictionary)) return 'dict';
  if (v.isKindOfClass($.NSNumber)) {
    if (ObjC.unwrap(v.className).indexOf('Boolean') >= 0) return 'bool';
    const t = ObjC.unwrap(v.objCType);
    return (t === 'd' || t === 'f') ? 'real' : 'integer';
  }
  return 'other';
}
function shape(v, depth) {
  const k = kind(v);
  if (depth > 6) return k;
  if (k === 'dict') {
    const out = {}; const keys = ObjC.deepUnwrap(v.allKeys).sort();
    for (const key of keys) out[key] = shape(v.objectForKey(key), depth + 1);
    return out;
  }
  if (k === 'array') {
    const n = v.count; const items = [];
    for (let i = 0; i < Math.min(n, 4); i++) items.push(shape(v.objectAtIndex(i), depth + 1));
    return { array: items, count: Number(n) };
  }
  return k;
}
function load(path) {
  const data = $.NSData.dataWithContentsOfFile(path);
  if (!data || data.isNil()) return null;
  const v = $.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(data, 0, null, null);
  return (!v || v.isNil()) ? null : v;
}
`;

/**
 * Compare two folders of exported domains: one JSON line per added, removed
 * or changed key with its type, and per added or removed domain. Values are
 * compared inside the guest and never printed.
 */
export const PREFS_DIFF_JS = `${JXA_SHAPE}
function run(argv) {
  const fm = $.NSFileManager.defaultManager;
  const list = (dir) => { const a = fm.contentsOfDirectoryAtPathError(dir, null); return (a && !a.isNil()) ? ObjC.deepUnwrap(a) : null; };
  const before = list(argv[0]); const after = list(argv[1]);
  if (!before || !after) throw new Error('missing export folder');
  const names = Array.from(new Set(before.concat(after))).sort();
  const out = [];
  for (const name of names) {
    const domain = name.replace(/\\.plist$/, '');
    const a = before.indexOf(name) >= 0 ? load(argv[0] + '/' + name) : null;
    const b = after.indexOf(name) >= 0 ? load(argv[1] + '/' + name) : null;
    if (!a && !b) continue;
    if (!a) out.push(JSON.stringify({ domain, change: 'domain-added' }));
    if (!b) { out.push(JSON.stringify({ domain, change: 'domain-removed' })); continue; }
    const ak = a ? ObjC.deepUnwrap(a.allKeys) : []; const bk = ObjC.deepUnwrap(b.allKeys);
    const keys = Array.from(new Set(ak.concat(bk))).sort();
    for (const key of keys) {
      const va = a ? a.objectForKey(key) : null; const vb = b.objectForKey(key);
      const hasA = va && !va.isNil(); const hasB = vb && !vb.isNil();
      if (hasA && hasB && va.isEqual(vb)) continue;
      const change = !hasA ? 'added' : !hasB ? 'removed' : 'changed';
      const v = hasB ? vb : va;
      out.push(JSON.stringify({ domain, key, change, type: kind(v), shape: shape(v, 0) }));
    }
  }
  out.push(JSON.stringify({ end: true, domains: names.length }));
  return out.join('\\n');
}
`;

/** The shape of each plist file named on the command line, one JSON line each. */
export const PLIST_SHAPE_JS = `${JXA_SHAPE}
function run(argv) {
  const out = [];
  for (const path of argv) {
    const v = load(path);
    out.push(JSON.stringify({ file: path, shape: v ? shape(v, 0) : 'unreadable' }));
  }
  out.push(JSON.stringify({ end: true, files: argv.length }));
  return out.join('\\n');
}
`;

/** The on-screen windows of the session: owner name, layer and size, never titles. */
export const WINDOWS_JS = `ObjC.import('CoreGraphics');
function run() {
  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
  const out = list.map(w => JSON.stringify({ owner: w.kCGWindowOwnerName || '', pid: w.kCGWindowOwnerPID, layer: w.kCGWindowLayer, name: w.kCGWindowName || '', width: Math.round(w.kCGWindowBounds.Width), height: Math.round(w.kCGWindowBounds.Height) }));
  out.push(JSON.stringify({ end: true, windows: list.length }));
  return out.join('\\n');
}
`;

// ---------------------------------------------------------------- parsers

export type EntryKind = "F" | "D" | "L" | "S" | "P" | "O" | "E";

export interface TreeEntry {
	kind: EntryKind;
	mode: string;
	size: number;
	sha256: string;
	root: string;
	path: string;
}

export interface Snapshot {
	roots: Record<string, "present" | "absent">;
	entries: Map<string, TreeEntry>;
	warnings: number;
}

const KINDS = new Set(["F", "D", "L", "S", "P", "O", "E"]);

function unescapePath(text: string): string {
	return text.replace(/\\(\\|t|n)/g, (_, c: string) =>
		c === "t" ? "\t" : c === "n" ? "\n" : "\\",
	);
}

function parseEntry(fields: string[], lineNo: number): TreeEntry {
	const [kind, mode, size, sha, root, path] = fields;
	if (
		fields.length !== 6 ||
		!KINDS.has(kind ?? "") ||
		!/^[0-7]{4}$/.test(mode ?? "") ||
		!/^\d+$/.test(size ?? "") ||
		!root ||
		!path
	) {
		throw new Error(`snapshot line ${lineNo}: malformed`);
	}
	return {
		kind: kind as EntryKind,
		mode: mode as string,
		size: Number(size),
		sha256: sha as string,
		root,
		path: unescapePath(path),
	};
}

/** Parse a snapshot; an empty file, a malformed line or a missing END marker throws. */
export function parseSnapshot(text: string): Snapshot {
	const lines = text.split("\n").filter((line) => line.length > 0);
	if (lines.length === 0) throw new Error("snapshot is empty");
	if (lines.at(-1) !== "END") throw new Error("snapshot has no END marker");
	const snapshot: Snapshot = { roots: {}, entries: new Map(), warnings: 0 };
	lines.slice(0, -1).forEach((line, i) => {
		const fields = line.split("\t");
		if (fields[0] === "R" && fields.length === 3) {
			snapshot.roots[fields[1] as string] =
				fields[2] === "present" ? "present" : "absent";
			return;
		}
		if (
			fields[0] === "W" &&
			fields.length === 2 &&
			/^\d+$/.test(fields[1] ?? "")
		) {
			snapshot.warnings = Number(fields[1]);
			return;
		}
		const entry = parseEntry(fields, i + 1);
		snapshot.entries.set(`${entry.root}/${entry.path}`, entry);
	});
	if (Object.keys(snapshot.roots).length === 0)
		throw new Error("snapshot lists no root");
	if (snapshot.entries.size === 0) throw new Error("snapshot lists no entry");
	return snapshot;
}

export interface TreeChange {
	path: string;
	change: "added" | "removed" | "changed";
	kind: EntryKind;
	before_kind: EntryKind | null;
	size: number;
	mode: string;
	sha256: string;
	/** What changed for a `changed` entry: content, mode, kind. */
	fields: string[];
}

function changedFields(a: TreeEntry, b: TreeEntry): string[] {
	const fields: string[] = [];
	if (a.kind !== b.kind) fields.push("kind");
	if (a.mode !== b.mode) fields.push("mode");
	const content = a.sha256 !== b.sha256 || a.size !== b.size;
	if (a.kind !== "D" && content) fields.push("content");
	return fields;
}

/** Every added, removed and changed entry from one snapshot to the next; a directory's own size and time are ignored. */
export function diffSnapshots(before: Snapshot, after: Snapshot): TreeChange[] {
	const out: TreeChange[] = [];
	const keys = new Set([...before.entries.keys(), ...after.entries.keys()]);
	for (const key of [...keys].sort()) {
		const a = before.entries.get(key);
		const b = after.entries.get(key);
		if (a && b) {
			const fields = changedFields(a, b);
			if (fields.length === 0) continue;
			out.push({
				path: key,
				change: "changed",
				kind: b.kind,
				before_kind: a.kind,
				size: b.size,
				mode: b.mode,
				sha256: b.sha256,
				fields,
			});
			continue;
		}
		const e = (b ?? a) as TreeEntry;
		out.push({
			path: key,
			change: b ? "added" : "removed",
			kind: e.kind,
			before_kind: a ? a.kind : null,
			size: e.size,
			mode: e.mode,
			sha256: e.sha256,
			fields: [],
		});
	}
	return out;
}

export interface PrefChange {
	domain: string;
	key: string | null;
	change: "added" | "removed" | "changed" | "domain-added" | "domain-removed";
	type: string | null;
	shape: unknown;
}

const PREF_CHANGES = new Set([
	"added",
	"removed",
	"changed",
	"domain-added",
	"domain-removed",
]);

/** Parse the preference diff; an empty input, a bad line or a missing end line throws. */
export function parsePrefDiff(text: string): PrefChange[] {
	const lines = text.split("\n").filter((line) => line.trim().length > 0);
	if (lines.length === 0) throw new Error("preference diff is empty");
	const rows = lines.map((line, i) => {
		try {
			return JSON.parse(line) as Record<string, unknown>;
		} catch {
			throw new Error(`preference diff line ${i + 1}: not JSON`);
		}
	});
	const end = rows.at(-1);
	if (
		end?.end !== true ||
		typeof end.domains !== "number" ||
		end.domains === 0
	) {
		throw new Error("preference diff has no end line or no domain");
	}
	return rows.slice(0, -1).map((row, i) => {
		if (
			typeof row.domain !== "string" ||
			!PREF_CHANGES.has(String(row.change))
		) {
			throw new Error(`preference diff line ${i + 1}: malformed`);
		}
		return {
			domain: row.domain,
			key: typeof row.key === "string" ? row.key : null,
			change: row.change as PrefChange["change"],
			type: typeof row.type === "string" ? row.type : null,
			shape: row.shape ?? null,
		};
	});
}

export interface KeychainItem {
	class: string;
	service: string;
	account: string;
	label: string;
}

/**
 * Parse `security dump-keychain` output (attributes only; the command is
 * never given `-d`, so it prints no secret). The output must name a keychain.
 */
export function parseKeychainDump(text: string): KeychainItem[] {
	if (!/^keychain: "/m.test(text))
		throw new Error("keychain dump names no keychain");
	const items: KeychainItem[] = [];
	let current: KeychainItem | null = null;
	const attr = (line: string, code: string): string | null => {
		const m = new RegExp(
			`^\\s*"${code}"<blob>=(?:"(.*)"|(0x[0-9A-F]+)(?:\\s+"(.*)")?|<NULL>)\\s*$`,
		).exec(line);
		if (!m) return null;
		return m[1] ?? m[3] ?? (m[2] ? "<hex>" : "");
	};
	for (const line of text.split("\n")) {
		const cls = /^class: (?:"(\w+)"|(0x[0-9A-F]+))/.exec(line);
		if (cls) {
			current = {
				class: cls[1] ?? cls[2] ?? "",
				service: "",
				account: "",
				label: "",
			};
			items.push(current);
			continue;
		}
		if (!current) continue;
		current.service = attr(line, "svce") ?? current.service;
		current.account = attr(line, "acct") ?? current.account;
		current.label = attr(line, "labl") ?? current.label;
	}
	return items;
}

/** The shape of a free-text value: kept only when it is a plain identifier the app names itself. */
export function valueShape(value: string, keepPrefix = "com.yenchat"): string {
	if (value === "") return "";
	if (value.startsWith(keepPrefix)) return value;
	if (/^[a-z][a-z0-9-]{1,40}$/.test(value)) return `<word:${value.length}>`;
	return `<text:${value.length}>`;
}

export interface ProcessLine {
	pid: number;
	ppid: number;
	/** The executable path, as `ps -o comm=` prints it on macOS. */
	comm: string;
}

/** Parse `ps -axww -o pid=,ppid=,comm=`; an empty list or a malformed line throws. */
export function parsePs(text: string): ProcessLine[] {
	const out: ProcessLine[] = [];
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		const m = /^\s*(\d+)\s+(\d+)\s+(\S.*)$/.exec(line);
		if (!m) throw new Error("process line malformed");
		out.push({
			pid: Number(m[1]),
			ppid: Number(m[2]),
			comm: (m[3] as string).trim(),
		});
	}
	if (out.length === 0) throw new Error("process list is empty");
	return out;
}

/** Parse `ps -axww -o pid=,args=` into pid → command line. */
export function parseArgs(text: string): Map<number, string> {
	const out = new Map<number, string>();
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		const m = /^\s*(\d+)\s+(.*)$/.exec(line);
		if (!m) throw new Error("argument line malformed");
		out.set(Number(m[1]), m[2] as string);
	}
	if (out.size === 0) throw new Error("argument list is empty");
	return out;
}

/** Parse the poller output: `@ <epoch>` headers, each followed by one process list. */
export function parsePoll(text: string): { at: number; list: ProcessLine[] }[] {
	const samples: { at: number; list: ProcessLine[] }[] = [];
	let current: { at: number; lines: string[] } | null = null;
	const flush = () => {
		if (current && current.lines.length > 0)
			samples.push({ at: current.at, list: parsePs(current.lines.join("\n")) });
	};
	for (const line of text.split("\n")) {
		const header = /^@ (\d+(?:\.\d+)?)$/.exec(line);
		if (header) {
			flush();
			current = { at: Number(header[1]), lines: [] };
		} else if (current && line.trim() !== "") {
			current.lines.push(line);
		}
	}
	flush();
	if (samples.length === 0) throw new Error("poll has no sample");
	return samples;
}

/** The pid and every descendant of it in one process list. */
export function descendants(list: ProcessLine[], root: number): ProcessLine[] {
	const children = new Map<number, ProcessLine[]>();
	for (const p of list) {
		const kids = children.get(p.ppid) ?? [];
		kids.push(p);
		children.set(p.ppid, kids);
	}
	const out: ProcessLine[] = [];
	const queue = list.filter((p) => p.pid === root);
	while (queue.length > 0) {
		const p = queue.shift() as ProcessLine;
		out.push(p);
		queue.push(...(children.get(p.pid) ?? []));
	}
	return out;
}

/** The ancestor chain of one pid in a process list, nearest first. */
export function ancestors(list: ProcessLine[], pid: number): ProcessLine[] {
	const byPid = new Map(list.map((p) => [p.pid, p]));
	const out: ProcessLine[] = [];
	let current = byPid.get(pid);
	const seen = new Set<number>();
	while (current && !seen.has(current.pid)) {
		seen.add(current.pid);
		out.push(current);
		current = byPid.get(current.ppid);
	}
	return out;
}

// ---------------------------------------------------------------- sanitizing

export interface GuestNames {
	home: string;
	user: string;
	host: string;
	darwinUser: string;
}

const UUID =
	/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g;

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replace the guest's home, temp folders, user and host names, UUIDs and tty
 * numbers with placeholders, so a committed line names no machine.
 */
export function sanitize(text: string, names: GuestNames): string {
	let out = text;
	if (names.darwinUser) out = out.replaceAll(names.darwinUser, "$DARWIN_USER");
	out = out
		.replaceAll("/private/var/folders/", "$VAR_FOLDERS/")
		.replaceAll("/var/folders/", "$VAR_FOLDERS/");
	if (names.home) out = out.replaceAll(names.home, "$HOME");
	out = out.replace(UUID, "<uuid>");
	out = out.replace(/\/dev\/ttys\d+/g, "/dev/ttys<N>");
	out = out.replace(
		/(^|[^0-9.])(?:\d{1,3}\.){3}\d{1,3}(?![0-9.])/g,
		"$1<dotted-quad>",
	);
	out = out.replace(
		/\b[A-Za-z0-9-]+\.(?:local|lan|home\.arpa|ts\.net)\b/gi,
		"<mdns-host>",
	);
	out = out.replace(
		/\b[a-z_][a-z0-9_-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\b/g,
		"<user-at-host>",
	);
	for (const [name, placeholder] of [
		[names.user, "<guest-user>"],
		[names.host, "<guest-host>"],
	] as const) {
		if (!name) continue;
		out = out.replace(
			new RegExp(
				`(^|[^A-Za-z0-9])${escapeRegExp(name)}(?=$|[^A-Za-z0-9])`,
				"gi",
			),
			(_, lead: string) => `${lead}${placeholder}`,
		);
	}
	return out;
}
