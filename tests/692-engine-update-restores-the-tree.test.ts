// `10-update-ghostty.sh` moves the engine mirror aside, unpacks a new one and
// checks it. Whatever stops the run before that check passes, the mirror that
// was there comes back whole. The network is a stub `curl`, and the engine
// preparation and the branding check are stubs.

import {
	afterAll,
	beforeAll,
	beforeEach,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Each case runs the whole script.
setDefaultTimeout(100_000);

const repoRoot = join(import.meta.dir, "..");
const COMMIT = "c".repeat(40);
const BUILD_ZIG = "// upstream build\n";
const OLD_BASELINE = `upstream_commit=${"b".repeat(40)}\nupstream_version=main\n`;
const TOKEN = "a-secret-token";
let dir = "";
const at = (path: string) => join(dir, path);
const put = (path: string, text: string, mode = 0o644) => {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text, { mode });
};

beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-engine-update-")));
	cpSync(join(repoRoot, "scripts"), at("scripts"), { recursive: true });
	mkdirSync(at("tmp"));
	put(`archive/ghostty-${COMMIT}/build.zig`, BUILD_ZIG);
	const packed = spawnSync(
		"tar",
		["-czf", at("engine.tar.gz"), "-C", at("archive"), `ghostty-${COMMIT}`],
		{ encoding: "utf8" },
	);
	expect(packed.status, packed.stderr).toBe(0);
	put(
		"bin/curl",
		`#!/bin/bash
out="" fail=0
echo "$*" >> '${at("tmp/arguments")}'
while [ $# -gt 0 ]; do
	case "$1" in
		-o) out="$2"; shift ;;
		-*f*) case "$1" in --*) ;; *) fail=1 ;; esac ;;
	esac
	shift
done
if [ -n "$out" ]; then
	if [ "$ARCHIVE" = absent ]; then
		[ "$fail" = 1 ] && exit 22
		echo "404: Not Found" > "$out"
	else
		cp "${at("engine.tar.gz")}" "$out"
	fi
else
	echo '{"sha": "${COMMIT}", "commit": {"verification": {"verified": true}}}'
	[ "$fail" = 1 ] || echo "$API"
fi
`,
		0o755,
	);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
	rmSync(at("yen-terminal"), { recursive: true, force: true });
	rmSync(at("tmp/audit.log"), { force: true });
	put("yen-terminal/ghostty/previous", "previous\n");
	put("yen-terminal/overlays/build.zig", BUILD_ZIG);
	put("yen-terminal/.ghostty-baseline", OLD_BASELINE);
	const pin = createHash("sha256").update(BUILD_ZIG).digest("hex");
	put("yen-terminal/.overlay-upstream-pairs.txt", `build.zig\t${pin}\n`);
	put("yen-terminal/prepare-engine.sh", "touch ghostty/prepared\n");
	put("scripts/04-verify-branding.sh", "exit 0\n");
});

function update(env: Record<string, string> = {}) {
	const r = spawnSync(
		"/bin/bash",
		[at("scripts/10-update-ghostty.sh"), COMMIT],
		{
			encoding: "utf8",
			env: {
				...process.env,
				API: "200",
				ARCHIVE: "present",
				GITHUB_TOKEN: TOKEN,
				PATH: `${at("bin")}:${process.env.PATH}`,
				TMPDIR: at("tmp"),
				YEN_VENDOR_INTEGRITY_AUDIT_LOG: at("tmp/audit.log"),
				...env,
			},
		},
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const tree = () => readdirSync(at("yen-terminal/ghostty")).sort();

test("an update that passes keeps the new tree and records it", () => {
	const r = update();
	expect(r.status, r.out).toBe(0);
	expect(tree()).toEqual(["AGENTS.md", "build.zig", "prepared"]);
	expect(existsSync(at("yen-terminal/ghostty.backup"))).toBe(false);
	expect(readFileSync(at("yen-terminal/.ghostty-baseline"), "utf8")).toContain(
		`upstream_commit=${COMMIT}\n`,
	);
	expect(r.out).toContain("RAN|structural-diff|overlay_pairs=1\n");
	// Other accounts on the Mac can read an argument list.
	const requests = readFileSync(at("tmp/arguments"), "utf8");
	expect(requests).toContain("--config ");
	expect(requests).not.toContain(TOKEN);
});

const STOPS: [string, () => Record<string, string>][] = [
	["the archive is absent", () => ({ ARCHIVE: "absent" })],
	[
		"the engine file YEN replaces changed",
		() => {
			put("yen-terminal/.overlay-upstream-pairs.txt", `build.zig\t${"0"}\n`);
			return {};
		},
	],
	[
		"YEN's own engine files are missing",
		() => {
			rmSync(at("yen-terminal/overlays"), { recursive: true });
			return {};
		},
	],
	[
		"the engine preparation fails",
		() => {
			put("yen-terminal/prepare-engine.sh", "exit 1\n");
			return {};
		},
	],
	[
		"the engine preparation is missing",
		() => {
			rmSync(at("yen-terminal/prepare-engine.sh"));
			return {};
		},
	],
	[
		"the run is terminated",
		() => {
			put("yen-terminal/prepare-engine.sh", 'kill -TERM "$PPID"\nsleep 1\n');
			return {};
		},
	],
	[
		"the branding check fails",
		() => {
			put("scripts/04-verify-branding.sh", "exit 1\n");
			return {};
		},
	],
	[
		"the baseline cannot be written",
		() => {
			rmSync(at("yen-terminal/.ghostty-baseline"));
			mkdirSync(at("yen-terminal/.ghostty-baseline/held"), { recursive: true });
			return {};
		},
	],
];
test.each(STOPS)("the previous tree comes back when %s", (_, arrange) => {
	const r = update(arrange());
	expect(r.status, r.out).not.toBe(0);
	expect(tree(), r.out).toEqual(["previous"]);
	expect(existsSync(at("yen-terminal/ghostty.backup"))).toBe(false);
});

test("a refused request leaves the tree and an older backup as they were", () => {
	put("yen-terminal/ghostty.backup/older", "older\n");
	const r = update({ API: "500" });
	expect(r.status).not.toBe(0);
	expect(tree()).toEqual(["previous"]);
	expect(existsSync(at("yen-terminal/ghostty.backup/older"))).toBe(true);
});

test("an absent archive is not pinned as the source of the commit", () => {
	const r = update({ ARCHIVE: "absent" });
	expect(r.out).toContain("Download failed");
	expect(existsSync(at("tmp/audit.log"))).toBe(false);
});
