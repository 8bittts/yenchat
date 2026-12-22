import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = process.cwd();
const libPath = join(repoRoot, "scripts/lib/upstream.sh");

type ProbeResult = {
	host: string;
	owner: string;
	repo: string;
	web: string;
	git: string;
	tarball: string;
	compare: string;
	commit: string;
	grepPattern: string;
	regexPattern: string;
};

function probe(env: Record<string, string> = {}): ProbeResult {
	const script = `
set -euo pipefail
source "${libPath}"
printf 'host=%s\\n' "$UPSTREAM_HOST"
printf 'owner=%s\\n' "$UPSTREAM_OWNER"
printf 'repo=%s\\n' "$UPSTREAM_REPO"
printf 'web=%s\\n' "$(upstream_web_url)"
printf 'git=%s\\n' "$(upstream_git_url)"
printf 'tarball=%s\\n' "$(upstream_tarball_url DEADBEEF)"
printf 'compare=%s\\n' "$(upstream_compare_url BASE HEAD)"
printf 'commit=%s\\n' "$(upstream_commit_url main)"
printf 'grepPattern=%s\\n' "$(upstream_url_pattern_grep)"
printf 'regexPattern=%s\\n' "$(upstream_url_pattern_regex)"
`;
	const proc = spawnSync("bash", ["-c", script], {
		cwd: repoRoot,
		env: { ...process.env, ...env },
		encoding: "utf8",
	});
	if (proc.status !== 0) {
		throw new Error(
			`probe failed (status=${proc.status}): ${proc.stderr || proc.stdout}`,
		);
	}
	const out: Record<string, string> = {};
	for (const line of proc.stdout.split("\n")) {
		const idx = line.indexOf("=");
		if (idx === -1) continue;
		out[line.slice(0, idx)] = line.slice(idx + 1);
	}
	return out as unknown as ProbeResult;
}

describe("scripts/lib/upstream.sh contract", () => {
	test("default values match the current upstream pin (github.com/ghostty-org/ghostty)", () => {
		const r = probe();
		expect(r.host).toBe("github.com");
		expect(r.owner).toBe("ghostty-org");
		expect(r.repo).toBe("ghostty");
		expect(r.web).toBe("https://github.com/ghostty-org/ghostty");
		expect(r.git).toBe("https://github.com/ghostty-org/ghostty.git");
		expect(r.grepPattern).toBe("github.com/ghostty-org/ghostty");
		expect(r.regexPattern).toBe("github\\.com/ghostty-org/ghostty");
	});

	test("github forge adapter produces the exact URL shapes vendor scripts depend on", () => {
		const r = probe();
		expect(r.tarball).toBe(
			"https://github.com/ghostty-org/ghostty/archive/DEADBEEF.tar.gz",
		);
		expect(r.compare).toBe(
			"https://api.github.com/repos/ghostty-org/ghostty/compare/BASE...HEAD",
		);
		expect(r.commit).toBe(
			"https://api.github.com/repos/ghostty-org/ghostty/commits/main",
		);
	});

	test("YEN_UPSTREAM_* env vars override defaults end-to-end", () => {
		const r = probe({
			YEN_UPSTREAM_HOST: "git.example.com",
			YEN_UPSTREAM_OWNER: "mitchell",
			YEN_UPSTREAM_REPO: "ghostty",
		});
		expect(r.host).toBe("git.example.com");
		expect(r.owner).toBe("mitchell");
		expect(r.web).toBe("https://git.example.com/mitchell/ghostty");
		expect(r.tarball).toBe(
			"https://git.example.com/mitchell/ghostty/archive/DEADBEEF.tar.gz",
		);
		expect(r.compare).toBe(
			"https://api.git.example.com/repos/mitchell/ghostty/compare/BASE...HEAD",
		);
		expect(r.regexPattern).toBe("git\\.example\\.com/mitchell/ghostty");
	});
});

test("file reads use the configured forge and require an immutable commit", () => {
	const result = spawnSync(
		"/bin/bash",
		[
			"-c",
			`
source "$1"
forge_github_auth_header() { :; }
curl() { printf '%s\\n' "$@"; }
upstream_file_content aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa build.zig.zon
upstream_file_content main build.zig.zon
`,
			"fixture",
			libPath,
		],
		{
			encoding: "utf8",
			env: {
				...process.env,
				YEN_UPSTREAM_HOST: "git.example.com",
				YEN_UPSTREAM_OWNER: "owner",
				YEN_UPSTREAM_REPO: "engine",
			},
		},
	);
	expect(result.status).toBe(1);
	expect(result.stdout).toContain(
		"https://api.git.example.com/repos/owner/engine/contents/build.zig.zon?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
	);
	expect(result.stdout).toContain("Accept: application/vnd.github.raw+json");
	expect(result.stdout).not.toContain("ref=main");
});

// Another account on the Mac can read the argument list of every process.
test("no GitHub request holds the token in its argument list", () => {
	const vendorPath = join(import.meta.dir, "../scripts/lib/vendor-binary.sh");
	const token = ["fixture", "token", "value"].join("-");
	const result = spawnSync(
		"/bin/bash",
		[
			"-c",
			`
source "$1"
source "$2"
exec 3>&1
curl() {
	echo "request" >&3
	while [ $# -gt 0 ]; do
		echo "argument $1" >&3
		if [ "$1" = "--config" ]; then echo "config $(cat "$2")" >&3; fi
		shift
	done
	return 22
}
sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
upstream_file_content "$sha" build.zig.zon
upstream_verified_commit_sha main
upstream_newest_verified_commit_sha main
vendor_fetch_latest_release_tag owner/tool
vendor_release_published_date owner/tool v1
vendor_release_asset_sha256 owner/tool v1 tool.zip
vendor_resolve_tag_commit owner/tool v1
`,
			"fixture",
			libPath,
			vendorPath,
		],
		{ encoding: "utf8", env: { ...process.env, GITHUB_TOKEN: token } },
	);
	const lines = result.stdout.split("\n");
	const holds = (kind: string) =>
		lines.filter((l) => l.startsWith(kind) && l.includes(token)).length;
	expect(lines.filter((l) => l === "request")).toHaveLength(7);
	expect(holds("argument ")).toBe(0);
	expect(holds("config ")).toBe(7);
});

// Ghostty maintainers rebase-merge pull requests, and a rebase merge drops
// GitHub's signature, so main's head can be unsigned for hours while older
// commits on the same branch are signed. The vendor gate must take the newest
// signed commit on the branch, and must still fail closed when none is signed.
function newestSigned(commits: Array<{ sha: string; verified: boolean }>) {
	const body = JSON.stringify(
		commits.map((c) => ({
			sha: c.sha,
			commit: { verification: { verified: c.verified } },
		})),
	);
	return spawnSync(
		"/bin/bash",
		[
			"-c",
			`
source "$1"
exec 3>&2
forge_github_auth_header() { :; }
curl() { printf '%s\\n' "$*" >&3; printf '%s' "$BODY"; }
upstream_newest_verified_commit_sha main
`,
			"fixture",
			libPath,
		],
		{ encoding: "utf8", env: { ...process.env, BODY: body } },
	);
}

test("the newest signed commit on a branch is the vendor target", () => {
	const head = "1".repeat(40);
	const middle = "2".repeat(40);
	const signed = "3".repeat(40);
	const older = "4".repeat(40);
	const r = newestSigned([
		{ sha: head, verified: false },
		{ sha: middle, verified: false },
		{ sha: signed, verified: true },
		{ sha: older, verified: true },
	]);
	expect(r.status).toBe(0);
	expect(r.stdout.trim()).toBe(signed);
	// It lists the branch's own history, newest first, not one commit.
	expect(r.stderr).toContain("/repos/ghostty-org/ghostty/commits?sha=main");
});

test("no signed commit on the branch resolves to nothing", () => {
	const r = newestSigned([
		{ sha: "1".repeat(40), verified: false },
		{ sha: "2".repeat(40), verified: false },
	]);
	expect(r.stdout.trim()).toBe("");
});

test("the vendor gate resolves the newest signed Ghostty commit", () => {
	const gate = readFileSync(join(repoRoot, "scripts/14-vendor.sh"), "utf8");
	expect(gate).toContain("upstream_newest_verified_commit_sha main");
	expect(gate).not.toContain("upstream_verified_commit_sha main");
});
