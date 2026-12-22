#!/usr/bin/env bun
/**
 * Write yen-terminal/customizations/notices/ToolLibraries.txt: what is compiled into the
 * vendored yazi and zmx binaries, with the license text of each part.
 *
 * yazi's list is the dependency tree cargo resolves from the Cargo.lock of the pinned
 * revision for the features and target of the release, plus the standard library of the
 * Rust version that built it, plus the syntax definitions the binary embeds. zmx's list is
 * what the engine's terminal module links, plus Zig's own library. What the sources do not
 * state is in yen-terminal/customizations/tool-libraries.json.
 *
 * It downloads the sources and the official Rust release into a cache in the temporary
 * folder. It runs only cargo itself, never a build script or other downloaded code.
 * A part whose license is outside the permissive list, or that has no text that matches
 * its license, is listed without a text and makes the script exit 1, so the gate in
 * scripts/lib/third-party-notices.sh fails by its name. Run the script after a vendor
 * update moved a pin; that gate and tests/610-tool-library-notices.test.ts say when.
 *
 *   bun scripts/gen-tool-library-notices.ts
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanLicenseText, readManifest } from "./lib/third-party-components";
import {
	licenseChoices,
	licenseProblem,
	matchesLicense,
	renderToolLibraries,
	TOOL_LIBRARIES_CONFIG,
	TOOL_LIBRARIES_NOTICE,
	type ToolComponent,
	type ToolSection,
} from "./lib/tool-libraries";

/** Where a text comes from when the part itself does not carry it. */
interface TextSource {
	/** A file in the source of the tool. */
	tool?: string;
	/** A file in the source of a crate. */
	crate?: string;
	file?: string;
	repository?: string;
	url?: string;
	/** The text starts at this string and ends with its comment block or file. */
	from?: string;
	/** The general text of a license that the file only names. */
	standard?: string;
	note?: string | undefined;
}

/** A part without a permissive license that the notice names openly, at one version. */
interface Accepted {
	license: string;
	note?: string | undefined;
	/** What the notice says where the part states no license. */
	statement?: string;
}

interface Addition extends TextSource {
	name: string;
	version: string;
	license: string;
}

interface Config {
	yazi: {
		repository: string;
		commit: string;
		rust: string;
		target: string;
		packages: string[];
		binary: string;
		files: Record<string, TextSource>;
		additions: Addition[];
		definitions: {
			crate: string;
			repository: string;
			folder: string;
			overrides: Record<string, TextSource & { license?: string }>;
		};
		accepted: Record<string, Accepted>;
	};
	zmx: { zig: string; engine: string[]; additions: Addition[] };
}

interface Crate {
	name: string;
	version: string;
	license: string | null;
	repository: string | null;
	source: string | null;
	manifest_path: string;
}

const repoRoot = process.cwd();
const cache = join(tmpdir(), "yen-tool-libraries");
const config = JSON.parse(
	readFileSync(join(repoRoot, TOOL_LIBRARIES_CONFIG), "utf8"),
) as Config;

const LICENSE_FILE = /licen[sc]e|copying|copyright|notice/i;
const SOURCE_FILE = /\.(?:c|h|cc|cpp|rs|lua|py|sh|toml|json|html|js|ts)$/i;
const NOT_COMPILED = /(?:^|\/)(?:tests?|examples?|benches|\.git)\//;

async function fetchOk(url: string): Promise<Response> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	return response;
}

const fetchText = async (url: string) => (await fetchOk(url)).text();

function command(file: string, args: string[], env = process.env): string {
	const result = spawnSync(file, args, {
		cwd: cache,
		encoding: "utf8",
		env,
		maxBuffer: 512 * 1024 * 1024,
	});
	if (result.status !== 0) {
		throw new Error(`${file} ${args.join(" ")} failed: ${result.stderr}`);
	}
	return result.stdout;
}

/** The folder an archive unpacks to, without its top folder; kept in the cache. */
async function unpacked(url: string, checksum?: string): Promise<string> {
	const key = createHash("sha256").update(url).digest("hex").slice(0, 16);
	const target = join(cache, "archives", key);
	if (existsSync(target)) return target;
	const bytes = Buffer.from(await (await fetchOk(url)).arrayBuffer());
	const digest = createHash("sha256").update(bytes).digest("hex");
	if (checksum && digest !== checksum) {
		throw new Error(`${url} has the digest ${digest}, not ${checksum}`);
	}
	const work = `${target}.${process.pid}`;
	mkdirSync(work, { recursive: true });
	const archive = `${work}.archive`;
	writeFileSync(archive, bytes);
	command("tar", ["-xf", archive, "-C", work, "--strip-components", "1"]);
	renameSync(work, target);
	return target;
}

const githubArchive = (repository: string, commit: string) =>
	unpacked(`https://github.com/${repository}/archive/${commit}.tar.gz`);

const githubFile = (repository: string, commit: string, file: string) =>
	fetchText(
		`https://raw.githubusercontent.com/${repository}/${commit}/${file}`,
	);

/** The official Rust component, checked against the digest its publisher lists. */
async function rustComponent(name: string): Promise<string> {
	const url = `https://static.rust-lang.org/dist/${name}.tar.xz`;
	const digest = (await fetchText(`${url}.sha256`)).split(/\s/)[0];
	if (!digest) throw new Error(`${url}.sha256 is empty`);
	return unpacked(url, digest);
}

function filesUnder(folder: string, prefix = ""): string[] {
	return readdirSync(folder, { withFileTypes: true })
		.sort((a, b) => (a.name < b.name ? -1 : 1))
		.flatMap((entry) => {
			const path = prefix ? `${prefix}/${entry.name}` : entry.name;
			if (entry.isDirectory())
				return filesUnder(join(folder, entry.name), path);
			return entry.isFile() ? [path] : [];
		});
}

const read = (folder: string, file: string) =>
	cleanLicenseText(readFileSync(join(folder, file), "utf8"));

function licenseFiles(folder: string): string[] {
	return filesUnder(folder).filter(
		(file) =>
			LICENSE_FILE.test(file) &&
			!SOURCE_FILE.test(file) &&
			!NOT_COMPILED.test(file),
	);
}

/**
 * The license texts of a source folder. Where MIT is one of the choices and its text is
 * there, the texts of the other choices at the top of the folder are left out.
 */
function licenseTexts(folder: string, license: string): string[] {
	const files = licenseFiles(folder);
	const top = files.filter((file) => !file.includes("/"));
	const choices = licenseChoices(license);
	const choosesMit =
		choices.every((names) => names.length > 1 || names[0] === "MIT") &&
		choices.some((names) => names.includes("MIT")) &&
		top.some((file) => matchesLicense(read(folder, file), "MIT"));
	return files
		.map((file) => ({ file, text: read(folder, file) }))
		.filter(({ text }) => text.length > 0)
		.filter(
			({ file, text }) =>
				!(
					choosesMit &&
					top.includes(file) &&
					!matchesLicense(text, "MIT") &&
					["Apache-2.0", "Unlicense", "Zlib", "0BSD"].some((name) =>
						matchesLicense(text, name),
					)
				),
		)
		.map(({ text }) => text);
}

/** The part of a file from a marker to the end of its comment block, without the frame. */
function excerpt(text: string, from: string): string {
	const start = text.lastIndexOf(from);
	if (start < 0) throw new Error(`a license source has no "${from}"`);
	const end = text.indexOf("*/", start);
	return cleanLicenseText(
		text
			.slice(start, end < 0 ? undefined : end)
			.replace(/^\*+$/gm, "")
			.replace(/^\* ?/gm, ""),
	).replace(/\n\*+$/, "");
}

interface Crates {
	/** Compiled into the binary. */
	linked: Crate[];
	/** Everything the lock file names, so also a build step's source package. */
	known: Map<string, Crate>;
}

interface Tool extends Crates {
	folder: string;
}

async function textFrom(source: TextSource, tool: Tool): Promise<string> {
	let text: string;
	if (source.url) text = await fetchText(source.url);
	else if (source.tool) text = read(tool.folder, source.tool);
	else {
		const crate = [...tool.known.values()].find(
			(entry) => entry.name === source.crate,
		);
		if (!(crate && source.file)) {
			throw new Error(`no crate ${source.crate} for a license text`);
		}
		text = read(dirname(crate.manifest_path), source.file);
	}
	return source.from
		? excerpt(cleanLicenseText(text), source.from)
		: cleanLicenseText(text);
}

const addition = async (
	part: Addition,
	tool: Tool,
): Promise<ToolComponent> => ({
	name: part.name,
	version: part.version,
	license: part.license,
	texts: [await textFrom(part, tool)],
	note: part.note,
});

/** The general text of a license, without a copyright line that has no name in it. */
const standardText = async (url: string) =>
	cleanLicenseText(await fetchText(url)).replace(
		/^Copyright \(c\) <.*\n+/m,
		"",
	);

/** The license file in the crate's repository, at the revision the crate records. */
async function repositoryText(
	crate: Crate,
	source: TextSource,
): Promise<string> {
	const folder = dirname(crate.manifest_path);
	const record = JSON.parse(
		readFileSync(join(folder, ".cargo_vcs_info.json"), "utf8"),
	) as { git: { sha1: string } };
	const repository =
		source.repository ??
		/github\.com\/([^/]+\/[^/.]+)/.exec(crate.repository ?? "")?.[1];
	if (!(repository && source.file)) {
		throw new Error(`${crate.name} names no repository for its license`);
	}
	return cleanLicenseText(
		await githubFile(repository, record.git.sha1, source.file),
	);
}

/** The top of the checkout, for a crate that cargo takes from a Git repository. */
function checkoutTexts(crate: Crate, license: string): string[] {
	if (!crate.source?.startsWith("git+")) return [];
	const [checkout] =
		/^.*\/git\/checkouts\/[^/]+\/[^/]+/.exec(crate.manifest_path) ?? [];
	if (!checkout) return [];
	return readdirSync(checkout)
		.filter((file) => LICENSE_FILE.test(file))
		.map((file) => read(checkout, file))
		.filter((text) =>
			licenseChoices(license)
				.flat()
				.some((name) => matchesLicense(text, name)),
		);
}

async function crateComponent(
	crate: Crate,
	tool: Tool,
): Promise<ToolComponent> {
	const license = crate.license ?? "";
	const { name, version } = crate;
	const source = config.yazi.files[name];
	let texts = licenseTexts(dirname(crate.manifest_path), license);
	if (texts.length > 0 && source) {
		throw new Error(`${name} carries its license; remove it from "files"`);
	}
	if (texts.length === 0) texts = checkoutTexts(crate, license);
	if (texts.length === 0 && source) {
		texts = [
			source.tool || source.crate
				? await textFrom(source, tool)
				: await repositoryText(crate, source),
		];
		if (source.standard) texts.push(await standardText(source.standard));
	}
	return { name, version, license, texts, note: source?.note };
}

/** Runs cargo from the cache folder, where no project configuration applies. */
async function cargo(): Promise<(args: string[]) => string> {
	const { rust, target } = config.yazi;
	const [cargoFolder, rustcFolder] = await Promise.all([
		rustComponent(`cargo-${rust}-${target}`),
		rustComponent(`rustc-${rust}-${target}`),
	]);
	const home = join(cache, "cargo-home");
	mkdirSync(home, { recursive: true });
	const env = {
		PATH: "/usr/bin:/bin",
		HOME: home,
		CARGO_HOME: home,
		RUSTC: join(rustcFolder, "rustc/bin/rustc"),
		RUSTC_BOOTSTRAP: "1",
	} as unknown as NodeJS.ProcessEnv;
	return (args) => command(join(cargoFolder, "cargo/bin/cargo"), args, env);
}

const crateId = (name: string, version: string) => `${name} ${version}`;

/** Every crate cargo compiles into one package's binary, workspace members left out. */
function linkedCrates(
	run: (args: string[]) => string,
	manifest: string,
	options: { packages: string[]; root: string; features?: string },
): Crates {
	const { packages, root, features } = options;
	const metadata = JSON.parse(
		run([
			"metadata",
			"--locked",
			"--all-features",
			"--format-version",
			"1",
			"--manifest-path",
			manifest,
		]),
	) as { packages: Crate[] };
	const known = new Map(
		metadata.packages.map((crate) => [
			crateId(crate.name, crate.version),
			crate,
		]),
	);
	const tree = run([
		"tree",
		"--locked",
		"--manifest-path",
		manifest,
		...packages.flatMap((name) => ["-p", name]),
		...(features ? ["--features", features] : []),
		"--target",
		config.yazi.target,
		"--edges",
		"normal,no-proc-macro",
		"--prefix",
		"depth",
		"--no-dedupe",
		"--format",
		" {p}",
	]).split("\n");
	const start = tree.findIndex((line) => line.startsWith(`0 ${root} `));
	const next = tree.findIndex(
		(line, index) => index > start && line.startsWith("0 "),
	);
	const linked = new Map<string, Crate>();
	for (const line of tree.slice(start + 1, next < 0 ? undefined : next)) {
		const [, name, version] = /^\d+ (\S+) v(\S+)/.exec(line) ?? [];
		if (!(name && version)) continue;
		const crate = known.get(crateId(name, version));
		if (!crate) throw new Error(`cargo has no metadata for ${line}`);
		if (crate.source) linked.set(crateId(name, version), crate);
	}
	if (start < 0 || linked.size === 0) {
		throw new Error(`cargo listed no library for ${root}`);
	}
	return { linked: [...linked.values()], known };
}

/** The parts of the standard library, from the sources its publisher ships with it. */
async function standardLibrary(
	run: (args: string[]) => string,
): Promise<ToolComponent[]> {
	const { rust } = config.yazi;
	const source = await rustComponent(`rust-src-${rust}`);
	const library = join(source, "rust-src/lib/rustlib/src/rust/library");
	const { linked } = linkedCrates(run, join(library, "Cargo.toml"), {
		packages: ["std"],
		root: "std",
		features: "backtrace,panic-unwind",
	});
	const compilerBuiltins = join(library, "compiler-builtins");
	return [
		{
			name: "Rust standard library",
			version: rust,
			license: "MIT OR Apache-2.0",
			texts: [read(source, "LICENSE-MIT"), read(source, "COPYRIGHT")],
		},
		{
			name: "Rust compiler-builtins",
			version: rust,
			license: "MIT AND Apache-2.0 WITH LLVM-exception",
			texts: licenseFiles(compilerBuiltins)
				.filter((file) => !file.includes("/"))
				.map((file) => read(compilerBuiltins, file)),
		},
		...linked.map(({ name, version, license }) => ({
			name,
			version,
			license: license ?? "",
			texts: licenseTexts(
				join(library, "vendor", `${name}-${version}`),
				license ?? "",
			),
		})),
	];
}

/** The copyright headers inside syntax files, which the project's license leaves out. */
function headerTexts(folder: string): string[] {
	return filesUnder(folder)
		.filter((file) => file.endsWith(".sublime-syntax"))
		.map((file) => {
			const lines = read(folder, file).split("\n");
			const first = lines.findIndex((line) => line.startsWith("#"));
			const length = lines
				.slice(first)
				.findIndex((line) => !line.startsWith("#"));
			return lines
				.slice(first, first + length)
				.map((line) => line.replace(/^# ?/, ""))
				.join("\n");
		})
		.filter((header) => /copyright/i.test(header))
		.map((header) => cleanLicenseText(header));
}

const DETECTED = [
	"MIT",
	"Apache-2.0",
	"BSD-3-Clause",
	"BSD-2-Clause",
	"Unlicense",
	"WTFPL",
];

/** The syntax definitions compiled into the binary, one per submodule of their crate. */
async function definitions(tool: Tool): Promise<ToolComponent[]> {
	const { crate, repository, folder, overrides } = config.yazi.definitions;
	const holder = tool.linked.find(({ name }) => name === crate);
	if (!holder) throw new Error(`yazi no longer links ${crate}`);
	const { git } = JSON.parse(
		readFileSync(
			join(dirname(holder.manifest_path), ".cargo_vcs_info.json"),
			"utf8",
		),
	) as { git: { sha1: string } };
	const modules = await githubFile(repository, git.sha1, ".gitmodules");
	const { tree } = JSON.parse(
		await fetchText(
			`https://api.github.com/repos/${repository}/git/trees/${git.sha1}?recursive=1`,
		),
	) as { tree: { path: string; type: string; sha: string }[] };
	const pins = tree.filter(
		(entry) => entry.type === "commit" && entry.path.startsWith(`${folder}/`),
	);
	if (pins.length === 0) throw new Error(`${repository} pins no definition`);
	return Promise.all(
		pins.map(async ({ path, sha }) => {
			const key = path.slice(folder.length + 1);
			const url = new RegExp(`path = ${path}\\n\\s*url = (\\S+)`).exec(modules);
			const home = /github\.com\/([^/]+\/.+?)(?:\.git)?$/.exec(url?.[1] ?? "");
			const override = overrides[key] ?? {};
			const from = override.repository ?? home?.[1];
			if (!from) throw new Error(`${path} has no GitHub address`);
			const source = await githubArchive(from, sha);
			const texts = licenseFiles(source).map((file) => read(source, file));
			if (override.file) {
				const text = read(source, override.file);
				texts.push(override.from ? excerpt(text, override.from) : text);
			}
			if (override.standard) {
				texts.push(await standardText(override.standard));
			}
			if (texts.length > 0) texts.push(...headerTexts(source));
			const license =
				override.license ??
				DETECTED.find((name) => matchesLicense(texts[0] ?? "", name)) ??
				"none stated";
			return {
				name: `${key} syntax definition`,
				version: sha.slice(0, 12),
				license,
				texts,
				note: `Source: https://github.com/${from}`,
			};
		}),
	);
}

/** Every license file of the tool's own source needs an entry, or is its main license. */
function requireOwnFiles(folder: string, additions: Addition[]): void {
	const named = new Set(additions.map((part) => part.tool));
	const missing = licenseFiles(folder).filter(
		(file) => file !== "LICENSE" && !named.has(file),
	);
	if (missing.length > 0) {
		throw new Error(`license files without an entry: ${missing.join(", ")}`);
	}
}

const byName = (a: ToolComponent, b: ToolComponent) =>
	a.name.localeCompare(b.name, "en") || (a.version < b.version ? -1 : 1);

function pinsOf(tool: string): string[] {
	const pins = readFileSync(
		join(repoRoot, `yen-terminal/.${tool}-baseline`),
		"utf8",
	)
		.split("\n")
		.filter((line) =>
			/^(?:upstream_version|source_commit|source_sha256_arm64)=/.test(line),
		);
	if (pins.length < 2) throw new Error(`the ${tool} baseline pins no source`);
	return pins;
}

async function yaziSection(): Promise<ToolSection> {
	const { repository, commit, rust, target, packages, binary, additions } =
		config.yazi;
	const pins = pinsOf("yazi");
	const tag = pins[0]?.split("=")[1] ?? "";
	const tagged = command("git", [
		"ls-remote",
		`https://github.com/${repository}`,
		`refs/tags/${tag}`,
		`refs/tags/${tag}^{}`,
	]);
	if (!tagged.includes(commit)) {
		throw new Error(`${tag} of ${repository} is not ${commit}`);
	}
	const run = await cargo();
	const folder = await githubArchive(repository, commit);
	const crates = linkedCrates(run, join(folder, "Cargo.toml"), {
		packages,
		root: binary,
	});
	const tool = { folder, ...crates };
	requireOwnFiles(folder, additions);
	const parts = [
		...(await Promise.all(
			crates.linked.map((crate) => crateComponent(crate, tool)),
		)),
		...(await standardLibrary(run)),
		...(await Promise.all(additions.map((part) => addition(part, tool)))),
		...(await definitions(tool)),
	];
	const components = new Map(
		parts.map((part) => [crateId(part.name, part.version), part]),
	);
	const compiler = await rustComponent(`rustc-${rust}-${target}`);
	return {
		tool: "yazi",
		pins,
		compiler: `Rust ${rust} (${read(compiler, "git-commit-hash")})`,
		components: [...components.values()].sort(byName),
	};
}

async function zmxSection(): Promise<ToolSection> {
	const { zig, engine, additions } = config.zmx;
	const bundled = readManifest(repoRoot).bundled;
	const libraries = engine.map((key): ToolComponent => {
		const entry = bundled.find((component) => component.key === key);
		if (!entry) throw new Error(`the engine notice has no ${key}`);
		return {
			name: entry.name,
			version: "",
			license: entry.license,
			texts: [],
			section: entry.name,
		};
	});
	const own: Addition = {
		name: "Zig standard library and compiler runtime",
		version: zig,
		license: "MIT",
		url: `https://codeberg.org/ziglang/zig/raw/tag/${zig}/LICENSE`,
	};
	const tool: Tool = { folder: "", linked: [], known: new Map() };
	const parts = await Promise.all(
		[own, ...additions].map((part) => addition(part, tool)),
	);
	return {
		tool: "zmx",
		pins: pinsOf("zmx"),
		compiler: `Zig ${zig}`,
		components: [...parts, ...libraries].sort(byName),
	};
}

/** Why a part cannot ship as it is, or null. Gives an accepted part its note and text. */
function settle(part: ToolComponent): string | null {
	const accepted = config.yazi.accepted[crateId(part.name, part.version)];
	if (accepted?.license === part.license) {
		part.note = accepted.note ?? part.note;
		if (part.texts.length === 0 && accepted.statement) {
			part.texts = [accepted.statement];
		}
		return part.texts.length > 0 ? null : "no text";
	}
	const refused = licenseProblem(part.license);
	if (refused) return refused;
	if (part.section) return null;
	const matched = licenseChoices(part.license).every((names) =>
		names.some((name) => part.texts.some((text) => matchesLicense(text, name))),
	);
	return matched ? null : `no text matches its license "${part.license}"`;
}

/** Texts that differ only in line breaks and spaces become one text. */
function shareTexts(sections: ToolSection[]): void {
	const first = new Map<string, string>();
	for (const part of sections.flatMap((section) => section.components)) {
		const texts = part.texts.map((text) => {
			const key = text.replace(/\s+/g, " ");
			const shared = first.get(key) ?? text;
			first.set(key, shared);
			return shared;
		});
		part.texts = [...new Set(texts)];
	}
}

async function main(): Promise<void> {
	mkdirSync(cache, { recursive: true });
	const sections = [await yaziSection(), await zmxSection()];
	shareTexts(sections);
	const issues: string[] = [];
	for (const { tool, components } of sections) {
		for (const part of components) {
			const issue = settle(part);
			if (!issue) continue;
			part.texts = [];
			issues.push(`${tool}: ${part.name} ${part.version}: ${issue}`);
		}
	}
	writeFileSync(
		join(repoRoot, TOOL_LIBRARIES_NOTICE),
		renderToolLibraries(sections),
	);
	for (const { tool, components } of sections) {
		console.log(`[tool libraries] ${tool}: ${components.length} components`);
	}
	for (const issue of issues) console.error(`[tool libraries] ${issue}`);
	if (issues.length > 0) process.exit(1);
}

await main();
