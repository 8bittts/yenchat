// The plan guard of a harness run (`_docs/16-rebuild.md` → Run guards). A
// run plan names, per backend, the bundle, the fixture home and config, the
// session folder, the PTYs and session sockets it writes, and the provider
// logs its token readers read. The guard refuses the plan before anything
// starts when two backends write one PTY, socket, session folder, fixture or
// bundle; when a fixture path leaves its root after symlinks; when a provider
// or token-reader path resolves into the operator's home; when the fixture
// config does not turn the update feed off, or a config-file it loads leaves
// the fixture home; or when the environment misses a variable of the
// shared-Mac list.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { launchIsolationProblems, SHARED_MAC_ENV } from "./isolated-launch";
import { installedApps } from "./run-guard-target";

/** The operator's own account, or a disposable guest. */
export const HOSTS = ["shared_mac", "vm"] as const;
export type Host = (typeof HOSTS)[number];

export interface Backend {
	name: string;
	bundle: string;
	fixture_home: string;
	config: string;
	session_dir: string;
	ptys: string[];
	session_sockets: string[];
	provider_logs: string[];
	env: Record<string, string>;
}

export interface RunPlan {
	host: Host;
	operator_home: string;
	backends: Backend[];
}

export interface PlanRequirements {
	configKeys: Record<string, string>;
	/** The shared-Mac variables with `<fixture-home>`; empty for a guest. */
	env: Readonly<Record<string, string>>;
}

/**
 * What the fixture config and environment of a run must hold. The update feed
 * is off everywhere; a saved window of a shared Mac would open the operator's.
 */
export function planRequirements(host: Host): PlanRequirements {
	if (host === "vm") return { configKeys: { "auto-update": "off" }, env: {} };
	return {
		configKeys: { "auto-update": "off", "window-save-state": "never" },
		env: SHARED_MAC_ENV,
	};
}

/** A path with every symlink of its existing part resolved. */
export function resolveReal(path: string): string {
	const absolute = resolve(path);
	if (existsSync(absolute)) return realpathSync(absolute);
	const parent = dirname(absolute);
	if (parent === absolute) return absolute;
	return join(resolveReal(parent), basename(absolute));
}

function within(root: string, path: string): boolean {
	return path === root || path.startsWith(`${root}/`);
}

function overlaps(a: string, b: string): boolean {
	return within(a, b) || within(b, a);
}

/** The last value each key is given in a config file; comments and blank lines ignored. */
export function configValues(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		const at = line.indexOf("=");
		if (at <= 0) continue;
		out.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
	}
	return out;
}

/** Append each required key the config does not already end with. */
export function configWithRequiredKeys(
	text: string,
	keys: Record<string, string>,
): string {
	const values = configValues(text);
	const missing = Object.entries(keys)
		.filter(([key, value]) => values.get(key) !== value)
		.map(([key, value]) => `${key} = ${value}\n`);
	const base = text === "" || text.endsWith("\n") ? text : `${text}\n`;
	return base + missing.join("");
}

type Writer = { backend: string; kind: string; path: string };

function writers(backend: Backend): Writer[] {
	const of = (kind: string, paths: string[]) =>
		paths.map((path) => ({
			backend: backend.name,
			kind,
			path: kind === "PTY" ? resolve(path) : resolveReal(path),
		}));
	return [
		...of("PTY", backend.ptys),
		...of("session socket", backend.session_sockets),
		...of("session folder", [backend.session_dir]),
		...of("fixture home", [backend.fixture_home]),
		...of("bundle", [backend.bundle]),
	];
}

function sharedWriterProblems(backends: Backend[]): string[] {
	const problems: string[] = [];
	const all = backends.flatMap(writers);
	for (const [i, a] of all.entries())
		for (const b of all.slice(i + 1)) {
			if (a.backend === b.backend) continue;
			const nested = a.kind !== "PTY" && b.kind !== "PTY";
			if (a.path === b.path || (nested && overlaps(a.path, b.path)))
				problems.push(
					`backends ${a.backend} and ${b.backend} both write ${b.path} (${a.kind}, ${b.kind})`,
				);
		}
	return problems;
}

function fixturePaths(backend: Backend): [string, string][] {
	const envPaths = Object.entries(backend.env)
		.filter(([, value]) => isAbsolute(value))
		.map(([name, value]): [string, string] => [`env ${name}`, value]);
	return [
		["config", backend.config],
		["session folder", backend.session_dir],
		...backend.session_sockets.map((p): [string, string] => [
			"session socket",
			p,
		]),
		...backend.provider_logs.map((p): [string, string] => ["provider log", p]),
		...envPaths,
	];
}

/** Paths that leave the fixture or reach the operator's home. */
function locationProblems(backend: Backend, plan: RunPlan): string[] {
	const problems: string[] = [];
	const home = resolveReal(plan.operator_home);
	if (
		installedApps(plan.operator_home)
			.map(resolveReal)
			.includes(resolveReal(backend.bundle))
	)
		problems.push(`bundle ${backend.bundle} is the installed app`);
	const root = resolveReal(backend.fixture_home);
	if (overlaps(home, root))
		problems.push(
			`fixture home ${backend.fixture_home} and the operator's home overlap`,
		);
	for (const path of backend.provider_logs)
		if (within(home, resolveReal(path)))
			problems.push(`provider log ${path} resolves into the operator's home`);
	for (const [label, path] of fixturePaths(backend))
		if (!within(root, resolveReal(path)))
			problems.push(`${label} ${path} resolves outside the fixture home`);
	return problems;
}

/**
 * The files that a config's `config-file` lines name: a leading `?` and
 * surrounding quotes removed, an empty reset skipped. The engine resolves a
 * path against the including file's folder and `~/` against HOME.
 */
function includePaths(file: string, text: string, home: string): string[] {
	const out: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		const at = line.indexOf("=");
		if (at < 0 || line.startsWith("#")) continue;
		if (line.slice(0, at).trim() !== "config-file") continue;
		let value = line.slice(at + 1).trim();
		if (value.startsWith("?")) value = value.slice(1);
		if (value.length > 1 && value.startsWith('"') && value.endsWith('"'))
			value = value.slice(1, -1);
		if (value === "") continue;
		out.push(
			value.startsWith("~/")
				? join(home, value.slice(2))
				: resolve(dirname(file), value),
		);
	}
	return out;
}

/** Each required key that an included config gives another value. */
function changedKeys(text: string, needs: PlanRequirements): string[] {
	const values = configValues(text);
	return Object.entries(needs.configKeys)
		.filter(([key, value]) => (values.get(key) ?? value) !== value)
		.map(([key, value]) => `${key} = ${value}`);
}

/**
 * Every file the fixture config loads through `config-file`, followed into the
 * included files that exist, must stay inside the fixture home and keep each
 * required key, because the engine loads it after the file that names it. HOME
 * is the operator's home when the plan does not set it.
 */
function includeProblems(
	backend: Backend,
	plan: RunPlan,
	needs: PlanRequirements,
): string[] {
	const root = resolveReal(backend.fixture_home);
	const home = backend.env.HOME ?? plan.operator_home;
	const problems: string[] = [];
	const seen = new Set<string>();
	const queue = [backend.config];
	for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
		if (seen.has(file) || !existsSync(file)) continue;
		seen.add(file);
		const text = readFileSync(file, "utf8");
		if (file !== backend.config)
			problems.push(
				...changedKeys(text, needs).map(
					(setting) => `config-file ${file} does not keep ${setting}`,
				),
			);
		const named = includePaths(file, text, home);
		const inside = named.filter((path) => within(root, resolveReal(path)));
		queue.push(...inside);
		problems.push(
			...named
				.filter((path) => !inside.includes(path))
				.map(
					(path) =>
						`config-file ${path} in ${file} resolves outside the fixture home`,
				),
		);
	}
	return problems;
}

/** The fixture config must exist, be the file YEN_CONFIG_PATH names, and hold each required key. */
function configProblems(backend: Backend, needs: PlanRequirements): string[] {
	const configVar = backend.env.YEN_CONFIG_PATH;
	const problems =
		configVar !== undefined &&
		resolveReal(configVar) !== resolveReal(backend.config)
			? ["YEN_CONFIG_PATH names another file than the plan's config"]
			: [];
	if (!existsSync(backend.config))
		return [...problems, `config ${backend.config} does not exist`];
	const values = configValues(readFileSync(backend.config, "utf8"));
	for (const [key, value] of Object.entries(needs.configKeys))
		if (values.get(key) !== value)
			problems.push(`config ${backend.config} does not set ${key} = ${value}`);
	return problems;
}

function backendProblems(
	backend: Backend,
	plan: RunPlan,
	needs: PlanRequirements,
): string[] {
	const envProblems =
		Object.keys(needs.env).length > 0
			? launchIsolationProblems(backend.env, needs.env, backend.fixture_home)
			: [];
	return [
		...locationProblems(backend, plan),
		...configProblems(backend, needs),
		...includeProblems(backend, plan, needs),
		...envProblems,
	].map((problem) => `${backend.name}: ${problem}`);
}

/** Every reason the plan could let a run share a writer or reach the operator's state. */
export function planProblems(plan: RunPlan, needs: PlanRequirements): string[] {
	if (!HOSTS.includes(plan.host)) return [`unknown host ${plan.host}`];
	if (plan.backends.length === 0) return ["the plan names no backend"];
	const names = plan.backends.map((b) => b.name);
	const problems = names
		.filter((name, i) => names.indexOf(name) !== i)
		.map((name) => `backend name ${name} is used twice`);
	problems.push(...sharedWriterProblems(plan.backends));
	for (const backend of plan.backends)
		problems.push(...backendProblems(backend, plan, needs));
	return problems;
}
