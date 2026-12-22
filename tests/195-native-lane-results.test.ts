import { describe, expect, test } from "bun:test";
import { testsFromResults } from "../scripts/rebuild/50-native-lanes";

// 50-native-lanes.ts reads which tests ran, and how each ended, from the
// result bundle xcodebuild writes.

describe("result bundle reading", () => {
	test("reads each test case with its suite path, result, cases and reason", () => {
		const tree = {
			testNodes: [
				{
					nodeType: "Test Plan",
					name: "YEN",
					children: [
						{
							nodeType: "Unit test bundle",
							name: "YENTests",
							children: [
								{
									nodeType: "Test Suite",
									name: "Outer",
									children: [
										{ nodeType: "Test Case", name: "a()", result: "Passed" },
										{
											nodeType: "Test Case",
											name: "b(value:)",
											result: "Passed",
											children: [
												{ nodeType: "Arguments", name: "1", result: "Passed" },
												{ nodeType: "Arguments", name: "2", result: "Passed" },
											],
										},
										{
											nodeType: "Test Case",
											name: "c()",
											result: "Failed",
											children: [
												{
													nodeType: "Failure Message",
													name: "/Users/dev/x/File.swift:3: Expectation failed",
												},
											],
										},
										{
											nodeType: "Test Suite",
											name: "Inner",
											children: [
												{
													nodeType: "Test Case",
													name: "d()",
													result: "Skipped",
												},
											],
										},
									],
								},
							],
						},
					],
				},
			],
		};
		expect(testsFromResults(tree)).toEqual([
			{
				target: "YENTests",
				suite: "Outer",
				test: "a()",
				identifier: "YENTests/Outer/a()",
				result: "passed",
				cases: null,
				reason: null,
			},
			{
				target: "YENTests",
				suite: "Outer",
				test: "b(value:)",
				identifier: "YENTests/Outer/b(value:)",
				result: "passed",
				cases: 2,
				reason: null,
			},
			{
				target: "YENTests",
				suite: "Outer",
				test: "c()",
				identifier: "YENTests/Outer/c()",
				result: "failed",
				cases: null,
				reason: "File.swift:3: Expectation failed",
			},
			{
				target: "YENTests",
				suite: "Outer/Inner",
				test: "d()",
				identifier: "YENTests/Outer/Inner/d()",
				result: "skipped",
				cases: null,
				reason: null,
			},
		]);
	});
});
