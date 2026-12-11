// The environment a shared-Mac launch of a verify copy must carry
// (`_docs/16-rebuild.md` → State isolation). It comes from the committed
// isolation record's `harness.shared_mac.env`, with `<fixture-home>` replaced
// by the run's fixture home, and the launch is refused unless every variable
// points inside that home and the config file it names exists.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const RECORD = "rebuild/isolation/state-isolation.json";
const PLACEHOLDER = "<fixture-home>";

/**
 * Names the harness puts into the launch environment.
 * A name the app adds is not in this set.
 */
export function injectedLaunchNames(
	template: Record<string, string>,
	extra: readonly string[],
): Set<string> {
	return new Set([...Object.keys(template), ...extra]);
}

/** The shared-Mac variables from the isolation record, still with `<fixture-home>`. */
export function sharedMacTemplate(root: string): Record<string, string> {
	const record = JSON.parse(readFileSync(join(root, RECORD), "utf8")) as {
		harness?: { shared_mac?: { env?: Record<string, string> } };
	};
	const env = record.harness?.shared_mac?.env ?? {};
	if (Object.keys(env).length === 0)
		throw new Error(`${RECORD} lists no shared-Mac environment`);
	return env;
}

/** The template with the fixture home filled in. */
export function fixtureEnvironment(
	template: Record<string, string>,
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
	template: Record<string, string>,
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
	template: Record<string, string>,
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
