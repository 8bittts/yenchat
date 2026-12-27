/** This process's environment without the names of the YEN pane that started it, which a release refuses. */
export function outerEnvironment(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const name of Object.keys(env))
		if (/^_?YEN_/.test(name)) delete env[name];
	return env;
}
