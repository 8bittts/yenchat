import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A dotfiles manager keeps config.yen as a link. When the file it points to is
// away for now, YEN must leave the link alone: at launch, on a Settings change,
// and when a reset fails and puts the old state back.

const settings = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Settings",
);
const root = mkdtempSync(join(tmpdir(), "yen-linked-config-"));
const binary = join(root, "linked");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const reset = readFileSync(
	join(settings, "SettingsConfigurationReset.swift"),
	"utf8",
);
/** The lines the shipped rollback uses to record and to restore the file. */
const captured = /let fileExists = .*/.exec(reset)?.[0] ?? "";
const restored =
	/ {8}if rollback\.configExisted \{[\s\S]*?\n {8}\} else \{[\s\S]*?\n {8}\}/.exec(
		reset,
	)?.[0] ?? "";

const driver = `
import Foundation

enum SettingsController {
    static func resolveConfigPath(
        environment: [String: String], homeDirectory: String, bundleIdentifier: String
    ) -> String { fatalError() }
}
struct Rollback { let configExisted: Bool; let configContents: String? }

func failedReset(_ configPath: String) {
    ${captured}
    let rollback = Rollback(configExisted: fileExists, configContents: try? ManagedConfigFile.read(configPath))
    let writeConfigFile: (String) throws -> Void = { try ManagedConfigFile.write($0, to: configPath) }
${restored}
}

let path = CommandLine.arguments[2]
switch CommandLine.arguments[1] {
case "launch":
    let themes = CommandLine.arguments[3]
    print(ThemeConfigRepair.repairConfigFile(in: .init(
        configPath: path, userThemesDirectory: themes, bundledThemesDirectory: themes, otherConfigPaths: [])))
case "save":
    do {
        let old = try ManagedConfigFile.read(path) ?? ""
        try ManagedConfigFile.write(old + "font-size = 16", to: path)
        print("written")
    } catch { print("failed: \\(error.localizedDescription)") }
case "reset": failedReset(path)
default: fatalError()
}
`;

beforeAll(() => {
	expect(captured).not.toBe("");
	expect(restored).not.toBe("");
	const main = join(root, "main.swift");
	writeFileSync(main, driver);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			join(settings, "ManagedConfigDocument.swift"),
			join(settings, "ThemeConfigRepair.swift"),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

let next = 0;
function run(step: string, setUp?: (path: string) => void) {
	const folder = join(root, `case-${next++}`);
	const themes = join(folder, "themes");
	mkdirSync(themes, { recursive: true });
	writeFileSync(join(themes, "YEN"), "");
	const path = join(folder, "config.yen");
	setUp?.(path);
	const ran = spawnSync(binary, [step, path, themes], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return { path, printed: ran.stdout.trim() };
}

const link = (path: string) => symlinkSync("dotfiles/config.yen", path);

describe("a linked config.yen whose target is missing", () => {
	test.each(["launch", "save", "reset"])("stays a link after a %s", (step) => {
		const { path, printed } = run(step, link);
		expect(lstatSync(path).isSymbolicLink()).toBe(true);
		expect(readlinkSync(path)).toBe("dotfiles/config.yen");
		if (step === "save")
			expect(printed).toStartWith("failed: Could not read config.yen");
	});

	test("a config that does not exist is still created", () => {
		const { path, printed } = run("save");
		expect(printed).toBe("written");
		expect(readFileSync(path, "utf8")).toBe("font-size = 16");
		expect(run("launch").printed).toBe("true");
	});
});
