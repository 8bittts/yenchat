// Runs the `+actions` of an executable in a private home, and keeps each answer without what changes from run to run.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";

/** One run of the app's executable in a private home. `$HOME` stands for that home everywhere. */
export interface CliCase {
	args: string[];
	env?: Record<string, string>;
	/** Runs on a terminal of this many columns. The answer is then what the terminal gets. */
	columns?: number;
	/** The rows of that terminal, 60 without a value. */
	rows?: number;
	/** What a person types there, one step for each frame. */
	steps?: string[];
	/** Files below the home, written before the run. */
	files?: Record<string, string>;
	/** Files below the home whose text after the run belongs to the answer. */
	read?: string[];
}

export interface CliAnswer {
	/** `null` when the arguments name no action, and an app would open a window. */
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

/** An executable and the private homes of its runs. */
export class CliHome {
	readonly root = realpathSync(mkdtempSync(join(tmpdir(), "yen-cli-")));
	private count = 0;

	constructor(
		protected program: string,
		private readonly defaults: Record<string, string> = {},
	) {}

	close() {
		rmSync(this.root, { recursive: true, force: true });
	}

	/** Proves that the program reads the private home and not the account's. */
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

	protected environment(_: CliCase): Record<string, string> {
		return this.defaults;
	}

	protected steady(text: string) {
		return steady(text);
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
		const expand = (text: string) => text.replaceAll("$HOME", home);
		const account = userInfo().homedir;
		const denied = [
			`${account}/Library/Application Support/com.yenchat.yen`,
			`${account}/Library/Logs/DiagnosticReports`,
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
					...Object.fromEntries(
						Object.entries({
							...this.environment(input),
							...input.env,
						}).map(([key, value]) => [key, expand(value)]),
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
		// Foundation drops the /private of a temporary folder.
		const plain = (text: string) =>
			this.steady(
				text
					.replaceAll(home, "$HOME")
					.replaceAll(home.replace(/^\/private/, ""), "$HOME"),
			);
		const answer: CliAnswer = {
			status,
			out: plain(Buffer.concat(out).toString("utf8")),
			err: plain(Buffer.concat(err).toString("utf8")),
		};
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
