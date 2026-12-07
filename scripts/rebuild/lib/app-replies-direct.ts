// The direct side of the app-reply comparison (`_docs/16-rebuild.md` → VT
// core replay → App query replies): the same first-prompt fragment runs in
// the `yen-vt` pane's real login zsh on a real PTY, offscreen, through one
// Swift test that exists only in a scratch copy of the package.

/** Where the direct record lives. */
export const DIRECT_RECORD = "rebuild/vt-replies/direct.json";
/** The scratch test's suite and file name. */
export const PROBE_SUITE = "AppRepliesProbe";
export const PROBE_FILE = "Tests/YenVTTests/AppRepliesProbe.swift";
/** How long the test waits for the fragment to finish. */
export const PROBE_DEADLINE_SECONDS = 120;

/** The pane the test starts, as the record names it. */
export const DIRECT_PANE = {
	cols: 80,
	rows: 24,
	identity_version: "1.0.313",
	clipboard: { read: "ask", write: "allow" },
	color_scheme: "dark",
	shell: "/bin/zsh -l -i",
} as const;

/**
 * The scratch Swift test. It starts one pane whose child is a login,
 * interactive zsh with `ZDOTDIR` pointing at the runner's home, which holds
 * the fragment as `.zshrc`; waits for `replies-complete`; copies
 * `replies.txt` to the runner's output path; and prints the pane's grid.
 * The clipboard decisions are 1.313's defaults (read ask, write allow) on a
 * private host queue, so nothing reaches the pasteboard.
 */
export function probeTestSource(): string {
	const p = DIRECT_PANE;
	return `// Written by scripts/rebuild/96-app-replies.ts into a scratch copy of the
// package only; never committed.
import Dispatch
import Foundation
import Testing
import YenVT

@Suite("App query replies in the pane's real shell")
struct ${PROBE_SUITE} {
    @Test func firstPromptFragment() throws {
        let env = ProcessInfo.processInfo.environment
        guard let home = env["YEN_REPLIES_HOME"], let dir = env["YEN_REPLIES_DIR"],
              let out = env["YEN_REPLIES_OUT"] else {
            Issue.record("the runner sets YEN_REPLIES_HOME, YEN_REPLIES_DIR and YEN_REPLIES_OUT")
            return
        }
        let launch = LaunchSpec(
            executable: "/bin/zsh", arguments: ["-l", "-i"],
            environment: ["HOME": home, "ZDOTDIR": home, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                          "LANG": "en_US.UTF-8", "HISTFILE": "", "SAVEHIST": "0", "SHELL": "/bin/zsh"],
            workingDirectory: home)
        let config = PaneConfiguration(launch: launch, cols: ${p.cols}, rows: ${p.rows},
                                       identity: .yen(version: "${p.identity_version}"), colorScheme: .${p.color_scheme},
                                       label: "replies")
        let clipboard = DecidedClipboard(read: .${p.clipboard.read}, write: .${p.clipboard.write},
                                         hostQueue: DispatchQueue(label: "yen-replies.host"))
        let sink = EventSink(queue: DispatchQueue(label: "yen-replies.events")) { _ in }
        let pane = try Pane(configuration: config, clipboard: clipboard, sink: sink)
        defer { _ = pane.close() }
        let done = dir + "/replies-complete"
        let deadline = Date().addingTimeInterval(${PROBE_DEADLINE_SECONDS})
        while !FileManager.default.fileExists(atPath: done) && Date() < deadline { usleep(50_000) }
        #expect(FileManager.default.fileExists(atPath: done))
        try FileManager.default.copyItem(atPath: dir + "/replies.txt", toPath: out)
        print("YEN_REPLIES_GRID cols=\\(pane.geometry.cols) rows=\\(pane.geometry.rows)")
    }
}
`;
}

/** The grid line the test prints, or null. */
export function gridOf(log: string): { cols: number; rows: number } | null {
	const m = /YEN_REPLIES_GRID cols=(\d+) rows=(\d+)/.exec(log);
	return m ? { cols: Number(m[1]), rows: Number(m[2]) } : null;
}

/** YEN's default theme, which the app writes into a config that names none (`ThemeConfigRepair.defaultThemeName`). */
export const THEME_FILE = "yen-terminal/customizations/themes/YEN";

export interface ThemeColors {
	foreground: string;
	background: string;
	cursor: string | null;
	palette: Record<number, string>;
}

/** Not yet: the probe passes no theme. */
export function parseTheme(_text: string): ThemeColors {
	throw new Error("not yet");
}
