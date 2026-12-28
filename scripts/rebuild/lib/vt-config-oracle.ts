import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { availableParallelism, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { ENGINE_DIR } from "../../lib/third-party-components";
import { REPO_ROOT } from "./host";
import { type Case, THEMES } from "./vt-config-cases";

const FRAMEWORKS =
	"AppKit Carbon CoreText CoreGraphics CoreVideo IOKit IOSurface Metal MetalKit QuartzCore UniformTypeIdentifiers";

/** Bytes travel as Latin-1 text, because a configuration need not be UTF-8. */
const account = userInfo();

const SUPPORT = "Library/Application Support/com.yenchat.yen";

const bytes = (text: string) => Buffer.from(text, "latin1");

export interface Answer {
	/** Values by key, only for keys that differ from an empty configuration. */
	out: Record<string, string[]>;
	/** Errors as `file:line:key: message`. A crash of the engine has no error of its own. */
	err: string[] | "crash";
}

/** The pinned engine, linked from the framework that the host app links. */
export class Oracle {
	// The temporary folder has 2 names, and Foundation and the file system would each show another one.
	readonly root = mkdtempSync("/Users/Shared/yen-config-");
	private readonly program = join(this.root, "oracle");
	private readonly home = join(this.root, "home");
	private base = new Map<string, string[]>();
	private count = 0;
	/** The click interval of this Mac, which the first empty file reports. */
	private interval: string | undefined;

	constructor() {
		const kit = join(
			REPO_ROOT,
			ENGINE_DIR,
			"macos/YENKit.xcframework/macos-arm64",
		);
		const built = spawnSync(
			"/usr/bin/xcrun",
			[
				...["clang", "-o", this.program, "-I", join(kit, "Headers")],
				join(REPO_ROOT, "scripts/rebuild/lib/vt-config-oracle.c"),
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

	/** Proves that the engine reads the private home, then keeps its defaults. */
	async prepare(themes = THEMES) {
		const config = join(this.home, SUPPORT, "config.yen");
		mkdirSync(dirname(config), { recursive: true });
		writeFileSync(config, "class = private-home\n");
		const probe = await this.run({ in: "" });
		assert.deepEqual(probe.values.get("class"), ["private-home"]);
		rmSync(config);
		for (const [name, text] of Object.entries(themes))
			this.write(join(this.home, ".themes", name), text);
		const base = await this.run({ in: "" });
		assert.equal(base.values.get("class")?.[0], "");
		this.base = base.values;
	}

	private write(path: string, text: string) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, bytes(text));
	}

	private async run(input: Case) {
		const dir = join(this.root, `case-${this.count++}`);
		const main = join(dir, "yen/config.yen");
		const home = input.support ? join(dir, "home") : this.home;
		const write = (path: string, text: string) =>
			this.write(
				path,
				text.replaceAll("$HOME", () => home),
			);
		write(main, input.in);
		for (const [name, text] of Object.entries(input.files ?? {}))
			write(join(dir, "yen", bytes(name).toString()), text);
		for (const [name, text] of Object.entries(input.support ?? {}))
			write(join(home, SUPPORT, bytes(name).toString()), text);
		const support = `${account.homedir}/${SUPPORT}`;
		const child = spawn(
			"/usr/bin/sandbox-exec",
			[
				"-p",
				`(version 1)(allow default)(deny file* (subpath "${support}"))`,
				this.program,
				"+show-config",
				"--changes-only=false",
				"--no-pager",
			],
			{
				env: {
					NODE_ENV: "test",
					ANSWER: join(dir, "answer"),
					...(!input.support && { CASE: main }),
					CFFIXED_USER_HOME: home,
					HOME: home,
					SHELL: "/opt/shell",
					XDG_CONFIG_HOME: dir,
					YEN_RESOURCES_DIR: join(dir, "resources"),
					YEN_CLI_SUPPORT_ACTIONS: "1",
					...(input.app && { YEN_MAC_LAUNCH_SOURCE: "app" }),
				},
				stdio: ["ignore", "pipe", "ignore"],
				timeout: 60_000,
			},
		);
		const chunks: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
		const status = await new Promise((done) => child.on("close", done));
		const plain = (text: string) =>
			text
				.replaceAll(join(dir, "yen"), "$DIR")
				.replaceAll(home, "$HOME")
				.replaceAll(dir, "$UP")
				.replaceAll(account.homedir, "$ACCOUNT");
		const answer = plain(readFileSync(join(dir, "answer"), "latin1")).split(
			"\n",
		);
		const values = lines(plain(Buffer.concat(chunks).toString("latin1")));
		rmSync(dir, { recursive: true });
		const interval = values.get("click-repeat-interval");
		this.interval ??= interval?.[0];
		if (interval?.[0] === this.interval)
			values.set("click-repeat-interval", ["$CLICK"]);
		// The engine prints no line for no bindings beside an empty key table.
		if (!values.has("keybind")) values.set("keybind", [""]);
		if (values.get("command")?.[0] === account.shell)
			values.set("command", ["$SHELL"]);
		if (status !== 0) return { values, answer: null };
		assert.equal(answer.at(-2), "done", `No answer for ${input.in}`);
		for (const line of answer.filter((line) => /^[a-z]/.test(line))) {
			const [key, value] = line.split(" = ");
			if (key && value) values.set(`${key}#c`, [value]);
		}
		// Reading the default files sets this one again after the files.
		const files = values.get("config-default-files#c")?.[0] === "1";
		values.set("config-default-files", [`${files}`]);
		values.delete("config-default-files#c");
		return { values, answer };
	}

	async ask(input: Case): Promise<Answer> {
		const { values, answer } = await this.run(input);
		if (!answer) return { out: {}, err: "crash" };
		const out: Record<string, string[]> = {};
		for (const [key, value] of values) {
			const base = this.base.get(key) ?? [];
			if (`${value}` === `${base}`) continue;
			out[key] =
				key === "palette" ? value.filter((v, i) => v !== base[i]) : value;
			const added = value.length - base.length;
			if (added > 0 && `${value.slice(0, -added)}` === `${base}`) {
				out[`${key}+`] = value.slice(-added);
				delete out[key];
			}
		}
		const err = answer
			.filter((line) => line.startsWith("! "))
			.map((line) => line.slice(2).replace(/^\$DIR\//, ""));
		return { out, err };
	}

	/** The record that ConfigurationValuesTests.swift reads. */
	async record(cases: Case[], themes = THEMES) {
		await this.prepare(themes);
		const answers = await this.all(cases);
		const base = Object.fromEntries(this.base);
		return {
			themes,
			base,
			cases: cases.map((input, i) => ({ ...input, ...answers[i] })),
		};
	}

	/** Every answer, in the order of the cases. */
	async all(cases: Case[]): Promise<Answer[]> {
		const answers: Answer[] = new Array(cases.length);
		let next = 0;
		const worker = async () => {
			while (next < cases.length) {
				const index = next++;
				const input = cases[index];
				if (input) answers[index] = await this.ask(input);
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(8, availableParallelism()) }, worker),
		);
		return answers;
	}
}

function lines(text: string) {
	const values = new Map<string, string[]>();
	let last: string[] | undefined;
	for (const line of text.split("\n").slice(0, -1)) {
		const match = line.match(/^([a-z][a-z0-9-]*) = (.*)$/s);
		if (!match?.[1]) {
			// A value can hold a decoded line break.
			assert(last?.length, `Unread line: ${line}`);
			last[last.length - 1] += `\n${line}`;
			continue;
		}
		last = values.get(match[1]) ?? [];
		values.set(match[1], last);
		last.push(match[2] ?? "");
	}
	return values;
}
