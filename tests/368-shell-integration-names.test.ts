import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CliBundle } from "./fixtures/cli-bundle";
import {
	BASH_PREEXEC,
	scratch,
	underScript,
	zshrc,
} from "./fixtures/scripted-pane";

// YEN 2.000 drops every short wrapper and stub that the zsh and bash
// integrations defined for a removed tool or feature (the 2.000 trim list).
// A removed bare name gets no stub, so the user's own function, alias or PATH
// program of that name runs. A new pane starts no `yen` at startup or on `cd`,
// and the only names it adds for the user are `y` and `browse`, the file
// browser. `yen init` prints the same set for a user's own rc file.

const INTEGRATIONS = join(
	import.meta.dir,
	"../yen-terminal/customizations/shell-integration",
);

/** The bare names that 1.313 defined and 2.000 does not. */
const REMOVED = [
	"btop",
	"monitor",
	"resources",
	"fastfetch",
	"fetch",
	"fast",
	"bios",
	"lazygit",
	"gitlazy",
	"yengit",
	"gityen",
	"files",
	"fm",
	"chat",
	"mail",
	"email",
	"calendar",
	"yenide",
	"yenwhy",
];

/** What the user defines, before and after the integration loads, and on PATH. */
const USER = {
	before: { function: "btop", alias: "fm" },
	after: { function: "mail", alias: "files" },
	path: ["fastfetch", "calendar"],
};
const USER_NAMES = [
	USER.before.function,
	USER.before.alias,
	USER.after.function,
	USER.after.alias,
	...USER.path,
];
/** The removed names the user does not define here. */
const UNCLAIMED = REMOVED.filter((n) => !USER_NAMES.includes(n));
const USER_RESULTS = {
	"user.btop": "before",
	"user.fm": "alias-before",
	"user.mail": "after",
	"user.files": "alias-after",
	"user.fastfetch": "path",
	"user.calendar": "path",
};

/** PATH programs of the user's that write `user.<name>=path`. */
function userBin(dir: string): string {
	const bin = join(dir, "userbin");
	for (const name of USER.path) {
		const file = join(bin, name);
		mkdirSync(bin, { recursive: true });
		writeFileSync(file, `#!/bin/sh\necho user.${name}=path >> "$T_DIR/out"\n`);
		chmodSync(file, 0o755);
	}
	return bin;
}

describe("an interactive zsh with the integration", () => {
	test("adds only y and browse for the user, starts no yen, and keeps the user's own names", () => {
		const { dir, env } = scratch("yen-shell-names-");
		try {
			copyFileSync(
				join(INTEGRATIONS, "zsh/yen-integration.zsh"),
				join(dir, "shell/integration.zsh"),
			);
			const before = [
				`${USER.before.function}() { print -r -- user.${USER.before.function}=before; }`,
				`alias ${USER.before.alias}='print -r -- user.${USER.before.alias}=alias-before'`,
				"_t_funcs=(${(k)functions})",
				"_t_aliases=(${(k)aliases})",
			].join("\n");
			const after = [
				`${USER.after.function}() { print -r -- user.${USER.after.function}=after; }`,
				`alias ${USER.after.alias}='print -r -- user.${USER.after.alias}=alias-after'`,
			].join("\n");
			writeFileSync(join(dir, "z/.zshrc"), zshrc(before, after));
			const lines = [
				"_t_new=(${(k)functions}); _t_new=(${_t_new:|_t_funcs}); _t_new=(${_t_new:#_t_*})",
				`print -r -- "funcs=\${(j:,:)\${(@o)_t_new}}" >> $T_DIR/out`,
				"_t_new=(${(k)aliases}); _t_new=(${_t_new:|_t_aliases})",
				`print -r -- "aliases=\${(j:,:)\${(@o)_t_new}}" >> $T_DIR/out`,
				"cd $T_DIR/work/sub",
				...USER_NAMES.map((name) => `${name} >> $T_DIR/out`),
				"_t_new=(${(k)functions} ${(k)aliases}); _t_new=(${_t_new:*_t_removed})",
				`print -r -- "removed=\${(j:,:)\${(@o)_t_new}}" >> $T_DIR/out`,
				"exit",
			];
			writeFileSync(join(dir, "lines"), `${lines.join("\n")}\n`);
			writeFileSync(
				join(dir, "z/.zshenv"),
				`_t_removed=(${UNCLAIMED.join(" ")})\n`,
			);
			const pane = underScript(
				dir,
				{ ...env, PATH: `${userBin(dir)}:${env.PATH}` },
				"/bin/zsh -d -i",
			);
			expect(pane.status).toBe(0);
			const funcs = (pane.out.funcs ?? "").split(",");
			const yens = funcs.filter(
				(n) => !n.startsWith("_") && !USER_NAMES.includes(n),
			);
			// zsh's own is-at-least is autoloaded by the integration's version check.
			expect(yens).toEqual(["browse", "is-at-least", "y"]);
			expect(
				(pane.out.aliases ?? "")
					.split(",")
					.filter((n) => n !== "" && !USER_NAMES.includes(n)),
			).toEqual([]);
			expect(pane.out).toMatchObject({
				removed: "",
				...USER_RESULTS,
			});
			expect(pane.calls).toEqual([]);
			expect(pane.tmp).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);
});

describe("an interactive bash with the integration", () => {
	test("adds only y and browse for the user, starts no yen, and keeps the user's own names", () => {
		const { dir, env } = scratch("yen-shell-names-");
		try {
			copyFileSync(
				join(INTEGRATIONS, "bash/yen-integration.bash"),
				join(dir, "shell/yen-integration.bash"),
			);
			writeFileSync(join(dir, "shell/bash-preexec.sh"), BASH_PREEXEC);
			writeFileSync(
				join(dir, "bashrc"),
				[
					`${USER.before.function}() { echo user.${USER.before.function}=before; }`,
					`alias ${USER.before.alias}='echo user.${USER.before.alias}=alias-before'`,
					'_t_funcs="$(compgen -A function)"',
					'_t_aliases="$(compgen -a)"',
					'source "$T_DIR/shell/yen-integration.bash"',
					`${USER.after.function}() { echo user.${USER.after.function}=after; }`,
					`alias ${USER.after.alias}='echo user.${USER.after.alias}=alias-after'`,
					"",
				].join("\n"),
			);
			const added = (key: string, list: string, before: string) =>
				`echo "${key}=$(comm -13 <(echo "$${before}" | sort) <(${list} | sort) | grep -v '^__t_' | tr '\\n' , | sed 's/,$//')" >> $T_DIR/out`;
			const pane = underScript(
				dir,
				{ ...env, PATH: `${userBin(dir)}:${env.PATH}` },
				`/bin/bash --noprofile --rcfile '${join(dir, "bashrc")}' -i`,
				[
					added("funcs", "compgen -A function", "_t_funcs"),
					added("aliases", "compgen -a", "_t_aliases"),
					"cd $T_DIR/work/sub",
					...USER_NAMES.map((name) => `${name} >> $T_DIR/out`),
					`for n in ${UNCLAIMED.join(" ")}; do t=$(type -t $n); if [ "$t" = function ] || [ "$t" = alias ]; then echo "$n"; fi; done > $T_DIR/removed`,
					`echo "removed=$(tr '\\n' , < $T_DIR/removed | sed 's/,$//')" >> $T_DIR/out`,
					"exit",
				],
			);
			expect(pane.status).toBe(0);
			const funcs = (pane.out.funcs ?? "").split(",");
			expect(
				funcs.filter((n) => !n.startsWith("_") && !USER_NAMES.includes(n)),
			).toEqual(["browse", "y"]);
			expect(
				(pane.out.aliases ?? "")
					.split(",")
					.filter((n) => n !== "" && !USER_NAMES.includes(n)),
			).toEqual([]);
			expect(pane.out).toMatchObject({
				removed: "",
				...USER_RESULTS,
			});
			expect(pane.calls).toEqual([]);
			expect(pane.tmp).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);
});

describe("yen init", () => {
	for (const shell of ["zsh", "bash"] as const)
		test(`for ${shell} defines only yen, browse and the not-found handler`, () => {
			const app = new CliBundle();
			try {
				const r = app.run(["init", shell]);
				expect(r.status).toBe(0);
				const defined = [
					...r.stdout.matchAll(/^([A-Za-z_][\w-]*)\(\) \{/gm),
				].map((m) => m[1]);
				expect(defined).toEqual([
					"yen",
					"browse",
					shell === "zsh"
						? "command_not_found_handler"
						: "command_not_found_handle",
				]);
				expect(r.stdout).not.toMatch(/^alias /m);
			} finally {
				app.remove();
			}
		});
});

// A stale banner script stands where 1.313 shipped one, so a pane that still
// sourced it would leave a mark. The zsh pane goes through the real entry:
// ZDOTDIR is the integration's own folder and .zshenv hands over to the user's.
// The system rc files fork (macOS /etc/zshrc), so -d leaves them out.
const BANNER = `printf 'BANNER\\n'\necho banner=ran >> "$T_DIR/out"\n`;
const NO_FORK = "(version 1)(allow default)(deny process-fork)";

describe("a new pane", () => {
	test("in zsh prints no banner, sources no banner script and forks nothing at startup", () => {
		const { dir, env } = scratch("yen-shell-banner-");
		try {
			const zsh = join(dir, "res/shell-integration/zsh");
			mkdirSync(zsh, { recursive: true });
			copyFileSync(join(INTEGRATIONS, "zsh/.zshenv"), join(zsh, ".zshenv"));
			copyFileSync(
				join(INTEGRATIONS, "zsh/yen-integration.zsh"),
				join(zsh, "yen-integration"),
			);
			writeFileSync(join(dir, "res/shell-integration/yen-welcome.sh"), BANNER);
			writeFileSync(
				join(dir, "res/version.json"),
				'{ "version": "9.876", "notes": "fixture notes" }\n',
			);
			// The user's zshrc feeds the lines; it does not load the integration again.
			writeFileSync(
				join(dir, "z/.zshrc"),
				zshrc().replace(/^source .*integration\.zsh"$/m, ""),
			);
			writeFileSync(
				join(dir, "lines"),
				'print -r -- "version=$TERM_PROGRAM_VERSION" >> $T_DIR/out\nprint -r -- marker=reached >> $T_DIR/out\nexit\n',
			);
			const pane = underScript(
				dir,
				{ ...env, ZDOTDIR: zsh, YEN_ZSH_ZDOTDIR: join(dir, "z") },
				`/usr/bin/sandbox-exec -p '${NO_FORK}' /bin/zsh -d -i`,
			);
			expect(pane.out).toEqual({ version: "9.876", marker: "reached" });
			expect(pane.tty).not.toContain("BANNER");
			expect(pane.tty).not.toContain("fork failed");
			expect(pane.calls).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);

	test("in bash prints no banner and sources no banner script", () => {
		const { dir, env } = scratch("yen-shell-banner-");
		try {
			mkdirSync(join(dir, "res/shell-integration"), { recursive: true });
			writeFileSync(join(dir, "res/shell-integration/yen-welcome.sh"), BANNER);
			copyFileSync(
				join(INTEGRATIONS, "bash/yen-integration.bash"),
				join(dir, "shell/yen-integration.bash"),
			);
			writeFileSync(join(dir, "shell/bash-preexec.sh"), BASH_PREEXEC);
			writeFileSync(
				join(dir, "bashrc"),
				'source "$T_DIR/shell/yen-integration.bash"\n',
			);
			const pane = underScript(
				dir,
				env,
				`/bin/bash --noprofile --rcfile '${join(dir, "bashrc")}' -i`,
				["echo marker=reached >> $T_DIR/out", "exit"],
			);
			expect(pane.out).toEqual({ marker: "reached" });
			expect(pane.tty).not.toContain("BANNER");
			expect(pane.calls).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);
});
