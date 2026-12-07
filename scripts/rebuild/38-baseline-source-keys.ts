// Add the config keys the docs dump cannot print to the Ghostty feature
// baseline (`_docs/16-rebuild.md` → Ghostty feature baseline), without the app
// binaries the full capture needs.
//
// `+show-config --default --docs` prints a key only when its formatter writes
// a line, so a key whose default formats to nothing has no row on either side
// (quick-terminal-size, and link, which cannot be set). The capture
// (`20-baseline-capture.ts`) now joins `Config.zig` with the dump itself; this
// script applies the same join to the committed capture:
//   - Ghostty: `Config.zig` and the Swift config readers at the engine pin, read
//     from a clone with `--ghostty-repo`; the file must match the digest the
//     upstream surface record holds.
//   - YEN: the generated mirror's `Config.zig` and Swift, whose digests must
//     equal their `source-files` rows, so they are the reference app's sources.
// It replaces earlier source rows, keeps every captured row, and updates the
// counts and set digests of `rebuild/captures/baseline-capture.json`.
//
// Usage: bun scripts/rebuild/38-baseline-source-keys.ts --ghostty-repo <clone> [--check]

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import {
	GHOSTTY_SET,
	MANIFEST,
	SOURCE_KEY_SOURCE,
	sourceConfigRows,
	swiftReaders,
	YEN_SET,
} from "./20-baseline-capture";
import { sourceOnlyConfigKeys } from "./21-baseline-parse";
import { setRows, writeOrCheck } from "./lib/exit-data";
import { argValue, mustRun, REPO_ROOT, run } from "./lib/host";
import { extractConfigKeys } from "./lib/host-surface";

const CONFIG = "src/config/Config.zig";
const MIRROR = "yen-terminal/ghostty";
const SURFACE_RECORD = "rebuild/host/surface.json";

interface Side {
	side: "ghostty" | "yen";
	set: string;
	setName: string;
	configZig: string;
	readers: (key: string) => string[];
}

function enginePin(root: string): string {
	const ref = JSON.parse(
		readFileSync(join(root, "rebuild/reference.json"), "utf8"),
	) as { engine: { commit: string } };
	return ref.engine.commit;
}

function ghosttySide(root: string, repo: string): Side {
	const pin = enginePin(root);
	const configZig = mustRun("git", ["-C", repo, "show", `${pin}:${CONFIG}`]);
	const record = JSON.parse(
		readFileSync(join(root, SURFACE_RECORD), "utf8"),
	) as { revision: string; sources: Record<string, { sha256: string }> };
	if (
		record.revision !== pin ||
		record.sources[CONFIG]?.sha256 !== sha256(configZig)
	) {
		throw new Error(
			`${CONFIG} at ${pin} does not match the digest in ${SURFACE_RECORD}`,
		);
	}
	const readers = (key: string) => {
		// git grep exits 1 when nothing matches, and higher on an error.
		const result = run("git", [
			"-C",
			repo,
			"grep",
			"-l",
			"-F",
			`"${key}"`,
			pin,
			"--",
			"macos/Sources",
		]);
		if (result.status !== 0 && result.status !== 1) {
			throw new Error(`git grep ${key} failed: ${result.stderr.trim()}`);
		}
		return result.stdout
			.split("\n")
			.filter((line) => line.length > 0)
			.map((line) => line.slice(pin.length + 1))
			.sort();
	};
	return {
		side: "ghostty",
		set: GHOSTTY_SET,
		setName: "baseline-ghostty",
		configZig,
		readers,
	};
}

function yenSide(root: string): Side {
	const mirror = join(root, MIRROR);
	const configZig = readFileSync(join(mirror, CONFIG), "utf8");
	const sources = new Map(
		setRows(root, "source-files")
			.filter((row) => row.root === "mirror")
			.map((row) => [String(row.path), String(row.sha256)]),
	);
	if (sources.get(CONFIG) !== sha256(configZig)) {
		throw new Error(
			`${MIRROR}/${CONFIG} differs from its source-files row; the mirror is not the reference tree`,
		);
	}
	const sourcesDir = join(mirror, "macos/Sources");
	const scan = swiftReaders(sourcesDir);
	const readers = (key: string) => {
		const files = scan(key);
		for (const file of files) {
			const digest = sha256(readFileSync(join(mirror, file)));
			if (sources.get(file) !== digest) {
				throw new Error(
					`${MIRROR}/${file} differs from its source-files row; the mirror is not the reference tree`,
				);
			}
		}
		return files;
	};
	return {
		side: "yen",
		set: YEN_SET,
		setName: "baseline-yen",
		configZig,
		readers,
	};
}

/** The committed rows of one side with its source rows rebuilt from source. */
export function withSourceKeys(
	rows: Row[],
	side: Side["side"],
	configZig: string,
	readers: (key: string) => string[],
): { rows: Row[]; added: Row[] } {
	const captured = rows.filter((row) => row.source !== SOURCE_KEY_SOURCE);
	const dumped = new Set(
		captured
			.filter((row) => row.surface === "config")
			.map((row) => String(row.name)),
	);
	const added = sourceConfigRows(
		side,
		sourceOnlyConfigKeys(configZig, extractConfigKeys(configZig), dumped),
		readers,
	);
	return { rows: [...captured, ...added], added };
}

function surfaceCounts(rows: Row[], previous: Record<string, number>) {
	const out: Record<string, number> = {};
	for (const surface of Object.keys(previous))
		out[surface] = rows.filter((row) => row.surface === surface).length;
	return out;
}

function main(): void {
	const repo = argValue("--ghostty-repo");
	if (!repo) throw new Error("--ghostty-repo <clone> is required");
	const check = process.argv.includes("--check");
	const record = JSON.parse(
		readFileSync(join(REPO_ROOT, MANIFEST), "utf8"),
	) as Record<string, unknown> & {
		ghostty: { counts: Record<string, number> };
		yen: { counts: Record<string, number> };
		sets: Record<string, string>;
	};
	const outputs: [string, string][] = [];
	const summary: string[] = [];
	for (const input of [ghosttySide(REPO_ROOT, repo), yenSide(REPO_ROOT)]) {
		const committed = setRows(REPO_ROOT, input.setName);
		const { rows, added } = withSourceKeys(
			committed,
			input.side,
			input.configZig,
			input.readers,
		);
		const text = canonicalJsonl(rows);
		outputs.push([input.set, text]);
		record[input.side].counts = surfaceCounts(rows, record[input.side].counts);
		record.sets[input.set] = sha256(text);
		summary.push(
			`${input.side}=${added.map((row) => row.name).join(",") || "none"}`,
		);
	}
	outputs.push([MANIFEST, canonicalJson(record)]);
	const stale = writeOrCheck(REPO_ROOT, outputs, check);
	const verb = check ? "stale" : "written";
	if (check && stale > 0) {
		console.error(
			`FAIL|baseline-source-keys|${summary.join(" ")} stale=${stale}`,
		);
		process.exit(1);
	}
	console.log(`RAN|baseline-source-keys|${summary.join(" ")} ${verb}=${stale}`);
}

if (import.meta.main) main();
