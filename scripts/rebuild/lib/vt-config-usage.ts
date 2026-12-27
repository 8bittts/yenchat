// bun scripts/rebuild/lib/vt-config-usage.ts writes the table of who reads each setting today.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { ENGINE_DIR } from "../../lib/third-party-components";
import { REPO_ROOT } from "./host";
import { configFields } from "./vt-config-keys";

export const USAGE_FILE = "rebuild/vt-config-usage.json";

const HOST = [
	"yen-app/inherited/macos/Sources/YEN/Ghostty.Config.swift",
	"yen-terminal/overlays/macos/Sources/YEN/EngineBoundary.swift",
];

/** Loading the files uses these up. No later code reads them. */
const LOADING = /^(theme|config-file|config-default-files|link-url)$/;

type Use = "pane" | "host" | "loading" | "not on macOS";

export interface Usage {
	use: Use[];
	/** Engine files outside src/config, relative to src, and host files. */
	read: string[];
}

const code = (path: string) =>
	readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, "");

function engineFiles() {
	const root = join(REPO_ROOT, ENGINE_DIR, "src");
	return [...new Glob("**/*.zig").scanSync(root)]
		.filter((name) => !/^(config|cli|build|benchmark)\//.test(name))
		.sort()
		.map((name) => ({ name, text: code(join(root, name)) }));
}

const isGtk = (name: string) => /^(apprt\/gtk\/|os\/cgroup)/.test(name);

/** Where the engine and the host read each key, by a search of their sources. */
export function configUsage(): Record<string, Usage> {
	const engine = engineFiles();
	const host = HOST.map((name) => ({
		name,
		text: code(join(REPO_ROOT, name)),
	}));
	return Object.fromEntries(
		configFields().map(({ key }) => {
			const field = key.includes("-")
				? new RegExp(`\\.@"${key}"`)
				: new RegExp(`onfig(_ptr)?\\.${key}\\b`);
			const inEngine = engine.filter(({ text }) => field.test(text));
			const inHost = host.filter(({ text }) => text.includes(`"${key}"`));
			const pane = inEngine.filter(({ name }) => !isGtk(name));
			const use: Use[] = [];
			if (pane.length > 0) use.push("pane");
			if (inHost.length > 0) use.push("host");
			if (LOADING.test(key)) use.push("loading");
			if (use.length === 0) {
				assert(inEngine.length > 0, `Nothing reads ${key}`);
				use.push("not on macOS");
			}
			const mac = use[0] === "not on macOS" ? inEngine : [...pane, ...inHost];
			return [key, { use, read: mac.map(({ name }) => name) }];
		}),
	);
}

if (import.meta.main)
	writeFileSync(
		join(REPO_ROOT, USAGE_FILE),
		`${JSON.stringify(configUsage(), null, "\t")}\n`,
	);
