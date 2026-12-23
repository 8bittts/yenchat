import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// Dictation recognizes speech only on this Mac. Apple's older recognizer can
// send audio to Apple's service, so no source may name a type of it that takes
// audio.

const repoRoot = join(import.meta.dir, "..");
/** The 2 folders the app compiles, each with a floor on its file count. */
const sources = [
	["yen-terminal/overlays/macos/Sources", 100],
	["yen-app/inherited/macos/Sources", 50],
] as const;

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

test("the app uses SFSpeech names only for authorization and the error domain", () => {
	const hits = sources.flatMap(([folder, floor]) => {
		const files = [
			...new Glob("**/*.swift").scanSync(join(repoRoot, folder)),
		].map((file) => join(folder, file));
		expect(files.length, folder).toBeGreaterThan(floor);
		return files.flatMap((file) =>
			[
				...readFileSync(join(repoRoot, file), "utf8").matchAll(
					/\bSF(?:Speech|Transcription)\w*(?:\.\w+)?/g,
				),
			]
				.map(([name]) =>
					name.replace(/^(SFSpeechRecognizerAuthorizationStatus)\..*$/, "$1"),
				)
				.filter((name) => !allowedSpeechNames.has(name))
				.map((name) => `${file}: ${name}`),
		);
	});
	expect(hits).toEqual([]);
});
