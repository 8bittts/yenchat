import {
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { CANDIDATE_TOOLCHAIN } from "./candidate-root-build";
import { mustRun, REPO_ROOT } from "./host";

export function buildHistoryDecoder(work: string): string {
	const version = mustRun("zig", ["version"]).trim();
	if (version !== CANDIDATE_TOOLCHAIN.zig)
		throw new Error(`Unsupported decoder toolchain: ${version}`);
	const floor = /^YEN_MIN_MACOS=(\d+\.\d+)$/m.exec(
		readFileSync(join(REPO_ROOT, "yen-cli/lib/macos-version.sh"), "utf8"),
	)?.[1];
	if (!floor) throw new Error("Missing deployment target");
	const dir = mkdtempSync(join(work, "history-"));
	try {
		const out = join(dir, "yen-zstd");
		mustRun(
			"zig",
			[
				"build-exe",
				join(REPO_ROOT, "scripts/lib/yen-zstd.zig"),
				"-O",
				"ReleaseSafe",
				"-fstrip",
				"-lc",
				"-target",
				`aarch64-macos.${floor}`,
				"-mcpu",
				"baseline",
				"--cache-dir",
				join(work, "decoder-cache"),
				"--global-cache-dir",
				join(work, "decoder-global"),
				`-femit-bin=${out}`,
			],
			{ cwd: dir },
		);
		const file = statSync(out);
		if (!file.isFile() || !file.size || !(file.mode & 0o111))
			throw new Error("Missing history decoder executable");
		const binary = join(work, "yen-zstd");
		renameSync(out, binary);
		return binary;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const work = process.argv[2];
	if (!work || process.argv.length !== 3)
		throw new Error("Expected a decoder scratch directory");
	buildHistoryDecoder(work);
}
