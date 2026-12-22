import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// The tab sidebar runs git on its own in whatever folder a pane is in, so a
// `cd` into a repository from someone else must not start a command that the
// repository's own configuration names. git runs such commands during
// `git status`. This test compiles the sidebar's resolver with its git client
// and points it at real repositories that each try one way in.

const root = join(import.meta.dir, "..");
const features = join(root, "yen-terminal/overlays/macos/Sources/Features");
const work = realpathSync(mkdtempSync(join(tmpdir(), "yen-507-")));
const binary = join(work, "sidebar-git");
afterAll(() => rmSync(work, { recursive: true, force: true }));

const environment: NodeJS.ProcessEnv = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
};

function git(directory: string, ...args: string[]): string {
	const identity = ["user.name=yen", "user.email=yen@example.invalid"];
	const ran = spawnSync(
		"/usr/bin/git",
		[...identity.flatMap((value) => ["-c", value]), "-C", directory, ...args],
		{ encoding: "utf8", env: environment },
	);
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.trim();
}

/** A repository on `main` whose one tracked file must be read again by `git status`. */
function repository(name: string): string {
	const directory = join(work, name);
	mkdirSync(directory);
	git(directory, "init", "-q", "-b", "main");
	writeFileSync(join(directory, "file"), "one\n");
	git(directory, "add", ".");
	git(directory, "commit", "-q", "-m", "first");
	writeFileSync(join(directory, "file"), "two\n");
	return directory;
}

const marker = (directory: string) => `${directory}.ran`;
const plant = (directory: string) => `/usr/bin/touch '${marker(directory)}'`;

/**
 * What the sidebar shows for a folder, or "nil". `then` is a shell command that
 * runs between two reads of one process, and adds the second answer.
 */
function summary(directory: string, globalConfig?: string, then?: string) {
	const ran = spawnSync(binary, then ? [directory, then] : [directory], {
		encoding: "utf8",
		env: globalConfig
			? { ...environment, GIT_CONFIG_GLOBAL: globalConfig }
			: environment,
		timeout: 30_000,
	});
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.trim();
}

/** A global configuration whose filter `mine` is the user's own, as Git LFS installs one. */
function userFilter(directory: string): string {
	const path = `${directory}.global`;
	writeFileSync(
		path,
		`[filter "mine"]\n\tclean = "/usr/bin/touch '${directory}.mine';cat"\n`,
	);
	writeFileSync(join(directory, ".git/info/attributes"), "file filter=mine\n");
	return path;
}

beforeAll(() => {
	const cache = readFileSync(
		join(features, "TabSidebar/TabSidebarGitContextCache.swift"),
		"utf8",
	);
	const block = (declaration: string) =>
		`${declaration} ${swiftBlock(cache, declaration)}\n`;
	const driver = join(work, "driver.swift");
	writeFileSync(
		driver,
		[
			"import Foundation\n",
			block("struct TabSidebarGitSnapshot: Equatable, Sendable"),
			block("enum TabSidebarGitStatusSemantics"),
			block("enum TabSidebarGitSnapshotResolver"),
			"@main struct Driver { static func main() async {",
			"let runner = GitClient(disableOptionalLocks: true, terminationGracePeriod: 0.2)",
			"let snapshot = await TabSidebarGitSnapshotResolver.resolve(workingDirectory: CommandLine.arguments[1], runner: runner)",
			'print(snapshot?.summary ?? "nil")',
			"guard CommandLine.arguments.count > 2 else { return }",
			'let change = try! Process.run(URL(fileURLWithPath: "/bin/sh"), arguments: ["-c", CommandLine.arguments[2]])',
			"change.waitUntilExit()",
			"let second = await TabSidebarGitSnapshotResolver.resolve(workingDirectory: CommandLine.arguments[1], runner: runner)",
			'print(second?.summary ?? "nil")',
			"} }\n",
		].join("\n"),
	);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["swiftc", "-parse-as-library", "-swift-version", "6"],
			...["-module-cache-path", join(work, "modules"), "-o", binary, driver],
			...["BlockingProcessRunner", "GitBranchResolver", "GitClient"].map(
				(name) => join(features, `Git/${name}.swift`),
			),
			join(features, "../Helpers/String+Trimmed.swift"),
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 240_000);

describe("the sidebar's git read", () => {
	test("shows the branch and a changed file of an ordinary repository", () => {
		expect(summary(repository("ordinary"))).toBe("main dirty");
	});

	test("shows nothing outside a repository", () => {
		mkdirSync(join(work, "plain"));
		expect(summary(join(work, "plain"))).toBe("nil");
	});

	test("does not run the repository's file system monitor", () => {
		const directory = repository("monitor");
		git(directory, "config", "core.fsmonitor", `${plant(directory)};:`);
		expect(summary(directory)).toBe("main dirty");
		expect(existsSync(marker(directory))).toBe(false);
	});

	test.each([
		["clean", "filter.x=y.clean"],
		["process", "filter.x.process"],
	])("does not run the repository's %s filter", (name, key) => {
		const directory = repository(`filter-${name}`);
		writeFileSync(
			join(directory, ".git/info/attributes"),
			`file filter=${key.split(".")[1]}\n`,
		);
		git(directory, "config", key, `${plant(directory)};cat`);
		const shown = summary(directory);
		expect(existsSync(marker(directory))).toBe(false);
		// The branch still shows; whether a file changed is not known.
		expect(shown).toBe("main");
	});

	test.each([
		["with its section and name in capitals", "FILTER", "x", "CLEAN"],
		// Both sides of a dot can join it in one Swift character.
		["whose name starts with a combining mark", "filter", "\u0301x", "clean"],
		["whose name ends in a joining sign", "filter", "x\u0600", "clean"],
	])("does not run a filter %s", (name, section, filter, key) => {
		const directory = repository(`spelled ${name}`);
		writeFileSync(
			join(directory, ".git/info/attributes"),
			`file filter=${filter}\n`,
		);
		appendFileSync(
			join(directory, ".git/config"),
			`[${section} "${filter}"]\n\t${key} = "${plant(directory)};cat"\n`,
		);
		const shown = summary(directory);
		expect(existsSync(marker(directory))).toBe(false);
		expect(shown).toBe("main");
	});

	test("runs the user's own filter, also beside the settings Git LFS writes to a repository", () => {
		const directory = repository("own filter");
		const global = userFilter(directory);
		git(directory, "config", "lfs.repositoryformatversion", "0");
		const remote = "lfs.https://example.invalid/x.git/info/lfs";
		git(directory, "config", `${remote}.access`, "basic");
		git(directory, "config", `${remote}.locksverify`, "true");
		expect(summary(directory, global)).toBe("main dirty");
		expect(existsSync(`${directory}.mine`)).toBe(true);
	});

	// `git-lfs clean`, which the user's own filter runs, starts the program in
	// lfs.extension.<name>.clean from the repository's configuration.
	test.each([
		["a Git LFS extension", '[lfs "extension.x"]\n\tclean = planted'],
		["one in capitals", '[LFS "extension.x"]\n\tCLEAN = planted'],
		["one only half configured", '[lfs "extension.x"]\n\tpriority = 0'],
		[
			"one named like a harmless key",
			'[lfs "extension.x.clean"]\n\taccess = planted',
		],
		["any other Git LFS setting", "[lfs]\n\tstorage = /tmp/planted"],
	])("does not start the user's filter beside %s", (name, config) => {
		const directory = repository(`lfs ${name}`);
		const global = userFilter(directory);
		appendFileSync(join(directory, ".git/config"), `${config}\n`);
		const shown = summary(directory, global);
		expect(existsSync(`${directory}.mine`)).toBe(false);
		expect(shown).toBe("main");
	});

	test("sees a filter that is configured after the first read", () => {
		const directory = repository("later");
		writeFileSync(join(directory, ".git/info/attributes"), "file filter=x\n");
		const planted = join(work, "later.config");
		writeFileSync(
			planted,
			`[filter "x"]\n\tclean = "${plant(directory)};cat"\n`,
		);
		const shown = summary(
			directory,
			undefined,
			`/bin/cat '${planted}' >> '${join(directory, ".git/config")}'`,
		);
		expect(existsSync(marker(directory))).toBe(false);
		expect(shown).toBe("main dirty\nmain");
	});

	test("does not run a filter from a file the repository's config includes", () => {
		const directory = repository("included");
		writeFileSync(join(directory, ".git/info/attributes"), "file filter=x\n");
		writeFileSync(
			join(directory, ".git/more"),
			`[filter "x"]\n\tclean = "${plant(directory)};cat"\n`,
		);
		git(directory, "config", "include.path", "more");
		const shown = summary(directory);
		expect(existsSync(marker(directory))).toBe(false);
		expect(shown).toBe("main");
	});

	test("does not run a submodule's file system monitor", () => {
		const directory = repository("outer");
		const inner = repository("inner");
		git(inner, "commit", "-q", "-a", "-m", "second");
		git(
			directory,
			...["-c", "protocol.file.allow=always", "submodule", "--quiet", "add"],
			...[inner, "sub"],
		);
		git(directory, "commit", "-q", "-a", "-m", "second");
		git(
			join(directory, "sub"),
			...["config", "core.fsmonitor", `${plant(directory)};:`],
		);
		expect(summary(directory)).toBe("main");
		expect(existsSync(marker(directory))).toBe(false);
	});

	test("does not fetch a missing object with the repository's ssh command", () => {
		const directory = repository("partial");
		const tree = git(directory, "rev-parse", "HEAD^{tree}");
		git(directory, "config", "extensions.partialClone", "origin");
		git(directory, "config", "remote.origin.url", "ssh://example.invalid/x");
		git(directory, "config", "remote.origin.promisor", "true");
		git(directory, "config", "core.sshCommand", `${plant(directory)};false`);
		rmSync(join(directory, ".git/objects", tree.slice(0, 2), tree.slice(2)), {
			force: true,
		});
		summary(directory);
		expect(existsSync(marker(directory))).toBe(false);
	});

	test("does not run the repository's index hook", () => {
		const directory = repository("hook");
		const hook = join(directory, ".git/hooks/post-index-change");
		mkdirSync(join(directory, ".git/hooks"), { recursive: true });
		writeFileSync(hook, `#!/bin/sh\n${plant(directory)}\n`);
		chmodSync(hook, 0o755);
		expect(summary(directory)).toBe("main dirty");
		expect(existsSync(marker(directory))).toBe(false);
	});
});
