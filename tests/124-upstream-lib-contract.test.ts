import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const lib = join(import.meta.dir, "../scripts/lib");

/** Run shell text after the 2 libraries that ask the forge; `$1` and on are `args`. */
function forge(script: string, env: Record<string, string> = {}) {
	return spawnSync(
		"/bin/bash",
		[
			"-c",
			`source "$1/upstream.sh"; source "$1/vendor-binary.sh"\n${script}`,
			"forge",
			lib,
		],
		{ encoding: "utf8", env: { ...process.env, ...env } },
	);
}

const PRIVATE = {
	YEN_UPSTREAM_HOST: "git.example.com",
	YEN_UPSTREAM_OWNER: "mitchell",
	YEN_UPSTREAM_REPO: "engine",
};

describe("scripts/lib/upstream.sh", () => {
	test.each([
		["Ghostty on GitHub by default", {}, "github.com", "ghostty-org/ghostty"],
		[
			"the forge the environment names",
			PRIVATE,
			"git.example.com",
			"mitchell/engine",
		],
	])("each address is of %s", (_, env, host, repo) => {
		const r = forge(
			[
				"upstream_web_url",
				"upstream_git_url",
				"upstream_tarball_url DEADBEEF",
				"upstream_compare_url BASE HEAD",
				"upstream_commit_url main",
				"upstream_url_pattern_grep",
				"upstream_url_pattern_regex",
			].join("; echo\n"),
			env,
		);
		expect(r.stdout.split("\n")).toEqual([
			`https://${host}/${repo}`,
			`https://${host}/${repo}.git`,
			`https://${host}/${repo}/archive/DEADBEEF.tar.gz`,
			`https://api.${host}/repos/${repo}/compare/BASE...HEAD`,
			`https://api.${host}/repos/${repo}/commits/main`,
			`${host}/${repo}`,
			`${host.replaceAll(".", "\\.")}/${repo}`,
		]);
	});

	test("a file is read at a full commit and not at a branch", () => {
		const commit = "a".repeat(40);
		const r = forge(
			`forge_github_auth_header() { :; }
curl() { printf '%s\\n' "$@"; }
upstream_file_content ${commit} build.zig.zon || exit 9
upstream_file_content main build.zig.zon`,
			PRIVATE,
		);
		expect(r.status).toBe(1);
		expect(r.stdout).toContain(
			`https://api.git.example.com/repos/mitchell/engine/contents/build.zig.zon?ref=${commit}\n`,
		);
		expect(r.stdout).not.toContain("ref=main");
	});
});

// Another account on the Mac can read the argument list of every process.
test("no GitHub request holds the token in its argument list", () => {
	const token = ["fixture", "token", "value"].join("-");
	const r = forge(
		`exec 3>&1
curl() {
	echo "request" >&3
	while [ $# -gt 0 ]; do
		echo "argument $1" >&3
		if [ "$1" = "--config" ]; then echo "config $(cat "$2")" >&3; fi
		shift
	done
	return 22
}
upstream_file_content ${"a".repeat(40)} build.zig.zon
upstream_verified_commit_sha main
upstream_newest_verified_commit_sha main
vendor_fetch_latest_release_tag owner/tool
vendor_release_published_date owner/tool v1
vendor_release_asset_sha256 owner/tool v1 tool.zip
vendor_resolve_tag_commit owner/tool v1`,
		{ GITHUB_TOKEN: token },
	);
	const lines = r.stdout.split("\n");
	const holds = (kind: string) =>
		lines.filter((l) => l.startsWith(kind) && l.includes(token)).length;
	expect(lines.filter((l) => l === "request")).toHaveLength(7);
	expect(holds("argument ")).toBe(0);
	expect(holds("config ")).toBe(7);
});

// Ghostty merges by rebase, which drops GitHub's signature, so the head of
// main can be unsigned for hours while older commits are signed.
test("the vendor target is the newest signed commit of the branch, or none", () => {
	const target = (...verified: boolean[]) => {
		const r = forge(
			`exec 3>&2
forge_github_auth_header() { :; }
curl() { printf '%s\\n' "$*" >&3; printf '%s' "$BODY"; }
upstream_newest_verified_commit_sha main`,
			{
				BODY: JSON.stringify(
					verified.map((signed, i) => ({
						sha: `${i}`.repeat(40),
						commit: { verification: { verified: signed } },
					})),
				),
			},
		);
		expect(r.stderr).toContain("/repos/ghostty-org/ghostty/commits?sha=main");
		return r.stdout.trim();
	};
	expect(target(false, false, true, true)).toBe("2".repeat(40));
	expect(target(false, false)).toBe("");
});
