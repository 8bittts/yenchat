import assert from "node:assert/strict";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { sha256 } from "../../lib/rebuild-data";

import { withFolderLock } from "./folder-lock";
import { mustRun, REPO_ROOT } from "./host";
import {
	type EngineDecl,
	engineFindings,
	SHARE,
	SHARE_FILE,
} from "./tracked-host";

/** The folders of yen-app/share that git does not hold. */
const MADE = ["terminfo", "yen"];
const VT_PIN = "yen-vt/vt-inputs.json";
const TERMINFO = "yen-vt/Sources/YenVT/CLITerminfo.swift";
const cache = () =>
	process.env.YEN_VENDOR_CACHE || join(homedir(), ".cache/yen-vendor");
const PATCHES = "scripts/lib/engine-prep/patches";
/**
 * Where a maker works: outside yen-app, which other processes copy and compare,
 * and in the checkout, because the finished folders move into place by a rename.
 */
const WORK = "tmp/app-share";
/** Another project's file, whose notice pins its bytes. */
const UNBRANDED = "bash/bash-preexec.sh";
/** Each shell file of the release, and the name YEN ships it under. */
const SHELL_FILES: Record<string, string> = {
	[UNBRANDED]: UNBRANDED,
	"bash/ghostty.bash": "bash/engine.bash",
	"elvish/lib/ghostty-integration.elv": "elvish/lib/yen-integration.elv",
	"fish/vendor_conf.d/ghostty-shell-integration.fish":
		"fish/vendor_conf.d/yen-shell-integration.fish",
	"nushell/vendor/autoload/ghostty.nu": "nushell/vendor/autoload/yen.nu",
	"zsh/.zshenv": "zsh/.zshenv",
	"zsh/ghostty-integration": "zsh/engine-integration",
};
const SHELL_PATCHES: Record<string, string> = {
	"elvish/lib/yen-integration.elv": "elvish-data-path",
	"nushell/vendor/autoload/yen.nu": "nushell-data-path",
};
/** The one theme whose name holds the upstream name, which no bundle path may carry. */
const RENAMED_THEMES: Record<string, string> = {
	"Ghostty Default Style Dark": "YEN Default Style Dark",
};

function branded(text: string): string {
	return text
		.replaceAll("GHOSTTY", "YEN")
		.replaceAll("Ghostty", "YEN")
		.replaceAll("ghostty", "yen")
		.replaceAll("com.mitchellh.", "com.yenchat.");
}

function patched(root: string, text: string, name: string): string {
	const [from, to] = ["old", "new"].map((side) =>
		readFileSync(join(root, PATCHES, `${name}.${side}`), "utf8"),
	) as [string, string];
	assert.equal(text.split(from).length, 2, `${name} does not apply once`);
	return text.replace(from, () => to);
}

async function download(url: string, seconds: number): Promise<Buffer> {
	const signal = AbortSignal.timeout(seconds * 1000);
	try {
		const response = await fetch(url, { signal });
		if (!response.ok) throw new Error(`${url} answered ${response.status}`);
		return Buffer.from(await response.arrayBuffer());
	} catch (error) {
		if (!signal.aborted) throw error;
		throw new Error(`${url} gave no whole archive in ${seconds} seconds`);
	}
}

async function themeArchive(url: string, pin: string, seconds: number) {
	const file = join(cache(), basename(url));
	if (existsSync(file)) {
		const bytes = readFileSync(file);
		if (sha256(bytes) === pin) return bytes;
	}
	const archive = await download(url, seconds);
	assert.equal(sha256(archive), pin, `${url} does not have its pinned digest`);
	mkdirSync(dirname(file), { recursive: true });
	const staging = mkdtempSync(join(dirname(file), ".themes-"));
	try {
		writeFileSync(join(staging, "archive"), archive);
		renameSync(join(staging, "archive"), file);
	} finally {
		rmSync(staging, { force: true, recursive: true });
	}
	return archive;
}

function put(path: string, data: string | Buffer): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, data);
}

function writeThemes(themes: Buffer, work: string, out: string) {
	const file = join(work, "themes.tar.gz");
	writeFileSync(file, themes);
	const folder = join(work, "themes");
	mkdirSync(folder);
	mustRun("/usr/bin/tar", ["-xzf", file, "-C", folder]);
	const from = join(folder, "ghostty");
	for (const name of readdirSync(from))
		put(
			// The disk image and tar decompose an accented name, and the app's signature seals its bytes.
			join(out, (RENAMED_THEMES[name] ?? name).normalize("NFD")),
			readFileSync(join(from, name)),
		);
}

export function unpackVTSource(root: string, work: string) {
	const pin = join(root, VT_PIN);
	const { version } = JSON.parse(readFileSync(pin, "utf8"));
	const release = process.env.VT_RELEASE;
	const unpacked = join(work, "release");
	mustRun("python3", [
		"-I",
		join(REPO_ROOT, "scripts/lib/vt-release.py"),
		pin,
		release || join(cache(), `vt-${version}`),
		unpacked,
		...(release ? [] : ["--fetch"]),
	]);
	return unpacked;
}

function writeShellFiles(root: string, work: string, out: string) {
	const unpacked = unpackVTSource(root, work);
	const from = join(unpacked, "engine/src/shell-integration");
	const files = readdirSync(from, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name !== "README.md")
		.map((entry) => join(entry.parentPath, entry.name).slice(from.length + 1));
	assert.deepEqual(files.sort(), Object.keys(SHELL_FILES).sort());
	for (const [file, shipped] of Object.entries(SHELL_FILES)) {
		const source = readFileSync(join(from, file), "utf8");
		const text = file === UNBRANDED ? source : branded(source);
		const patch = SHELL_PATCHES[shipped];
		put(join(out, shipped), patch ? patched(root, text, patch) : text);
	}
}

function writeTerminfo(root: string, work: string, out: string) {
	const swift = readFileSync(join(root, TERMINFO), "utf8");
	const source = /##"""\n([\s\S]*?)\n"""##/.exec(swift)?.[1];
	assert(source, "CLITerminfo.swift holds no terminfo source");
	const file = join(work, "yen.terminfo");
	writeFileSync(file, `${source}\n`);
	mkdirSync(out, { recursive: true });
	mustRun("/usr/bin/tic", ["-x", "-o", out, file]);
}

type Share = EngineDecl & {
	themes: { archive: string; sha256: string };
	sources: Record<string, string>;
};

function declaration(root: string): Share {
	const decl: Share = JSON.parse(readFileSync(join(root, SHARE_FILE), "utf8"));
	assert.equal(decl.artifact, SHARE);
	const inputs = [
		VT_PIN,
		TERMINFO,
		...Object.values(SHELL_PATCHES).flatMap((name) =>
			["old", "new"].map((side) => join(PATCHES, `${name}.${side}`)),
		),
	];
	assert.deepEqual(
		Object.keys(decl.sources).sort(),
		inputs.sort(),
		"Unexpected resource source list",
	);
	for (const path of inputs)
		assert.equal(
			sha256(readFileSync(join(root, path))),
			decl.sources[path],
			`Resource source differs for ${path}`,
		);
	return decl;
}

function checkLayout(dir: string, decl: Share) {
	const dirs = new Set<string>();
	for (const { path } of decl.files) {
		for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
			assert(
				!folder.startsWith("/") && !folder.startsWith(".."),
				"Invalid resource path",
			);
			dirs.add(folder);
		}
	}
	for (const entry of readdirSync(dir, {
		recursive: true,
		withFileTypes: true,
	})) {
		const name = relative(dir, join(entry.parentPath, entry.name));
		if (entry.isDirectory())
			assert(dirs.has(name), `unexpected directory ${name}`);
		else assert(entry.isFile(), `unexpected link or special file ${name}`);
	}
}

/** Xcode copies the modes into the app, so they must not follow the caller's umask or checkout. */
function setModes(dir: string) {
	chmodSync(dir, 0o755);
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) setModes(path);
		else chmodSync(path, 0o644);
	}
}

function install(root: string, work: string, out: string, decl: Share) {
	const moved: string[] = [];
	const installed: string[] = [];
	try {
		for (const name of MADE) {
			const path = join(root, SHARE, name);
			if (existsSync(path)) {
				renameSync(path, join(work, name));
				moved.push(name);
			}
			renameSync(join(out, name), path);
			installed.push(name);
		}
		checkLayout(join(root, SHARE), decl);
		assert.deepEqual(engineFindings(root, decl), []);
		assert.deepEqual(
			declaration(root),
			decl,
			"Resource inputs changed during installation",
		);
	} catch (error) {
		for (const name of installed)
			renameSync(join(root, SHARE, name), join(out, name));
		for (const name of moved)
			renameSync(join(work, name), join(root, SHARE, name));
		throw error;
	}
}

function makeShare(root: string, decl: Share, themes: Buffer) {
	const work = join(root, WORK);
	// The caller holds the lock, so a folder that is here is a killed maker's.
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });
	try {
		const out = join(work, "share");
		cpSync(join(root, SHARE), out, {
			recursive: true,
			filter: (path) => !MADE.some((name) => path === join(root, SHARE, name)),
		});
		writeThemes(themes, work, join(out, "yen/themes"));
		writeShellFiles(root, work, join(out, "yen/shell-integration"));
		writeTerminfo(root, work, join(out, "terminfo"));
		assert.deepEqual(
			declaration(root),
			decl,
			"Resource inputs changed during generation",
		);
		checkLayout(out, decl);
		assert.deepEqual(
			engineFindings(root, { ...decl, artifact: relative(root, out) }),
			[],
		);
		checkLayout(join(root, SHARE), decl);
		if (engineFindings(root, decl).length > 0) install(root, work, out, decl);
		setModes(join(root, SHARE));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

export async function provideShare(
	root = REPO_ROOT,
	fetchSeconds = 60,
): Promise<string> {
	const dir = join(root, SHARE);
	assert(lstatSync(dir).isDirectory(), "Expected a resource directory");
	return withFolderLock(dir, 120, async () => {
		const decl = declaration(root);
		const { archive, sha256: pin } = decl.themes;
		assert(
			archive && /^[a-f0-9]{64}$/.test(pin),
			"The themes have no pinned archive",
		);
		const themes = await themeArchive(archive, pin, fetchSeconds);
		assert.deepEqual(
			declaration(root),
			decl,
			"Resource inputs changed during download",
		);
		checkLayout(dir, decl);
		makeShare(root, decl, themes);
		return dir;
	});
}
