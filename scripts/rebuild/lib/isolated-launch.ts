// The environment a shared-Mac launch of a verify copy must carry
// (`_docs/16-rebuild.md` → State isolation). The launch is refused unless every
// variable points inside the run's fixture home and the config file it names
// exists.

import { existsSync } from "node:fs";

const PLACEHOLDER = "<fixture-home>";
const APP_SUPPORT = `${PLACEHOLDER}/Library/Application Support/com.yenchat.yen`;

/**
 * Every variable that moves a state path of the app, its engine, its CLI or
 * its shell, with `<fixture-home>` for the run's fixture home.
 * `tests/565` derives the names from what the 2.000 sources read.
 */
export const SHARED_MAC_ENV: Readonly<Record<string, string>> = {
	CFFIXED_USER_HOME: PLACEHOLDER,
	HOME: PLACEHOLDER,
	XDG_CACHE_HOME: `${PLACEHOLDER}/.cache`,
	XDG_CONFIG_HOME: `${PLACEHOLDER}/.config`,
	XDG_STATE_HOME: `${PLACEHOLDER}/.local/state`,
	YEN_CLAUDE_BIN: `${PLACEHOLDER}/no-claude`,
	YEN_CONFIG_PATH: `${APP_SUPPORT}/config.yen`,
	YEN_SESSIONS_DIR: `${PLACEHOLDER}/.local/state/yen/zmx`,
	YEN_TOKEN_USAGE_REPORT: `${PLACEHOLDER}/.local/state/yen/token-usage.json`,
	ZDOTDIR: `${PLACEHOLDER}/zdot`,
};

/**
 * Names the harness puts into the launch environment.
 * A name the app adds is not in this set.
 */
export function injectedLaunchNames(
	template: Readonly<Record<string, string>>,
	extra: readonly string[],
): Set<string> {
	return new Set([...Object.keys(template), ...extra]);
}

/** The template with the fixture home filled in. */
export function fixtureEnvironment(
	template: Readonly<Record<string, string>>,
	home: string,
): Record<string, string> {
	return Object.fromEntries(
		Object.entries(template).map(([name, value]) => [
			name,
			value.split(PLACEHOLDER).join(home),
		]),
	);
}

function inside(home: string, value: string | undefined): boolean {
	return (
		value !== undefined && (value === home || value.startsWith(`${home}/`))
	);
}

/** Every reason the environment does not keep the launch inside its fixture. */
export function launchIsolationProblems(
	env: Record<string, string>,
	template: Readonly<Record<string, string>>,
	home: string,
): string[] {
	const problems: string[] = [];
	if (!home.startsWith("/") || home === "/")
		problems.push(`fixture home ${home} is not an absolute folder`);
	for (const name of Object.keys(template).sort()) {
		if (env[name] === undefined) problems.push(`${name} is not set`);
		else if (!inside(home, env[name]))
			problems.push(`${name} points outside the fixture home`);
	}
	const config = env.YEN_CONFIG_PATH;
	if (config !== undefined && inside(home, config) && !existsSync(config))
		problems.push("YEN_CONFIG_PATH names no file");
	return problems;
}

/**
 * The `open --env` arguments for a launch, after the isolation check. Throws
 * instead of returning when the environment would reach the operator's state.
 */
export function isolatedOpenEnv(
	template: Readonly<Record<string, string>>,
	home: string,
	extra: Record<string, string>,
): string[] {
	const env = { ...fixtureEnvironment(template, home), ...extra };
	const problems = launchIsolationProblems(env, template, home);
	if (problems.length > 0)
		throw new Error(`refusing to launch: ${problems.join("; ")}`);
	return Object.keys(env)
		.sort()
		.flatMap((name) => ["--env", `${name}=${env[name]}`]);
}
