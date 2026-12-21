import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `scripts/lib/remove-pbxproj-target.py` removes one native target from the
// generated Xcode project, with every object only it owns and every reference
// to them, so the reference pipeline builds no Dock tile plug-in. It fails
// closed when the target is absent but objects still name it, and when an
// identifier of a removed object is still referenced afterwards.

const script = join(process.cwd(), "scripts/lib/remove-pbxproj-target.py");

const APP = "AAAAAAAAAAAAAAAAAAAAAA01";
const PLUG = "BBBBBBBBBBBBBBBBBBBBBB01";
const PLUG_PRODUCT = "BBBBBBBBBBBBBBBBBBBBBB02";
const EMBED_FILE = "BBBBBBBBBBBBBBBBBBBBBB03";
const EMBED_PHASE = "BBBBBBBBBBBBBBBBBBBBBB04";
const PROXY = "BBBBBBBBBBBBBBBBBBBBBB05";
const DEPENDENCY = "BBBBBBBBBBBBBBBBBBBBBB06";
const PLUG_SOURCES = "BBBBBBBBBBBBBBBBBBBBBB07";
const PLUG_RESOURCES = "BBBBBBBBBBBBBBBBBBBBBB08";
const PLUG_ASSETS = "BBBBBBBBBBBBBBBBBBBBBB09";
const PLUG_LIST = "BBBBBBBBBBBBBBBBBBBBBB10";
const PLUG_DEBUG = "BBBBBBBBBBBBBBBBBBBBBB11";
const PLUG_EXCEPTIONS = "BBBBBBBBBBBBBBBBBBBBBB12";
const APP_EXCEPTIONS = "AAAAAAAAAAAAAAAAAAAAAA02";
const APP_PRODUCT = "AAAAAAAAAAAAAAAAAAAAAA03";
const APP_ASSETS = "AAAAAAAAAAAAAAAAAAAAAA04";
const ASSETS_REF = "AAAAAAAAAAAAAAAAAAAAAA05";
const APP_RESOURCES = "AAAAAAAAAAAAAAAAAAAAAA06";
const APP_LIST = "AAAAAAAAAAAAAAAAAAAAAA07";
const APP_DEBUG = "AAAAAAAAAAAAAAAAAAAAAA08";
const GROUP = "AAAAAAAAAAAAAAAAAAAAAA09";
const PRODUCTS = "AAAAAAAAAAAAAAAAAAAAAA10";
const PROJECT = "AAAAAAAAAAAAAAAAAAAAAA11";

const FIXTURE = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 70;
	objects = {

/* Begin PBXBuildFile section */
		${EMBED_FILE} /* Plug.plugin in Copy Plug */ = {isa = PBXBuildFile; fileRef = ${PLUG_PRODUCT}; settings = {ATTRIBUTES = (CodeSignOnCopy, RemoveHeadersOnCopy, ); }; };
		${PLUG_ASSETS} /* Assets.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = ${ASSETS_REF}; };
		${APP_ASSETS} /* Assets.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = ${ASSETS_REF}; };
/* End PBXBuildFile section */

/* Begin PBXContainerItemProxy section */
		${PROXY} = {
			isa = PBXContainerItemProxy;
			containerPortal = ${PROJECT};
			proxyType = 1;
			remoteGlobalIDString = ${PLUG} /* Plug */;
			remoteInfo = Plug;
		};
/* End PBXContainerItemProxy section */

/* Begin PBXCopyFilesBuildPhase section */
		${EMBED_PHASE} /* Copy Plug */ = {
			isa = PBXCopyFilesBuildPhase;
			buildActionMask = 2147483647;
			dstPath = "";
			dstSubfolderSpec = 13;
			files = (
				${EMBED_FILE} /* Plug.plugin in Copy Plug */,
			);
			name = "Copy Plug";
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXCopyFilesBuildPhase section */

/* Begin PBXFileReference section */
		${PLUG_PRODUCT} /* Plug.plugin */ = {isa = PBXFileReference; explicitFileType = wrapper.cfbundle; includeInIndex = 0; path = Plug.plugin; sourceTree = BUILT_PRODUCTS_DIR; };
		${APP_PRODUCT} /* App.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = App.app; sourceTree = BUILT_PRODUCTS_DIR; };
		${ASSETS_REF} /* Assets.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = Assets.xcassets; sourceTree = "<group>"; };
/* End PBXFileReference section */

/* Begin PBXFileSystemSynchronizedBuildFileExceptionSet section */
		${PLUG_EXCEPTIONS} = {
			isa = PBXFileSystemSynchronizedBuildFileExceptionSet;
			membershipExceptions = (
				"Features/Plug.swift",
			);
			target = ${PLUG} /* Plug */;
		};
		${APP_EXCEPTIONS} = {
			isa = PBXFileSystemSynchronizedBuildFileExceptionSet;
			membershipExceptions = (
				"Features/Plug.swift",
			);
			target = ${APP} /* App */;
		};
/* End PBXFileSystemSynchronizedBuildFileExceptionSet section */

/* Begin PBXFileSystemSynchronizedRootGroup section */
		${GROUP} /* Sources */ = {isa = PBXFileSystemSynchronizedRootGroup; exceptions = (${PLUG_EXCEPTIONS} /* Exceptions for "Sources" folder in "Plug" target */, ${APP_EXCEPTIONS} /* Exceptions for "Sources" folder in "App" target */, ); explicitFileTypes = {}; explicitFolders = (); path = Sources; sourceTree = "<group>"; };
/* End PBXFileSystemSynchronizedRootGroup section */

/* Begin PBXGroup section */
		${PRODUCTS} /* Products */ = {
			isa = PBXGroup;
			children = (
				${APP_PRODUCT} /* App.app */,
				${PLUG_PRODUCT} /* Plug.plugin */,
			);
			name = Products;
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		${PLUG} /* Plug */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${PLUG_LIST} /* Build configuration list for PBXNativeTarget "Plug" */;
			buildPhases = (
				${PLUG_SOURCES} /* Sources */,
				${PLUG_RESOURCES} /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = Plug;
			productName = Plug;
			productReference = ${PLUG_PRODUCT} /* Plug.plugin */;
			productType = "com.apple.product-type.bundle";
		};
		${APP} /* App */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${APP_LIST} /* Build configuration list for PBXNativeTarget "App" */;
			buildPhases = (
				${APP_RESOURCES} /* Resources */,
				${EMBED_PHASE} /* Copy Plug */,
			);
			buildRules = (
			);
			dependencies = (
				${DEPENDENCY} /* PBXTargetDependency */,
			);
			fileSystemSynchronizedGroups = (
				${GROUP} /* Sources */,
			);
			name = App;
			productName = App;
			productReference = ${APP_PRODUCT} /* App.app */;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		${PROJECT} /* Project object */ = {
			isa = PBXProject;
			attributes = {
				TargetAttributes = {
					${PLUG} = {
						CreatedOnToolsVersion = 26.2;
					};
					${APP} = {
						CreatedOnToolsVersion = 14.2;
					};
				};
			};
			buildConfigurationList = ${APP_LIST};
			mainGroup = ${PRODUCTS};
			targets = (
				${APP} /* App */,
				${PLUG} /* Plug */,
			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		${PLUG_RESOURCES} /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				${PLUG_ASSETS} /* Assets.xcassets in Resources */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
		${APP_RESOURCES} /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				${APP_ASSETS} /* Assets.xcassets in Resources */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		${PLUG_SOURCES} /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXSourcesBuildPhase section */

/* Begin PBXTargetDependency section */
		${DEPENDENCY} /* PBXTargetDependency */ = {
			isa = PBXTargetDependency;
			target = ${PLUG} /* Plug */;
			targetProxy = ${PROXY} /* PBXContainerItemProxy */;
		};
/* End PBXTargetDependency section */

/* Begin XCBuildConfiguration section */
		${PLUG_DEBUG} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				PRODUCT_BUNDLE_IDENTIFIER = com.example.plug;
				SWIFT_ACTIVE_COMPILATION_CONDITIONS = "PLUG DEBUG";
			};
			name = Debug;
		};
		${APP_DEBUG} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				PRODUCT_BUNDLE_IDENTIFIER = com.example.app;
			};
			name = Debug;
		};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		${PLUG_LIST} /* Build configuration list for PBXNativeTarget "Plug" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${PLUG_DEBUG} /* Debug */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Debug;
		};
		${APP_LIST} /* Build configuration list for PBXNativeTarget "App" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${APP_DEBUG} /* Debug */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Debug;
		};
/* End XCConfigurationList section */
	};
	rootObject = ${PROJECT} /* Project object */;
}
`;

const REMOVED = [
	PLUG,
	PLUG_PRODUCT,
	EMBED_FILE,
	EMBED_PHASE,
	PROXY,
	DEPENDENCY,
	PLUG_SOURCES,
	PLUG_RESOURCES,
	PLUG_ASSETS,
	PLUG_LIST,
	PLUG_DEBUG,
	PLUG_EXCEPTIONS,
];
const KEPT = [
	APP,
	APP_PRODUCT,
	APP_ASSETS,
	ASSETS_REF,
	APP_RESOURCES,
	APP_LIST,
	APP_DEBUG,
	APP_EXCEPTIONS,
	GROUP,
	PRODUCTS,
	PROJECT,
];

function run(text: string, target = "Plug") {
	const dir = mkdtempSync(join(tmpdir(), "yen-pbxproj-target-"));
	try {
		const path = join(dir, "project.pbxproj");
		writeFileSync(path, text);
		const r = spawnSync("python3", ["-I", script, path, target], {
			encoding: "utf8",
		});
		return {
			status: r.status,
			out: `${r.stdout}${r.stderr}`,
			text: readFileSync(path, "utf8"),
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("remove-pbxproj-target.py", () => {
	test("removes the target and every object only it owns, and keeps the rest", () => {
		const r = run(FIXTURE);
		expect(r.out).toContain("Removed target Plug: 12 objects");
		expect(r.status).toBe(0);
		for (const id of REMOVED) expect(r.text, id).not.toContain(id);
		for (const id of KEPT) expect(r.text, id).toContain(id);
		expect(r.text).not.toContain("Copy Plug");
		expect(r.text).not.toContain("Plug.plugin");
		expect(r.text).toContain(
			`exceptions = (${APP_EXCEPTIONS} /* Exceptions for "Sources" folder in "App" target */, );`,
		);
		expect(r.text).toContain(
			`\t\t\tdependencies = (\n\t\t\t);\n\t\t\tfileSystemSynchronizedGroups`,
		);
		const opens = r.text.split("{").length;
		expect(opens).toBe(r.text.split("}").length);
		// Xcode writes no empty section; the copy, proxy, dependency and
		// sources sections held only removed objects.
		expect(r.text).not.toMatch(/Begin (\w+) section \*\/\n\/\* End \1 section/);
		expect(r.text).not.toContain("PBXCopyFilesBuildPhase");
	});

	test("a second run on the converged project changes nothing", () => {
		const once = run(FIXTURE).text;
		const twice = run(once);
		expect(twice.status).toBe(0);
		expect(twice.out).toContain("Target Plug already absent");
		expect(twice.text).toBe(once);
	});

	test("fails when the target is gone but an object still names it", () => {
		const broken = FIXTURE.replace(
			"\t\t\tisa = PBXNativeTarget;\n\t\t\tbuildConfigurationList = BBBB",
			"\t\t\tisa = PBXAggregateTarget;\n\t\t\tbuildConfigurationList = BBBB",
		);
		expect(broken).not.toBe(FIXTURE);
		const r = run(broken);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"ERROR: no native target named Plug, but the project still names it",
		);
		expect(r.text).toBe(broken);
	});

	test("fails when a removed object stays referenced", () => {
		const extra = FIXTURE.replace(
			"\t\t\tmainGroup = ",
			`\t\t\tpinned = ${PLUG_PRODUCT};\n\t\t\tmainGroup = `,
		);
		const r = run(extra);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			`ERROR: still referenced after removal: ${PLUG_PRODUCT}`,
		);
		expect(r.text).toBe(extra);
	});

	test("fails on a missing file and on a wrong argument count", () => {
		expect(run(FIXTURE, "").status).not.toBe(0);
		const r = spawnSync(
			"python3",
			["-I", script, "/nonexistent/project.pbxproj", "Plug"],
			{
				encoding: "utf8",
			},
		);
		expect(r.status).not.toBe(0);
	});
});
