import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Dictation runs only on this Mac. The legacy recognizer, which could send
// audio to Apple's service when no on-device model was available, is gone with
// its 60-second limit and the runtime choice between recognizers. A language
// with no on-device model is a plain "not available on this Mac" state.
// Nothing here compiles, so these contracts read the overlay sources.

const repoRoot = process.cwd();
const overlay = join(repoRoot, "yen-terminal/overlays/macos");
const dictation = join(overlay, "Sources/Features/Dictation");
const readRepo = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const read = (name: string) => readFileSync(join(dictation, name), "utf8");

function swiftFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) out.push(...swiftFiles(full));
		else if (entry.endsWith(".swift")) out.push(full);
	}
	return out;
}

/** The text between the braces that open after `signature`, matched by depth. */
function body(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start, signature).toBeGreaterThanOrEqual(0);
	const open = source.indexOf("{", start + signature.length);
	let depth = 0;
	for (let index = open; index < source.length; index += 1) {
		if (source[index] === "{") depth += 1;
		if (source[index] === "}") {
			depth -= 1;
			if (depth === 0) return source.slice(open + 1, index);
		}
	}
	throw new Error(`unbalanced body after ${signature}`);
}

// The Speech names on-device Dictation still needs: the Speech Recognition
// authorization that macOS asks for, and the framework's error domain that
// classifies a SpeechAnalyzer asset error.
const allowedSpeechNames = new Set([
	"SFSpeechRecognizer.authorizationStatus",
	"SFSpeechRecognizer.requestAuthorization",
	"SFSpeechRecognizerAuthorizationStatus",
	"SFSpeechErrorDomain",
	"SFSpeechError.Code",
]);

describe("dictation is on-device only", () => {
	test("the legacy recognizer file is gone", () => {
		expect(existsSync(join(dictation, "DictationRecognizer.swift"))).toBe(
			false,
		);
	});

	test("Sources use SFSpeech names only for authorization and the error domain", () => {
		const hits = swiftFiles(join(overlay, "Sources")).flatMap((file) => {
			const text = readFileSync(file, "utf8");
			return [...text.matchAll(/\bSF(?:Speech|Transcription)\w*(?:\.\w+)?/g)]
				.map((match) => {
					const name = match[0];
					return name.startsWith("SFSpeechRecognizerAuthorizationStatus")
						? "SFSpeechRecognizerAuthorizationStatus"
						: name;
				})
				.filter((name) => !allowedSpeechNames.has(name))
				.map((name) => `${relative(repoRoot, file)}: ${name}`);
		});
		expect(hits).toEqual([]);
	});

	test("no recognizer choice, legacy timeout or legacy test hook remains", () => {
		const retired = [
			"DictationRecognizer",
			"legacyRecognizer",
			"legacyRecognizerInstance",
			"usingLegacyRecognizerFallback",
			"tryActivateLegacyRecognizerFallback",
			"activateLegacyRecognizerFallback",
			"shouldActivateLegacyRecognizerFallback",
			"testingLegacyRecognizerMaterialized",
			"legacyTimeout",
			"requiresSessionTimeout",
			"MaxDurationScheduler",
			"maxDurationScheduler",
			"liveMaxDurationScheduler",
			"maxDurationTimer",
			"maxDurationSeconds",
			"startSessionTimeoutIfNeeded",
			"cancelMaxDurationTimer",
			"StopCompletionStrategy",
			"completeImmediatelyWithFallback",
			"activeRecognizerLabel",
			"localeChangeAction",
			"LocaleChangeAction",
		];
		const files = [
			...swiftFiles(join(overlay, "Sources")),
			...swiftFiles(join(overlay, "Tests")),
		];
		const hits = files.flatMap((file) => {
			const text = readFileSync(file, "utf8");
			return retired
				.filter((name) => new RegExp(`\\b${name}\\b`).test(text))
				.map((name) => `${relative(repoRoot, file)}: ${name}`);
		});
		expect(hits).toEqual([]);
	});

	test("the recognizer error is one top-level type beside the protocol", () => {
		const protocolFile = read("DictationRecognizerProtocol.swift");
		expect(protocolFile).toContain("enum DictationRecognizerError: Error");
		expect(protocolFile).not.toContain("requiresSessionTimeout");
		expect(read("SpeechAnalyzerRecognizer.swift")).toContain(
			"enum DictationRecognitionContext",
		);
	});

	test("the session logs name no recognizer", () => {
		const controller = read("DictationController.swift");
		expect(controller).not.toContain('"recognizer=');
		expect(controller).not.toContain("recognizer=\\(");
	});

	test("a missing on-device model is a plain not-available state", () => {
		const copy = read("DictationCopy.swift");
		expect(copy).toContain(
			'localRecognizerUnavailableDetail = "Blocked: Dictation is not available on this Mac for your language"',
		);
		const policy = read("DictationPermissionMenuPolicy.swift");
		const recovery = body(
			policy,
			"static func localServiceRecoveryBody(for issue: DictationController.LocalServiceIssue) -> String",
		);
		expect(recovery).toContain(
			'"Dictation is not available on this Mac for your language. Choose a supported language in System Settings > General > Language & Region."',
		);
		const controller = read("DictationController.swift");
		const openAction = body(
			controller,
			"var openAction: MenuState.PrimaryAction",
		);
		expect(openAction).toContain(
			"case .recognizerUnavailable:\n                return .openLanguageSettings",
		);
		const startup = body(
			controller,
			"private func startupLocalServiceIssue() -> LocalServiceIssue?",
		);
		expect(startup).not.toContain("SpeechAnalyzerRecognizer");
	});

	test("the Settings footer says speech is recognized only on this Mac", () => {
		const panes = readFileSync(
			join(overlay, "Sources/Features/Settings/SettingsStudioPanes.swift"),
			"utf8",
		);
		expect(panes).toContain(
			'static let permissionsFooter = "Speech is recognized only on this Mac."',
		);
		expect(panes).not.toContain("when on-device recognition is available");
	});

	test("the reference pipeline retires the file and no script names it", () => {
		const retired = readRepo("scripts/lib/overlay-data/retired-paths.tsv");
		expect(retired).toContain(
			"dictation-legacy\tghostty/macos/Sources/Features/Dictation/DictationRecognizer.swift",
		);
		expect(readRepo("scripts/lib/overlay-phases/06-copy.sh")).toContain(
			"remove_overlay_retired_files dictation-legacy",
		);
		for (const path of [
			"scripts/04-verify-branding.sh",
			"scripts/09-analyze-impact.sh",
			"scripts/lib/ghostty-paths.sh",
			"scripts/lib/overlay-recurrence-allowlist/non-debug-print-sites.txt",
		]) {
			expect(readRepo(path), path).not.toContain("DictationRecognizer.swift");
		}
		expect(readRepo("scripts/04-verify-branding.sh")).toContain(
			'overlays/macos/Sources/Features/Dictation/SpeechAnalyzerRecognizer.swift" ] && DICTATION_OK',
		);
	});

	test("the live matrix expects no legacy recognizer", () => {
		const matrix = readRepo("scripts/native/02-dictation-live-matrix.sh");
		expect(matrix).not.toContain("legacyTimeout");
		expect(matrix).not.toContain("SFSpeechRecognizer");
		expect(matrix).not.toContain('kv(line, "recognizer")');
		expect(matrix).not.toContain("|DictationRecognizer|");
	});
});
