// What a run of 2.000 must show beside its facts (`_docs/16-rebuild.md` →
// Session contracts and faults in the guest): the variables of a pane and
// what a relaunch keeps. Each rule reads the run's own record and no other
// app's, and names the controls that must break it. A rule is no fact, so a
// record made before the rule can still be judged by it.

import { sha256 } from "../../lib/rebuild-data";
import { APP_PATH } from "./guest-run";
import {
	type SessionCaseRecord,
	type SessionLook,
	versionAt,
	watched,
} from "./guest-sessions-judge";
import {
	type Family,
	LAUNCH_SETTLE_SECONDS,
	type SessionPlan,
	xtversionHex,
} from "./guest-sessions-plan";

type Rule = (r: SessionCaseRecord, plan: SessionPlan) => string[];

interface OwnRule {
	families: Family[];
	/** The control runs that must break the rule. */
	controls: string[];
	broken: Rule;
}

const BUNDLE = `${APP_PATH}/Contents`;

/**
 * The value of each variable the app gives a pane, with the home and the
 * pane's UUID masked as the record masks them (01-architecture → Persistent
 * sessions, 12-commands → Shell integration).
 */
const paneVariables = (version: string): Record<string, string> => ({
	COLORTERM: "truecolor",
	TERM: "xterm-yen",
	TERMINFO: `${BUNDLE}/Resources/terminfo`,
	TERM_PROGRAM: "yen",
	TERM_PROGRAM_VERSION: version,
	YEN_BIN_DIR: `${BUNDLE}/Resources/bin`,
	YEN_RESOURCES_DIR: `${BUNDLE}/Resources/yen`,
	YEN_SHELL_FEATURES: "path,title",
	YEN_SURFACE_ID: "<uuid>",
	YEN_VERSION: version,
	ZMX_DIR: "<home>/.local/state/yen/zmx",
	ZMX_DIR_MODE: "0700",
	ZMX_NO_DETACH_KEY: "1",
	ZMX_SESSION: "<uuid>",
});
/** The variable the run itself plants. */
const PLANTED = "YEN_SE_MARK";

const variables: Rule = (r, plan) => {
	const want = paneVariables(versionAt(r, 0));
	return plan.panes.flatMap(({ label }) => {
		const env = r.environment[label] ?? {};
		const extra = Object.keys(env).filter(
			(n) => /^(YEN|ZMX)_/.test(n) && !(n in want) && n !== PLANTED,
		);
		const wrong = Object.entries(want).filter(
			([name, value]) => env[name] !== sha256(value),
		);
		return [
			...extra.map((n) => `has ${n}`),
			...wrong.map(
				([n, value]) =>
					`${n} is ${env[n] ? "another value" : "absent"}, not ${value}`,
			),
			// The record holds a digest, so its folders are judged by ECA-feature-path.
			...(env.PATH ? [] : ["PATH is absent"]),
		].map((why) => `${label}.open.variables: ${why}`);
	});
};

/** Each pane that a relaunch must bring back, at each relaunch. */
const relaunched = (plan: SessionPlan) =>
	plan.relaunches.flatMap((_, i) =>
		plan.panes
			.filter((p) => p.label !== plan.killed)
			.map((p) => ({ label: p.label, k: i + 1 })),
	);

const grid: Rule = (r, plan) =>
	relaunched(plan).flatMap(({ label, k }) => {
		const size = (n: number) => {
			const info = r.answers[`t${n}`]?.[label]?.info;
			return info ? `${info.cols}x${info.rows}` : "no answer";
		};
		const [was, now] = [size(k - 1), size(k)];
		return was === now && now !== "no answer"
			? []
			: [`${label}.t${k}.grid: ${was}, then ${now}`];
	});

/** The other families save no window (`window-save-state = never`), so the reaper alone brings their sessions back. */
const restored: Rule = (r) =>
	r.launches.flatMap((l, i) => {
		if (l.restored_state === i > 0) return [];
		return [
			`run.t${i}.restored: launch ${i + 1} ${i > 0 ? "did not restore the windows" : "restored windows of no earlier launch"}`,
		];
	});

const whole = (s: SessionLook) =>
	[s.socket, s.records.zmx, s.records.owner, s.records.tty].join(" ") ===
	"socket file file file";

/** The looks in which a session must have its socket and records: every one, or after a fault the one that follows the repair. */
function wholeLooks(
	r: SessionCaseRecord,
	plan: SessionPlan,
): [string, string][] {
	const stages =
		plan.family === "faults" ? [`t${plan.relaunches.length}`] : undefined;
	const ends =
		plan.family === "faults"
			? r.faults.filter((f) => f.fault === "stale-socket").map((f) => f.label)
			: [plan.killed];
	return (stages ?? Object.keys(r.looks)).flatMap((stage) =>
		Object.keys(r.looks[stage]?.sessions ?? {})
			.filter((label) => !ends.includes(label))
			.map((label): [string, string] => [stage, label]),
	);
}

const files: Rule = (r, plan) =>
	wholeLooks(r, plan).flatMap(([stage, label]) => {
		const s = r.looks[stage]?.sessions[label] as SessionLook;
		return whole(s)
			? []
			: [
					`${label}.${stage}.files: socket ${s.socket}, records ${s.records.zmx} ${s.records.owner} ${s.records.tty}`,
				];
	});

/** The reply to a query of mode 1049 inside a full-screen program: the mode is set. */
const ALTERNATE_SET = Buffer.from("\x1b[?1049;1$y").toString("hex");

/** The version after a relaunch is the fact `xtversion`. */
const reply: Rule = (r, plan) =>
	relaunched(plan)
		.flatMap(({ label, k }) =>
			(k === 1 ? [0, 1] : [k]).map((n) => ({ label, n })),
		)
		.flatMap(({ label, n }) => {
			const screen = r.answers[`t${n}`]?.[label]?.screen;
			const own = screen?.xtversion === xtversionHex(versionAt(r, n));
			if (screen?.alt === ALTERNATE_SET && (own || n > 0)) return [];
			return [
				`${label}.t${n}.reply: alternate screen ${screen?.alt ?? "none"}, version ${own ? "its own" : (screen?.xtversion ?? "none")}`,
			];
		});

/** The window restore shows a session at once; the reaper's first sweep brings back only one that no window shows. */
const firstClient: Rule = (r, plan) =>
	relaunched(plan).flatMap(({ label, k }) => {
		const watch = r.watches[`t${k}`];
		if (!watch) return [];
		const seen = watched(watch.events)[label];
		const at = (seen?.client ?? Infinity) - (r.launches[k]?.t ?? 0);
		const sweep = Math.min(
			LAUNCH_SETTLE_SECONDS,
			plan.interval ?? LAUNCH_SETTLE_SECONDS,
		);
		if (at < sweep - 1) return [];
		return [
			`${label}.t${k}.first-client: ${at === Infinity ? "never" : "from the first sweep"}, not by the window restore`,
		];
	});

const RELAUNCH: Pick<OwnRule, "families" | "controls"> = {
	families: ["relaunch"],
	controls: ["se-relaunch-control"],
};

const RULES: Record<string, OwnRule> = {
	variables: {
		families: ["contracts"],
		controls: ["se-contracts-control"],
		broken: variables,
	},
	grid: { ...RELAUNCH, broken: grid },
	restored: {
		families: ["relaunch", "ops"],
		controls: ["se-relaunch-control"],
		broken: restored,
	},
	files: {
		families: ["relaunch", "faults", "interrupt"],
		controls: [
			"se-relaunch-control",
			"se-faults-control",
			"se-interrupt-control",
		],
		broken: files,
	},
	reply: { ...RELAUNCH, broken: reply },
	"first-client": { ...RELAUNCH, broken: firstClient },
};

/** What breaks a rule in a run, or for a control the rules it does not break. */
export function ownFindings(r: SessionCaseRecord, plan: SessionPlan): string[] {
	return Object.entries(RULES).flatMap(([name, rule]) => {
		if (!plan.control)
			return rule.families.includes(plan.family) ? rule.broken(r, plan) : [];
		return rule.controls.includes(r.id) && rule.broken(r, plan).length === 0
			? [`the control does not fail the rule ${name}`]
			: [];
	});
}
