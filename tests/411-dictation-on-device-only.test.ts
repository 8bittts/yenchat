import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// Dictation recognizes speech only on this Mac. Apple's older recognizer can
// send audio to Apple's service, so no source may name a type of it that takes
// audio.

const sources = join(process.cwd(), "yen-terminal/overlays/macos/Sources");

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
	test("Sources use SFSpeech names only for authorization and the error domain", () => {
		const files = [...new Glob("**/*.swift").scanSync(sources)].sort();
		expect(files.length).toBeGreaterThan(100);
		const hits = files.flatMap((file) => {
			const text = readFileSync(join(sources, file), "utf8");
			return [...text.matchAll(/\bSF(?:Speech|Transcription)\w*(?:\.\w+)?/g)]
				.map((match) => {
					const name = match[0];
					return name.startsWith("SFSpeechRecognizerAuthorizationStatus")
						? "SFSpeechRecognizerAuthorizationStatus"
						: name;
				})
				.filter((name) => !allowedSpeechNames.has(name))
				.map((name) => `${file}: ${name}`);
		});
		expect(hits).toEqual([]);
	});
});
