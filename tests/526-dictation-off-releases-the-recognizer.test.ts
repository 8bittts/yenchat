import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// While Dictation is off, YEN opens no microphone, prepares or downloads no
// speech model and keeps none in memory. The recognizer warms up for the next
// phrase after each one, so the switch must end that work as well. The
// recognizer needs a microphone and a speech model to run, so this reads the
// source; the controller's calls are covered in DictationPermissionStateTests.

const dictation = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Dictation",
);
const read = (name: string) => readFileSync(join(dictation, name), "utf8");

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

describe("Dictation off", () => {
	const recognizer = read("SpeechAnalyzerRecognizer.swift");

	test("ends the warm start and releases the speech models", () => {
		const off = body(recognizer, "    func turnOff()");
		expect(off).toContain("warmStartTask?.cancel()");
		expect(off).toContain("warmStartContext = nil");
		expect(off).toContain("SpeechModels.endRetention()");
		expect(off).not.toContain("scheduleWarmStartIfPossible");
		expect(read("DictationRecognizerProtocol.swift")).toContain(
			"func turnOff()",
		);
	});

	test("a cancelled start opens no microphone and downloads no model", () => {
		for (const signature of [
			"private func prepareWarmStartContext() async",
			"private func startAnalyzerPipeline() async throws",
		]) {
			const text = body(recognizer, signature);
			const engine = text.indexOf("AVAudioEngine()");
			const locale = text.indexOf("await DictationTranscriber.supportedLocale");
			expect(locale).toBeGreaterThanOrEqual(0);
			expect(engine).toBeGreaterThan(locale);
			expect(text.slice(locale, engine), signature).toContain(
				"!Task.isCancelled",
			);
		}
		const model = body(recognizer, "private func ensureSpeechModelReady(");
		const download = model.indexOf(
			"downloadSpeechModelWithReservationRecovery(",
		);
		const request = model.indexOf("AssetInventory.assetInstallationRequest(");
		expect(request).toBeGreaterThanOrEqual(0);
		expect(model.slice(request, download)).toContain(
			"try Task.checkCancellation()",
		);
	});

	test("a late blink adds no menu bar item", () => {
		const blink = body(
			read("DictationController.swift"),
			"private func toggleIndicator()",
		);
		expect(blink).toContain("statusItemStorage?");
		expect(blink).not.toMatch(/\bstatusItem\./);
	});
});
