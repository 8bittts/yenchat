import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	collectPrerenderArtifacts,
	extractInlineScriptHashes,
	hashInlineScript,
	renderHashManifest,
	requireReleaseFiles,
} from "../scripts/44-build-web-csp";
import { computeWebBuildId } from "../scripts/lib/web-build-id";

const REPO = join(import.meta.dir, "..");
const OWNER_HASH = "a".repeat(64);

function withServerOutput(
	files: readonly string[],
	check: (serverOutput: string) => void,
): void {
	const root = mkdtempSync(join(tmpdir(), "yen-csp-artifacts-"));
	try {
		mkdirSync(join(root, "app"), { recursive: true });
		for (const file of files) {
			mkdirSync(join(root, file, ".."), { recursive: true });
			writeFileSync(join(root, file), "", "utf8");
		}
		check(root);
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
}

function artifactNames(
	serverOutput: string,
	suffix: ".body" | ".html",
): string[] {
	return [...collectPrerenderArtifacts(serverOutput, suffix).keys()].sort();
}

function vercelConfig() {
	return JSON.parse(readFileSync(join(REPO, "vercel.json"), "utf8")) as {
		buildCommand: string;
		ignoreCommand: string;
		installCommand: string;
	};
}

describe("static CSP prerender build", () => {
	/*
	 * .vercelignore keeps scripts out of the upload except the ones the install
	 * and the build run, so a script missing from its allowlist stops the
	 * production build with "Module not found". Git reads the same pattern
	 * syntax, so it decides here which files stay out.
	 */
	test("every script the Vercel install and build run survives .vercelignore", () => {
		const read = (path: string) => readFileSync(join(REPO, path), "utf8");
		const { scripts } = JSON.parse(read("package.json")) as {
			scripts: Record<string, string>;
		};
		const { installCommand, buildCommand } = vercelConfig();
		const needed = new Set<string>(["next.config.ts"]);
		const visited = new Set<string>();
		const follow = (command: string) => {
			for (const [script] of command.matchAll(/scripts\/[\w./-]+\.[cm]?[jt]s/g))
				needed.add(script);
			for (const [, name = ""] of command.matchAll(/bun run ([\w:.-]+)/g))
				if (!visited.has(name)) {
					visited.add(name);
					follow(scripts[name] ?? "");
				}
		};
		for (const command of [
			installCommand,
			buildCommand,
			scripts.preinstall,
			scripts.install,
			scripts.postinstall,
			scripts.prepare,
			scripts.build,
		])
			follow(command ?? "");
		// A set visits what is added while the loop runs, so imports of imports count.
		for (const file of needed)
			for (const [, path = ""] of read(file).matchAll(/from "(\.\.?\/[^"]+)"/g))
				needed.add(`${join(file, "..", path)}.ts`);
		for (const known of [
			"scripts/run-pinned-bun.cjs",
			"scripts/setup-hooks.ts",
			"scripts/44-build-web-csp.ts",
			"scripts/lib/web-build-id.ts",
		])
			expect([...needed]).toContain(known);

		const upload = mkdtempSync(join(tmpdir(), "yen-vercelignore-"));
		try {
			writeFileSync(join(upload, ".gitignore"), read(".vercelignore"));
			const git = (args: string[], input = "") =>
				spawnSync("git", args, { cwd: upload, encoding: "utf8", input });
			expect(git(["init", "-q"]).status).toBe(0);
			const ignored = (paths: Iterable<string>) =>
				git(["check-ignore", "--stdin"], [...paths].join("\n"))
					.stdout.split("\n")
					.filter(Boolean);
			expect(ignored(["scripts/03-verify-components.sh"])).toHaveLength(1);
			expect(ignored(needed)).toEqual([]);
		} finally {
			rmSync(upload, { force: true, recursive: true });
		}
	});

	/*
	 * Matching the whole message let the literal string "[deploy]" in a commit
	 * body start a production build. This runs the configured command the way
	 * Vercel does, outside the repository.
	 */
	test("only a [deploy] marker in the commit subject starts a Vercel build", () => {
		for (const [message, decision] of [
			["feat: ship the thing [deploy]", "build"],
			["chore: update packages", "skip"],
			["chore: update packages\n\nReverts the [deploy] marker.\n", "skip"],
			["", "skip"],
		] as const) {
			const run = spawnSync("/bin/sh", ["-c", vercelConfig().ignoreCommand], {
				cwd: tmpdir(),
				env: { ...process.env, VERCEL_GIT_COMMIT_MESSAGE: message },
			});
			// Vercel ignores the build on exit 0 and builds on any other status.
			expect(run.status === 0 ? "skip" : "build", message).toBe(decision);
		}
	});

	test("a production build needs the checksum of the release that the site offers", () => {
		const root = mkdtempSync(join(tmpdir(), "yen-release-files-"));
		const stable = join(root, "public/stable");
		mkdirSync(stable, { recursive: true });
		writeFileSync(join(stable, "version.json"), '{"version":"2.001"}');
		writeFileSync(join(stable, "yen-2000.dmg.sha256"), OWNER_HASH);
		try {
			expect(() => requireReleaseFiles(root, "production")).toThrow(
				"public/stable/yen-2001.dmg.sha256",
			);
			requireReleaseFiles(root, "preview");
			requireReleaseFiles(root, undefined);
			// A pulled env file names production too, and only a local checkout has one.
			writeFileSync(join(root, ".env.local"), "VERCEL_ENV=production");
			requireReleaseFiles(root, "production");
			rmSync(join(root, ".env.local"));
			writeFileSync(join(stable, "yen-2001.dmg.sha256"), OWNER_HASH);
			requireReleaseFiles(root, "production");
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	});

	test("extracts exact inline bodies while ignoring external-only scripts", () => {
		const first = "globalThis.first = true;";
		const second = '{"@context":"https://schema.org"}';
		const html = `<script src="/external.js"></script><script>${first}</script><script type="application/ld+json">${second}</script>`;
		expect(extractInlineScriptHashes(html)).toEqual(
			[hashInlineScript(first), hashInlineScript(second)].sort(),
		);
	});

	/* A Vercel build sets a build adapter, which moves the output to route-cache. */
	test.each([
		[
			"server/app",
			[
				"app/index.html",
				"app/blog/skills.html",
				"app/robots.txt.body",
				"app/page.js",
			],
		],
		[
			"route-cache",
			[
				`route-cache/APP_PAGE/${OWNER_HASH}/$/index.html`,
				`route-cache/APP_PAGE/${"b".repeat(64)}/$/blog/skills.html`,
				`route-cache/APP_PAGE/${OWNER_HASH}/$/index.rsc`,
				`route-cache/APP_ROUTE/${"c".repeat(64)}/$/robots.txt.body`,
				"app/page.js",
			],
		],
	])("reads the prerendered pages from the %s layout", (_layout, files) => {
		withServerOutput(files, (serverOutput) => {
			expect(artifactNames(serverOutput, ".html")).toEqual([
				"blog/skills",
				"index",
			]);
			expect(artifactNames(serverOutput, ".body")).toEqual(["robots.txt"]);
		});
	});

	test("rejects mixed, unknown, and duplicate route-cache artifacts", () => {
		withServerOutput(
			["app/index.html", `route-cache/APP_PAGE/${OWNER_HASH}/$/index.html`],
			(serverOutput) => {
				expect(() => collectPrerenderArtifacts(serverOutput, ".html")).toThrow(
					"artifacts in both server/app and route-cache",
				);
			},
		);
		withServerOutput(
			[`route-cache/PAGES/${OWNER_HASH}/$/index.html`],
			(serverOutput) => {
				expect(() => collectPrerenderArtifacts(serverOutput, ".html")).toThrow(
					"unexpected route-cache artifact",
				);
			},
		);
		withServerOutput(
			[
				`route-cache/APP_PAGE/${OWNER_HASH}/$/index.html`,
				`route-cache/APP_PAGE/${"b".repeat(64)}/$/index.html`,
			],
			(serverOutput) => {
				expect(() => collectPrerenderArtifacts(serverOutput, ".html")).toThrow(
					"duplicate prerendered index",
				);
			},
		);
	});

	test("generated source rejects case-insensitive route collisions", () => {
		expect(() =>
			renderHashManifest({
				dynamicRoot: [],
				errors: [],
				routes: { "/Example": [], "/example": [] },
			}),
		).toThrow("case-insensitive static route collision");
	});

	test("content build ID excludes the generated hash manifest cycle", () => {
		const root = mkdtempSync(join(tmpdir(), "yen-web-build-id-"));
		try {
			for (const directory of [
				"app",
				"components",
				"lib/csp",
				"public/stable",
			]) {
				mkdirSync(join(root, directory), { recursive: true });
			}
			for (const file of [
				"bun.lock",
				"next.config.ts",
				"package.json",
				"postcss.config.mjs",
				"proxy.ts",
				"public/stable/version.json",
				"tsconfig.json",
			]) {
				writeFileSync(join(root, file), `${file}\n`, "utf8");
			}
			writeFileSync(join(root, "app/page.tsx"), "first\n", "utf8");
			const generatedPath = join(
				root,
				"lib/csp/generated-inline-script-hashes.ts",
			);
			writeFileSync(generatedPath, "manifest one\n", "utf8");
			const first = computeWebBuildId(root);

			writeFileSync(generatedPath, "manifest two\n", "utf8");
			expect(computeWebBuildId(root)).toBe(first);

			writeFileSync(join(root, "app/page.tsx"), "second\n", "utf8");
			expect(computeWebBuildId(root)).not.toBe(first);

			writeFileSync(join(root, "app/page.tsx"), "first\n", "utf8");
			writeFileSync(
				join(root, "public/stable/version.json"),
				"version two\n",
				"utf8",
			);
			expect(computeWebBuildId(root)).not.toBe(first);
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	});
});
