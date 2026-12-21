import { describe, expect, test } from "bun:test";
import { payload, readPlan } from "./fixtures/engine-prep-tree";

// Upstream ends the renderer's config load when a background image does not
// decode. YEN logs the error and keeps the terminal without the image.

describe("background image decode", () => {
	test("a decode error of either format warns and leaves the image out", () => {
		const target = "src/renderer/generic.zig";
		const edits = Object.values(readPlan())
			.filter((entry) => entry.target === target)
			.flatMap((entry) => Object.keys(entry.edits));
		for (const format of ["png", "jpeg"]) {
			const edit = `background-image-${format}`;
			expect(edits).toContain(edit);
			expect(payload(edit, "old")).toContain(`try wuffs.${format}.decode`);
			const text = payload(edit, "new");
			expect(text).toContain(`wuffs.${format}.decode(`);
			expect(text).not.toContain("try wuffs");
			expect(text).toContain("error decoding background image file");
			expect(text).toContain("break :load_background;");
		}
	});
});
