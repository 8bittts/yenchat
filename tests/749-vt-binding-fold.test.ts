import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { sha256 } from "../scripts/lib/rebuild-data";
import { bindingFold } from "../scripts/rebuild/lib/vt-binding-fold";

test("the single-scalar binding keys match the pinned engine data", () => {
	const swift = readFileSync("yen-vt/Sources/YenVT/BindingFold.swift");
	expect(sha256(swift)).toBe(sha256(bindingFold()));
});
