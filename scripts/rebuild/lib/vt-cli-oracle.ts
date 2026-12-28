import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { ENGINE_DIR } from "../../lib/third-party-components";
import { REPO_ROOT } from "./host";
import type { CliCase } from "./vt-cli-cases";
import { CRASH_HELP, GUIDE_LINK, linkHelp } from "./vt-cli-help";

const FRAMEWORKS =
	"AppKit Carbon CoreText CoreGraphics CoreVideo IOKit IOSurface Metal MetalKit QuartzCore UniformTypeIdentifiers";

/** The program returns this when the arguments name no action. */
const NO_ACTION = 200;
/** It returns this when its terminal failed. */
const NO_TERMINAL = 201;

/** Ends each step in the output of a case with keys. */
export const STEP = "\x1e";
/** Starts a step that draws no frame. */
export const SILENT = "\x1d";

export interface CliAnswer {
	/** `null` when the arguments name no action. */
	status: number | null;
	out: string;
	err: string;
	/** How many lines a terminal got, when `out` has only the first and last of them. */
	lines?: number;
	/** The files that the case reads after the run. `null` when one is absent. */
	after?: Record<string, string | null>;
}

const LONG = 20_000;

/** A long output is kept as its digest: the Swift side prints its own on a difference. */
const kept = (text: string) =>
	text.length < LONG
		? text
		: `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** The Swift side draws what a terminal gets, so a digest does not help there. */
const ends = (text: string) => {
	const lines = text.split("\r\n");
	return text.length < LONG
		? { out: text }
		: {
				out: [...lines.slice(0, 8), ...lines.slice(-8)].join("\r\n"),
				lines: lines.length,
			};
};

/** `$NOW-60` is the time of one minute ago. */
const aged = (text: string) =>
	text.replace(/\$NOW-(\d+)/g, (_, age) =>
		String(Math.floor(Date.now() / 1000) - Number(age)),
	);

/** Takes the parts that change with each run out of an answer. */
const steady = (text: string) =>
	text
		.replace(CRASH_HELP.engine, CRASH_HELP.yen)
		.replace(GUIDE_LINK.engine, GUIDE_LINK.yen)
		// This one follows the mouse settings of the account.
		.replace(
			/^(click-repeat-interval = )[1-9]\d*$/m,
			(_, key) => `${key}$CLICK`,
		)
		.replace(/yen-ssh-[\w-]{22}/g, "yen-ssh-ID")
		.replace(/\|(1[789]|9)\d{8}\|/g, "|$NOW|")
		.replace(/20[0-4]\d-\d\d-\d\dT[\d:]{8}Z/g, "$DATE")
		.replace(/ \d+s ago\)/g, " $S ago)");

/** The engine writes its cache in the order of a hash map. */
const ordered = (name: string, text: string) =>
	name.endsWith("/ssh_cache") ? text.split("\n").sort().join("\n") : text;

/** The `+actions` of the pinned engine, linked as the host app links it. */
export class CliOracle {
	readonly root = realpathSync(mkdtempSync(join(tmpdir(), "yen-cli-")));
	private count = 0;
	private readonly reference: boolean;

	/** `program` is an app's executable. Without one, the engine in the mirror is linked. */
	constructor(private readonly program = "") {
		this.reference = !program;
		if (program) return;
		this.program = join(this.root, "oracle");
		const kit = join(
			REPO_ROOT,
			ENGINE_DIR,
			"macos/YENKit.xcframework/macos-arm64",
		);
		const built = spawnSync(
			"/usr/bin/xcrun",
			[
				...["clang", "-o", this.program, "-I", join(kit, "Headers")],
				join(REPO_ROOT, "scripts/rebuild/lib/vt-cli-oracle.c"),
				...[join(kit, "libyen-internal.a"), "-lc++"],
				...FRAMEWORKS.split(" ").flatMap((name) => ["-framework", name]),
			],
			{ encoding: "utf8" },
		);
		assert.equal(built.status, 0, built.stderr);
	}

	close() {
		rmSync(this.root, { recursive: true, force: true });
	}

	/** Proves that the engine reads the private home and not the account's. */
	async prepare() {
		const answer = await this.run({
			args: ["+validate-config"],
			files: {
				"Library/Application Support/com.yenchat.yen/config.yen":
					"private-home = 1\n",
			},
		});
		assert.equal(
			answer.out,
			"$HOME/Library/Application Support/com.yenchat.yen/config.yen:1:private-home: unknown field\n",
		);
	}

	async run(input: CliCase): Promise<CliAnswer> {
		const home = join(this.root, `home-${this.count++}`);
		mkdirSync(join(home, "tmp"), { recursive: true });
		for (const [name, text] of Object.entries(input.files ?? {})) {
			mkdirSync(dirname(join(home, name)), { recursive: true });
			writeFileSync(join(home, name), aged(text.replaceAll("$HOME", home)), {
				mode: text.startsWith("#!") ? 0o755 : 0o644,
			});
		}
		for (const [name, age] of Object.entries(input.ages ?? {})) {
			const time = Date.now() / 1000 - age;
			utimesSync(join(home, name), time, time);
		}
		const expand = (text: string) => text.replaceAll("$HOME", home);
		const account = userInfo().homedir;
		const denied = [
			`${account}/Library/Application Support/com.yenchat.yen`,
			`${account}/.config/yen`,
			`${account}/.local/state/yen`,
			`${account}/.ssh`,
		].map((path) => `(deny file* (subpath "${path}"))`);
		const child = spawn(
			"/usr/bin/sandbox-exec",
			[
				...["-p", `(version 1)(allow default)${denied.join("")}`],
				...[this.program, ...input.args.map(expand)],
			],
			{
				cwd: home,
				env: {
					NODE_ENV: "test",
					CFFIXED_USER_HOME: home,
					HOME: home,
					PATH: "/usr/bin:/bin",
					SHELL: "/bin/zsh",
					TMPDIR: join(home, "tmp"),
					XDG_CACHE_HOME: join(home, ".cache"),
					XDG_CONFIG_HOME: join(home, ".config"),
					XDG_STATE_HOME: join(home, ".local/state"),
					...(input.columns ? { ORACLE_COLUMNS: `${input.columns}` } : {}),
					...(input.rows ? { ORACLE_ROWS: `${input.rows}` } : {}),
					...(input.steps ? { ORACLE_STEPS: input.steps.join(STEP) } : {}),
					...Object.fromEntries(
						Object.entries(input.env ?? {}).map(([k, v]) => [k, expand(v)]),
					),
				},
				stdio: ["ignore", "pipe", "pipe"],
				timeout: 60_000,
			},
		);
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
		const status = await new Promise<number | null>((done) =>
			child.on("close", done),
		);
		assert(status !== null, `A signal ended ${input.args.join(" ")}`);
		assert(status !== NO_TERMINAL, `No terminal: ${input.args.join(" ")}`);
		// Foundation drops the /private of a temporary folder.
		const plain = (text: string) =>
			steady(
				text
					.replaceAll(home, "$HOME")
					.replaceAll(home.replace(/^\/private/, ""), "$HOME"),
			);
		const answer: CliAnswer = {
			status: status === NO_ACTION ? null : status,
			out: plain(Buffer.concat(out).toString("utf8")),
			err: plain(Buffer.concat(err).toString("utf8")),
		};
		if (
			this.reference &&
			(input.args[0] === "+explain-config" || input.args[0] === "+show-config")
		)
			answer.out = linkHelp(answer.out);
		if (input.read)
			answer.after = Object.fromEntries(
				input.read.map((name) => {
					const path = join(home, name);
					return [
						name,
						existsSync(path)
							? ordered(name, plain(readFileSync(path, "utf8")))
							: null,
					];
				}),
			);
		rmSync(home, { recursive: true });
		return answer;
	}

	async all(cases: CliCase[]) {
		return (await this.each(cases)).map((answer) =>
			answer.columns
				? { ...answer, ...ends(answer.out) }
				: { ...answer, out: kept(answer.out) },
		);
	}

	async each(cases: CliCase[]) {
		const answers: (CliCase & CliAnswer)[] = new Array(cases.length);
		let next = 0;
		const worker = async () => {
			while (next < cases.length) {
				const index = next++;
				const input = cases[index];
				if (!input) continue;
				answers[index] = { ...input, ...(await this.run(input)) };
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(4, availableParallelism()) }, worker),
		);
		return answers;
	}
}
