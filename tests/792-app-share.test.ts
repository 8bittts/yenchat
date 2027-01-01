// The terminal resources of the app come from pinned sources: the themes and the
// shell scripts from their archives, terminfo from YEN's own source, and the
// completions and editor files from git. No build of the engine is read.
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import {
	appendFileSync,
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

import { sha256 } from "../scripts/lib/rebuild-data";
import { provideShare } from "../scripts/rebuild/lib/app-share";
import { mustRun, REPO_ROOT } from "../scripts/rebuild/lib/host";
import {
	engineFindings,
	SHARE,
	SHARE_FILE,
} from "../scripts/rebuild/lib/tracked-host";
import share from "../yen-app/share.json";

const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");
const paths = share.files.map((file) => file.path);
const git = (...args: string[]) =>
	mustRun("git", args).split("\n").filter(Boolean);

describe("the direct app resources", () => {
	test("list no translations or man pages", () => {
		expect(paths.filter((path) => /^(locale|man)\//.test(path))).toEqual([]);
		expect(
			paths.filter((path) => path.startsWith("yen/shell-integration/")),
		).toHaveLength(7);
		expect(
			read("yen-terminal/customizations/notices/ThirdPartyComponents.txt"),
		).toContain(`Archive: ${share.themes.archive}\n`);
	});

	// The digests of the 1.313 app, for the files that no bundle phase changes.
	test("keep the released bytes of terminfo, completions and editor files", () => {
		const released = new Map(
			read("rebuild/captures/reference-artifact-files.jsonl")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as { path: string; sha256?: string })
				.map(({ path, sha256 }) => [path, sha256]),
		);
		const same = share.files.filter((file) => !file.path.startsWith("yen/"));
		expect(same.length).toBe(14);
		for (const file of same)
			expect(released.get(`Contents/Resources/${file.path}`), file.path).toBe(
				file.sha256,
			);
	});

	test("carry no upstream name and only decomposed names", () => {
		expect(paths.filter((path) => /ghostty/i.test(path))).toEqual([]);
		expect(paths.filter((path) => path !== path.normalize("NFD"))).toEqual([]);
		expect(paths.filter((path) => path.startsWith("yen/themes/")).length).toBe(
			1243,
		);
	});

	test("are in git, or made and ignored", () => {
		const tracked = git("ls-files", SHARE).map((p) =>
			p.slice(SHARE.length + 1),
		);
		const made = paths.filter((path) => /^(yen|terminfo)\//.test(path));
		expect([...tracked, ...made].sort()).toEqual([...paths].sort());
		const generated = [
			`${SHARE}/yen/`,
			`${SHARE}/terminfo/`,
			...made.map((path) => `${SHARE}/${path}`),
		];
		const input = `${generated.join("\0")}\0`;
		expect(mustRun("git", ["check-ignore", "--stdin", "-z"], { input })).toBe(
			input,
		);
	});
});

// Upstream's build wrote these files from its tables; YEN keeps them in git, so
// a setting or an action that is added or removed must change them too.
describe("the completions and editor files", () => {
	const settings = Object.keys(
		JSON.parse(read("rebuild/vt-config-usage.json")),
	).sort();
	const part = (path: string, from: string, to: string) => {
		const text = read(`${SHARE}/${path}`);
		const start = text.indexOf(from);
		const end = text.indexOf(to, start + from.length);
		if (start < 0 || end < 0) throw new Error(`${path}: no ${from}`);
		return text.slice(start + from.length, end);
	};
	const names = (text: string, pattern: RegExp) =>
		[...new Set([...text.matchAll(pattern)].map((m) => m[1]))]
			.filter((name) => name !== "help" && name !== "version")
			.sort();
	const ZSH = "zsh/site-functions/_yen";
	const BASH = "bash-completion/completions/yen.bash";
	const FISH = "fish/vendor_completions.d/yen.fish";

	test.each([
		[ZSH, "_config() {", "\n}", /"--([a-z0-9-]+)/g],
		[BASH, "_handle_config() {", "\n  }", /--([a-z0-9-]+)/g],
		[
			FISH,
			"complete -c yen -f\n",
			"__fish_seen_subcommand_from +",
			/commands" -l ([a-z0-9-]+)/g,
		],
		[
			"vim/vimfiles/syntax/yen.vim",
			"syn keyword yenConfigKeyword",
			"\n\n",
			/\\ ([a-z0-9-]+)/g,
		],
		["bat/syntaxes/yen.sublime-syntax", "'\\b(", ")\\b'", /([a-z0-9-]+)/g],
	] as const)(
		"%s names every setting, and no other",
		(path, from, to, name) => {
			expect(settings.length).toBe(214);
			expect(names(part(path, from, to), name)).toEqual(settings);
		},
	);

	test("complete every action, and no other", () => {
		const source = read("yen-vt/Sources/YenVT/CLIAction.swift");
		const cases = source.slice(
			source.indexOf("case version"),
			source.indexOf("\n\n    ///"),
		);
		const actions = [
			...cases.matchAll(/(?:case|,) (\w+)(?: = "([a-z-]+)")?/g),
		].map((m) => m[2] ?? m[1]);
		expect(actions.length).toBe(19);
		const listed = actions
			.filter((name) => name !== "help" && name !== "version")
			.sort();
		for (const text of [
			part(FISH, 'set -l commands "', '"'),
			part(BASH, 'local topLevel="-e"', "\n\n"),
			read(`${SHARE}/${ZSH}`),
		])
			expect(names(text, /(?<![\w-])\+([a-z][a-z-]+)/g)).toEqual(listed);
	});

	test("are the same for vim and nvim", () => {
		const of = (dir: string) =>
			share.files
				.filter((file) => file.path.startsWith(`${dir}/`))
				.map((file) => [file.path.slice(dir.length), file.sha256]);
		expect(of("vim/vimfiles").length).toBe(4);
		expect(of("vim/vimfiles")).toEqual(of("nvim/site"));
	});
});

/** The program of a maker in a process of its own. */
const MAKE =
	'import { provideShare } from "./scripts/rebuild/lib/app-share"; console.log(await provideShare(process.argv[1]))';

describe("the maker", () => {
	let root = "";
	let template = "";
	let cacheDir = "";
	const originalCache = process.env.YEN_VENDOR_CACHE;
	const originalRelease = process.env.VT_RELEASE;
	const made = () => join(root, SHARE);
	const sources = Object.keys(share.sources).sort();
	const [patch, ...extra] = sources.filter(
		(path) => basename(path) === "elvish-data-path.old",
	);
	if (!patch || extra.length)
		throw new Error("Expected one Elvish patch input");
	beforeAll(async () => {
		expect(git("ls-files", "--", ...sources).sort()).toEqual(sources);
		template = mkdtempSync(join(tmpdir(), "yen-share-"));
		for (const path of [...sources, SHARE_FILE, ...git("ls-files", SHARE)])
			cpSync(join(REPO_ROOT, path), join(template, path), { recursive: true });
		const { version, source } = JSON.parse(read("yen-vt/vt-inputs.json"));
		const from = originalCache || join(homedir(), ".cache/yen-vendor");
		cacheDir = mkdtempSync(join(tmpdir(), "yen-share-cache-"));
		for (const item of [
			basename(share.themes.archive),
			...["SHA256SUMS", "SHA256SUMS.minisig", ...Object.keys(source)].map(
				(name) => join(`vt-${version}`, name),
			),
		]) {
			const file =
				originalRelease && item.startsWith(`vt-${version}/`)
					? join(originalRelease, basename(item))
					: join(from, item);
			if (existsSync(file))
				cpSync(file, join(cacheDir, item), { recursive: true });
		}
		process.env.YEN_VENDOR_CACHE = cacheDir;
		const local = join(cacheDir, `vt-${version}`);
		if (originalRelease) process.env.VT_RELEASE = local;
		await provideShare(template);
		process.env.VT_RELEASE = local;
	}, 120_000);
	afterAll(() => {
		if (originalRelease === undefined) delete process.env.VT_RELEASE;
		else process.env.VT_RELEASE = originalRelease;
		if (originalCache === undefined) delete process.env.YEN_VENDOR_CACHE;
		else process.env.YEN_VENDOR_CACHE = originalCache;
		if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
		if (template) rmSync(template, { recursive: true, force: true });
	});
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "yen-share-case-"));
		cpSync(template, root, { recursive: true });
	});
	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
	});

	test("eight independent makers can start on one clean checkout without the engine", async () => {
		rmSync(join(made(), "yen"), { recursive: true });
		rmSync(join(made(), "terminfo"), { recursive: true });
		expect(existsSync(join(root, "yen-terminal/ghostty"))).toBe(false);
		expect(existsSync(join(made(), "yen"))).toBe(false);
		const jobs = Array.from({ length: 8 }, () =>
			Bun.spawn([process.execPath, "--no-env-file", "-e", MAKE, root], {
				cwd: REPO_ROOT,
				stdout: "pipe",
				stderr: "pipe",
			}),
		);
		const results = await Promise.all(
			jobs.map(async (job) =>
				Promise.all([
					job.exited,
					new Response(job.stdout).text(),
					new Response(job.stderr).text(),
				]),
			),
		);
		expect(results).toEqual(
			Array.from({ length: 8 }, () => [0, `${made()}\n`, ""]),
		);
		expect(engineFindings(root, share)).toEqual([]);
	}, 120_000);

	test("writes every declared file from the pinned sources, and nothing else", async () => {
		rmSync(join(made(), "yen"), { force: true, recursive: true });
		rmSync(join(made(), "terminfo"), { force: true, recursive: true });
		expect(await provideShare(root)).toBe(made());
		expect(engineFindings(root, share)).toEqual([]);
		expect(readdirSync(made()).sort()).toEqual([
			"bash-completion",
			"bat",
			"fish",
			"nvim",
			"terminfo",
			"vim",
			"yen",
			"zsh",
		]);
		expect(readdirSync(join(root, "yen-app")).sort()).toEqual([
			"share",
			"share.json",
		]);
	}, 120_000);

	test("leaves the tracked folder alone while it works, so another process can copy it", async () => {
		const maker = Bun.spawn(
			[process.execPath, "--no-env-file", "-e", MAKE, root],
			{ cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
		);
		const seen = new Set<string>();
		const copy = join(root, "copy");
		let copies = 0;
		try {
			while (maker.exitCode === null) {
				for (const name of readdirSync(join(root, "yen-app"))) seen.add(name);
				const cp = Bun.spawn(["/bin/cp", "-cRp", join(root, "yen-app"), copy], {
					stderr: "pipe",
				});
				expect([await cp.exited, await new Response(cp.stderr).text()]).toEqual(
					[0, ""],
				);
				rmSync(copy, { recursive: true });
				copies += 1;
			}
		} finally {
			await maker.exited;
		}
		expect(maker.exitCode).toBe(0);
		expect(copies).toBeGreaterThan(1);
		expect([...seen].sort()).toEqual(["share", "share.json"]);
	}, 120_000);

	test("removes what a killed maker left", async () => {
		const work = join(root, "tmp/app-share");
		mkdirSync(join(work, "share/yen/themes"), { recursive: true });
		writeFileSync(join(work, "share/yen/themes/Old"), "x\n");
		rmSync(join(made(), "terminfo"), { recursive: true });
		await provideShare(root);
		expect(existsSync(work)).toBe(false);
		expect(engineFindings(root, share)).toEqual([]);
	}, 120_000);

	test("gives each file and folder one mode under any umask, and repairs a wrong one", async () => {
		const modes = () => {
			const found = new Set<string>();
			for (const entry of readdirSync(made(), {
				recursive: true,
				withFileTypes: true,
			}))
				found.add(
					`${entry.isDirectory() ? "folder" : "file"} ${(statSync(join(entry.parentPath, entry.name)).mode & 0o7777).toString(8)}`,
				);
			return [...found].sort();
		};
		const plain = ["file 644", "folder 755"];
		rmSync(join(made(), "yen"), { recursive: true });
		const before = process.umask(0o077);
		try {
			await provideShare(root);
		} finally {
			process.umask(before);
		}
		expect(modes()).toEqual(plain);
		chmodSync(join(made(), "yen/themes/Nord"), 0o600);
		chmodSync(join(made(), "zsh/site-functions/_yen"), 0o755);
		chmodSync(join(made(), "terminfo"), 0o700);
		await provideShare(root);
		expect(modes()).toEqual(plain);
	}, 120_000);

	test("overlapping callers in one process agree on the same files", async () => {
		rmSync(join(made(), "yen/themes/Nord"));
		expect(
			await Promise.all(Array.from({ length: 4 }, () => provideShare(root))),
		).toEqual(Array(4).fill(made()));
		expect(engineFindings(root, share)).toEqual([]);
	}, 120_000);

	test("refuses undeclared empty folders and links to identical bytes", async () => {
		const extra = join(made(), "man");
		mkdirSync(extra);
		try {
			await expect(provideShare(root)).rejects.toThrow(
				"unexpected directory man",
			);
		} finally {
			rmSync(extra, { recursive: true });
		}
		const path = join(made(), "zsh/site-functions/_yen");
		const saved = join(root, "saved");
		cpSync(path, saved);
		rmSync(path);
		symlinkSync(saved, path);
		try {
			await expect(provideShare(root)).rejects.toThrow("unexpected link");
		} finally {
			rmSync(path);
			cpSync(saved, path);
		}
		expect(engineFindings(root, share)).toEqual([]);
	}, 120_000);

	test("an invalid signed release leaves the existing files alone", async () => {
		const release = join(root, "invalid");
		mkdirSync(release);
		for (const file of [
			"SHA256SUMS",
			"SHA256SUMS.minisig",
			...Object.keys(JSON.parse(read("yen-vt/vt-inputs.json")).source),
		])
			writeFileSync(join(release, file), "invalid");
		const before = process.env.VT_RELEASE;
		try {
			process.env.VT_RELEASE = release;
			rmSync(join(made(), "yen/themes/Nord"));
			await expect(provideShare(root)).rejects.toThrow(
				"SHA256SUMS does not have its pinned digest",
			);
			expect(engineFindings(root, share)).toEqual([
				"engine: missing file yen/themes/Nord",
			]);
		} finally {
			if (before === undefined) delete process.env.VT_RELEASE;
			else process.env.VT_RELEASE = before;
		}
		await provideShare(root);
	}, 120_000);

	test("repairs a changed, a missing and an unknown made file", async () => {
		appendFileSync(join(made(), "yen/themes/Nord"), "x");
		rmSync(join(made(), "terminfo/79"), { recursive: true });
		writeFileSync(join(made(), "yen/stray"), "x");
		await provideShare(root);
		expect(engineFindings(root, share)).toEqual([]);
	}, 120_000);

	test("valid output cannot hide a changed patch, terminfo source or release pin", async () => {
		for (const file of [
			patch,
			"yen-vt/Sources/YenVT/CLITerminfo.swift",
			"yen-vt/vt-inputs.json",
		]) {
			const path = join(root, file);
			const saved = readFileSync(path, "utf8");
			try {
				const changed =
					file === patch
						? saved.replace("YEN", "YEM")
						: file.endsWith("swift")
							? saved.replace("xterm-yen", "xterm-yem")
							: saved.replace(/"version": "[^"]+"/, '"version": "0.0.0"');
				expect(changed).not.toBe(saved);
				writeFileSync(path, changed);
				await expect(provideShare(root)).rejects.toThrow("source");
				expect(engineFindings(root, share)).toEqual([]);
			} finally {
				writeFileSync(path, saved);
			}
		}
	}, 120_000);

	test("refuses a changed tracked file, source or patch and keeps the made files", async () => {
		const zsh = `${SHARE}/zsh/site-functions/_yen`;
		const terminfo = "yen-vt/Sources/YenVT/CLITerminfo.swift";
		for (const [path, from, to, message] of [
			[zsh, "yen", "yem", "digest differs for zsh/site-functions/_yen"],
			[
				terminfo,
				"xterm-yen",
				"xterm-yem",
				"missing file terminfo/78/xterm-yen",
			],
			[patch, "YEN", "YEM", "elvish-data-path does not apply once"],
		] as const) {
			const text = readFileSync(join(root, path), "utf8");
			const changed = text.replace(from, to);
			expect(changed).not.toBe(text);
			writeFileSync(join(root, path), changed);
			const list = join(root, SHARE_FILE);
			if (path !== zsh)
				writeFileSync(
					list,
					JSON.stringify({
						...share,
						sources: { ...share.sources, [path]: sha256(changed) },
					}),
				);
			rmSync(join(made(), "yen/themes/Nord"));
			await expect(provideShare(root)).rejects.toThrow(message);
			expect(existsSync(join(made(), "yen/themes/Zenburn"))).toBe(true);
			writeFileSync(join(root, path), text);
			cpSync(join(REPO_ROOT, SHARE_FILE), list);
			await provideShare(root);
			expect(engineFindings(root, share)).toEqual([]);
		}
	}, 120_000);

	test("a changed completion during the theme fetch prevents installation", async () => {
		const bytes = readFileSync(join(cacheDir, basename(share.themes.archive)));
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => {
				appendFileSync(join(made(), "zsh/site-functions/_yen"), "changed");
				return new Response(bytes);
			},
		});
		try {
			rmSync(join(made(), "yen/themes/Nord"));
			writeFileSync(
				join(root, SHARE_FILE),
				JSON.stringify({
					...share,
					themes: { ...share.themes, archive: `${server.url}drift.tgz` },
				}),
			);
			await expect(provideShare(root)).rejects.toThrow(
				"digest differs for zsh/site-functions/_yen",
			);
			expect(existsSync(join(made(), "yen/themes/Nord"))).toBe(false);
		} finally {
			server.stop(true);
		}
	}, 120_000);

	test("a replacement archive and its valid digest must still yield the declared themes", async () => {
		const folder = join(root, "ghostty");
		cpSync(join(made(), "yen/themes"), folder, { recursive: true });
		renameSync(
			join(folder, "YEN Default Style Dark"),
			join(folder, "Ghostty Default Style Dark"),
		);
		writeFileSync(join(folder, "Nord"), "background = 123456\n");
		const file = join(cacheDir, "changed.tgz");
		mustRun("/usr/bin/tar", ["-czf", file, "-C", root, "ghostty"]);
		const themes = {
			archive: "https://deps.files.ghostty.org/changed.tgz",
			sha256: sha256(readFileSync(file)),
		};
		writeFileSync(join(root, SHARE_FILE), JSON.stringify({ ...share, themes }));
		await expect(provideShare(root)).rejects.toThrow(
			"digest differs for yen/themes/Nord",
		);
		expect(engineFindings(root, share)).toEqual([]);
	}, 120_000);

	test("a changed theme pin alone invalidates otherwise complete output", async () => {
		const bytes = readFileSync(join(cacheDir, basename(share.themes.archive)));
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Response(bytes),
		});
		try {
			const list = join(root, SHARE_FILE);
			const config = {
				...share,
				themes: { ...share.themes, archive: `${server.url}themes.tgz` },
			};
			writeFileSync(list, JSON.stringify(config));
			expect(await provideShare(root)).toBe(made());
			config.themes.sha256 = "0".repeat(64);
			writeFileSync(list, JSON.stringify(config));
			await expect(provideShare(root)).rejects.toThrow(
				"does not have its pinned digest",
			);
			expect(engineFindings(root, share)).toEqual([]);
		} finally {
			server.stop(true);
		}
	}, 120_000);

	test("stops a theme fetch that stalls, before or in the answer, and keeps the made files", async () => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			idleTimeout: 0,
			fetch: ({ url }) =>
				url.endsWith("silent.tgz")
					? new Promise<Response>(() => undefined)
					: new Response(
							new ReadableStream({
								start: (stream) => stream.enqueue(new Uint8Array(10)),
							}),
						),
		});
		try {
			for (const name of ["silent.tgz", "partial.tgz"]) {
				const archive = `${server.url}${name}`;
				writeFileSync(
					join(root, SHARE_FILE),
					JSON.stringify({ ...share, themes: { ...share.themes, archive } }),
				);
				await expect(provideShare(root, 0.5)).rejects.toThrow(
					`${archive} gave no whole archive in 0.5 seconds`,
				);
				expect(engineFindings(root, share)).toEqual([]);
			}
		} finally {
			server.stop(true);
		}
	}, 10_000);

	test("refuses an archive that is not the pinned one, also from the cache", async () => {
		const list = join(root, SHARE_FILE);
		const text = readFileSync(list, "utf8");
		const pin = /"archive": "([^"]+)",\s*"sha256": "([0-9a-f]{64})"/.exec(text);
		expect(pin?.[1]).toBe(share.themes.archive);
		const cache = join(root, "cache");
		mkdirSync(cache);
		writeFileSync(join(cache, "themes.tgz"), "other bytes");
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Response("other bytes"),
		});
		const before = process.env.YEN_VENDOR_CACHE;
		process.env.YEN_VENDOR_CACHE = cache;
		try {
			writeFileSync(
				list,
				text.replace(pin?.[1] ?? "", `${server.url}themes.tgz`),
			);
			expect(engineFindings(root, share)).toEqual([]);
			await expect(provideShare(root)).rejects.toThrow(
				"does not have its pinned digest",
			);
			rmSync(join(made(), "yen/themes/Nord"));
			await expect(provideShare(root)).rejects.toThrow(
				"does not have its pinned digest",
			);
		} finally {
			if (before === undefined) delete process.env.YEN_VENDOR_CACHE;
			else process.env.YEN_VENDOR_CACHE = before;
			server.stop(true);
			writeFileSync(list, text);
		}
	}, 120_000);
});
