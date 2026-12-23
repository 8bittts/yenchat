import assert from "node:assert/strict";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";

export function assertCopy(root: string) {
	assert(lstatSync(root).isDirectory(), "Linked or invalid VT source root");
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const path = join(root, entry.name);
		if (entry.isDirectory()) assertCopy(path);
		else
			assert(
				entry.isFile(),
				`VT source contains a link or special file: ${entry.name}`,
			);
	}
}

export function verifyInput(path: string, expected: string) {
	assert(lstatSync(path).isFile(), "Expected a regular VT input");
	assert.equal(
		sha256(readFileSync(path)),
		expected,
		`VT input changed: ${path}`,
	);
}

export function fixtureDigest(
	inputs: ReadonlyArray<{ name: string; input: string }>,
) {
	const rows = inputs.map(
		({ name, input }) => `${name.replace("/", "-")} ${input}\n`,
	);
	return sha256(rows.sort().join(""));
}

function inventory(root: string) {
	assertCopy(root);
	const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
		(name) => lstatSync(join(root, name)).isFile(),
	);
	assert(files.length > 0, "Empty VT input directory");
	return files;
}

export function frameworkFiles(root: string) {
	return fileHashes(root, inventory(root));
}

export function paneFiles(root: string) {
	const files = ["Package.swift"];
	for (const part of ["Sources", "Tests", "Debug"]) {
		files.push(...inventory(join(root, part)).map((name) => join(part, name)));
	}
	return fileHashes(root, files);
}

export function fileHashes(root: string, files: string[]) {
	return Object.fromEntries(
		files.sort().map((name) => {
			const path = join(root, name);
			assert(lstatSync(path).isFile(), `Expected regular input: ${name}`);
			return [name, sha256(readFileSync(path))];
		}),
	);
}
