import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = process.cwd();
const zshIntegrationPath = join(
	repoRoot,
	"yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh",
);
const bashIntegrationPath = join(
	repoRoot,
	"yen-terminal/customizations/shell-integration/bash/yen-integration.bash",
);
const yenBinPath = join(repoRoot, "yen-cli/bin/yen");

function withSandbox(
	run: (ctx: {
		binDir: string;
		cmdDir: string;
		libDir: string;
		logFile: string;
		root: string;
	}) => void,
) {
	const root = mkdtempSync(join(tmpdir(), "yen-cli-alias-"));
	const binDir = join(root, "bin");
	const cmdDir = join(root, "commands", "core");
	const libDir = join(root, "lib");
	const logFile = join(root, "calls.log");

	mkdirSync(binDir, { recursive: true });
	mkdirSync(cmdDir, { recursive: true });
	mkdirSync(libDir, { recursive: true });

	writeFileSync(join(libDir, "init.sh"), "#!/bin/bash\n", "utf8");
	writeFileSync(logFile, "", "utf8");

	writeFileSync(
		join(binDir, "yen"),
		`#!/bin/bash
printf 'yen\\t%s\\n' "$*" >> "${logFile}"
`,
		"utf8",
	);
	chmodSync(join(binDir, "yen"), 0o755);

	try {
		run({ binDir, cmdDir, libDir, logFile, root });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function readLog(logFile: string): string[] {
	const raw = readFileSync(logFile, "utf8").trim();
	return raw ? raw.split(/\r?\n/) : [];
}

describe("CLI alias parity guards", () => {
	test("usage help advertises the main alias families without alias boilerplate", () => {
		const res = spawnSync(yenBinPath, [], {
			cwd: repoRoot,
			encoding: "utf8",
			env: process.env,
		});
		const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;

		expect(res.status).toBe(0);
		expect(output).toContain("browse (files, fm)");
	});

	test("shell integrations route representative aliases back through the YEN CLI", () => {
		withSandbox(({ binDir, logFile }) => {
			const commonEnv = {
				...process.env,
				HOME: join(binDir, ".."),
			};

			const zshScript = `
YEN_BIN_DIR=${JSON.stringify(binDir)}
source ${JSON.stringify(zshIntegrationPath)}
files repo
monitor --cpu
fast --brief
gitlazy status
`;
			const zshRes = spawnSync("zsh", ["-f", "-c", zshScript], {
				cwd: repoRoot,
				encoding: "utf8",
				env: commonEnv,
			});
			expect(zshRes.status).toBe(0);

			const bashScript = `
YEN_BIN_DIR=${JSON.stringify(binDir)}
source ${JSON.stringify(bashIntegrationPath)}
fm docs
fetch --logo
fast --logo
gityen diff
`;
			const bashRes = spawnSync(
				"bash",
				["--noprofile", "--norc", "-ic", bashScript],
				{
					cwd: repoRoot,
					encoding: "utf8",
					env: commonEnv,
				},
			);
			expect(bashRes.status).toBe(0);

			const log = readLog(logFile);
			expect(log).toContain("yen\tbrowse repo");
			expect(log).toContain("yen\tmonitor --cpu");
			expect(log).toContain("yen\tgitlazy status");
			expect(log).toContain("yen\tbrowse docs");
			expect(log).toContain("yen\tfetch --logo");
			expect(log).toContain("yen\tfast --brief");
			expect(log).toContain("yen\tfast --logo");
			expect(log).toContain("yen\tgityen diff");
			expect(log.every((entry) => entry.startsWith("yen\t"))).toBe(true);
		});
	});

	test("shell integrations shadow retired companion commands with a consistent error", () => {
		withSandbox(({ binDir, logFile }) => {
			const commonEnv = {
				...process.env,
				HOME: join(binDir, ".."),
			};

			const zshScript = `
YEN_BIN_DIR=${JSON.stringify(binDir)}
source ${JSON.stringify(zshIntegrationPath)}
chat
`;
			const zshRes = spawnSync("zsh", ["-f", "-c", zshScript], {
				cwd: repoRoot,
				encoding: "utf8",
				env: commonEnv,
			});
			expect(zshRes.status).toBe(127);
			expect(zshRes.stderr).toContain(
				"chat: retired YEN companion command; use the dedicated app or current workflow instead",
			);

			const bashScript = `
YEN_BIN_DIR=${JSON.stringify(binDir)}
source ${JSON.stringify(bashIntegrationPath)}
calendar
`;
			const bashRes = spawnSync(
				"bash",
				["--noprofile", "--norc", "-ic", bashScript],
				{
					cwd: repoRoot,
					encoding: "utf8",
					env: commonEnv,
				},
			);
			expect(bashRes.status).toBe(127);
			expect(bashRes.stderr).toContain(
				"calendar: retired YEN companion command; use the dedicated app or current workflow instead",
			);

			const unexpectedDelegates = readLog(logFile).filter(
				(entry) => !entry.startsWith("yen\tide detect --cached --format env"),
			);
			expect(unexpectedDelegates).toEqual([]);
		});
	});
});
