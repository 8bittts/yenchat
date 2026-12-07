// Render the tracked host's Xcode project (`_docs/16-rebuild.md` → Tracked
// host) from the project model and the admission plan. Targets, build
// phases, configurations and products keep the reference project's object
// identifiers, so the scheme and the test plan name the same targets and a
// diff against the reference stays small. Sources come from file-system
// synchronized groups; membership exceptions hold the admission state.

import { createHash } from "node:crypto";
import {
	ENGINE_ARTIFACT,
	type ExceptionSet,
	exceptionSets,
	GROUPS,
	HOST_DIR,
	type HostFile,
} from "./tracked-host";
import { type PDict, type PValue, writePbxproj } from "./tracked-pbxproj";

export const CONFIGS = ["Debug", "Release", "ReleaseLocal"] as const;
export const SCOPES = [
	"project",
	"YEN",
	"DockTilePlugin",
	"YENTests",
	"YENUITests",
] as const;

export interface SettingChange {
	scope: string;
	configuration: string;
	key: string;
	reference: PValue | null;
	host: PValue | null;
	reason: string;
}

/** One entry of a target's Resources phase, with the reference's object identifiers. */
export interface BundleResource {
	target: string;
	build_file: string;
	file_ref: string;
	name: string;
	/** Path relative to yen-app/. */
	path: string;
	type: string;
}

/** A link of the bundle script phase's view: the path the driver reads, and the repository path it names. */
export interface ViewEntry {
	at: string;
	from: string;
}

export interface BundleScript {
	target: string;
	name: string;
	/** The phase after which this one runs. */
	after: string;
	view: ViewEntry[];
	/**
	 * Products of earlier tasks of the same target that the driver edits in
	 * place, in Xcode build-setting syntax under $(TARGET_BUILD_DIR). Declared
	 * as inputs so Xcode runs this phase after the tasks that write them.
	 */
	edits: string[];
	/** Declared outputs besides the receipt, in Xcode build-setting syntax. */
	outputs: string[];
	reason: string;
}

export interface ProjectModel {
	settings: Record<string, Record<string, PDict>>;
	changes: SettingChange[];
	removed_phases: { target: string; phase: string; reason: string }[];
	bundle: { resources: BundleResource[]; scripts: BundleScript[] };
}

/** The bundle script phase runs this tracked file. */
export const BUNDLE_SCRIPT = "scripts/rebuild/lib/tracked-bundle.sh";
export const BUNDLE_RECEIPT = "$(DERIVED_FILE_DIR)/tracked-bundle.receipt";

/** Object identifiers the host shares with the reference project. */
const ID = {
	project: "A5B30529299BEAAA0047F10C",
	mainGroup: "A5B30528299BEAAA0047F10C",
	products: "A5B30532299BEAAA0047F10C",
	frameworks: "A5D495A3299BECBA00DD1313",
	sparklePkg: "A51BFC252B30F1B700E92F16",
	sparkleProduct: "A51BFC262B30F1B800E92F16",
	sparkleBuild: "A51BFC272B30F1B800E92F16",
	carbonRef: "A56B880A2A840447007A0E29",
	carbonBuild: "A56B880B2A840447007A0E29",
	engineRef: "A5D495A1299BEC7E00DD1313",
	engineBuild: "A571AB1D2A206FCF00248498",
	infoPlist: "A571AB1C2A206FC600248498",
	entRelease: "A5B3053D299BEAAB0047F10C",
	entDebug: "A51BFC282B30F26D00E92F16",
	entReleaseLocal: "3B39CAA42B33949B00DABEB8",
	copyDockTile: "819324572F24E74E00A9ED8F",
	copyDockTileBuild: "819324582F24E78800A9ED8F",
} as const;

interface TargetIds {
	id: string;
	product: string;
	productName: string;
	productType: string;
	explicitType: string;
	sources: string;
	frameworks: string;
	resources: string;
	list: string;
	configs: Record<string, string>;
	dependency: {
		id: string;
		proxy: string;
		target: string;
		info: string;
	} | null;
	group: string | null;
}

const TARGETS: Record<string, TargetIds> = {
	YEN: {
		id: "A5B30530299BEAAA0047F10C",
		product: "A5B30531299BEAAA0047F10C",
		productName: "YEN.app",
		productType: "com.apple.product-type.application",
		explicitType: "wrapper.application",
		sources: "A5B3052D299BEAAA0047F10C",
		frameworks: "A5B3052E299BEAAA0047F10C",
		resources: "A5B3052F299BEAAA0047F10C",
		list: "A5B30540299BEAAB0047F10C",
		configs: {
			Debug: "A5B30541299BEAAB0047F10C",
			Release: "A5B30542299BEAAB0047F10C",
			ReleaseLocal: "3B39CAA32B33946300DABEB8",
		},
		dependency: {
			id: "819324682F2502FB00A9ED8F",
			proxy: "819324672F2502FB00A9ED8F",
			target: "DockTilePlugin",
			info: "DockTilePlugin",
		},
		group: null,
	},
	DockTilePlugin: {
		id: "8193244C2F24E6C000A9ED8F",
		product: "8193244D2F24E6C000A9ED8F",
		productName: "DockTilePlugin.plugin",
		productType: "com.apple.product-type.bundle",
		explicitType: "wrapper.cfbundle",
		sources: "819324492F24E6C000A9ED8F",
		frameworks: "8193244A2F24E6C000A9ED8F",
		resources: "8193244B2F24E6C000A9ED8F",
		list: "819324512F24E6C000A9ED8F",
		configs: {
			Debug: "8193244E2F24E6C000A9ED8F",
			Release: "8193244F2F24E6C000A9ED8F",
			ReleaseLocal: "819324502F24E6C000A9ED8F",
		},
		dependency: null,
		group: null,
	},
	YENTests: {
		id: "A54F45F22E1F047A0046BD5C",
		product: "A54F45F32E1F047A0046BD5C",
		productName: "YENTests.xctest",
		productType: "com.apple.product-type.bundle.unit-test",
		explicitType: "wrapper.cfbundle",
		sources: "A54F45EF2E1F047A0046BD5C",
		frameworks: "A54F45F02E1F047A0046BD5C",
		resources: "A54F45F12E1F047A0046BD5C",
		list: "A54F45FC2E1F047A0046BD5C",
		configs: {
			Debug: "A54F45F92E1F047A0046BD5C",
			Release: "A54F45FA2E1F047A0046BD5C",
			ReleaseLocal: "A54F45FB2E1F047A0046BD5C",
		},
		dependency: {
			id: "A54F45F82E1F047A0046BD5C",
			proxy: "A54F45F72E1F047A0046BD5C",
			target: "YEN",
			info: "YEN",
		},
		group: null,
	},
	YENUITests: {
		id: "810ACC9E2E9D3301004F8F92",
		product: "810ACC9F2E9D3301004F8F92",
		productName: "YENUITests.xctest",
		productType: "com.apple.product-type.bundle.ui-testing",
		explicitType: "wrapper.cfbundle",
		sources: "810ACC9B2E9D3301004F8F92",
		frameworks: "810ACC9C2E9D3301004F8F92",
		resources: "810ACC9D2E9D3301004F8F92",
		list: "810ACCA72E9D3302004F8F92",
		configs: {
			Debug: "810ACCA82E9D3302004F8F92",
			Release: "810ACCA92E9D3302004F8F92",
			ReleaseLocal: "810ACCAA2E9D3302004F8F92",
		},
		dependency: {
			id: "810ACCA62E9D3302004F8F92",
			proxy: "810ACCA52E9D3302004F8F92",
			target: "YEN",
			info: "YEN",
		},
		group: null,
	},
};

const PROJECT_CONFIGS: Record<string, string> = {
	Debug: "A5B3053E299BEAAB0047F10C",
	Release: "A5B3053F299BEAAB0047F10C",
	ReleaseLocal: "3B39CAA22B33946300DABEB8",
};
const PROJECT_LIST = "A5B3052C299BEAAA0047F10C";

/** Reference identifiers of the groups the host keeps; new groups get derived ones. */
const GROUP_IDS: Record<string, string> = {
	"overlay-sources": "81F82BC72E82815D001EDFA7",
	"overlay-tests": "A54F45F42E1F047A0046BD5C",
	"inherited-uitests": "810ACCA02E9D3302004F8F92",
};

/** A stable 24-digit identifier for an object the reference does not have. */
export function newId(label: string): string {
	return createHash("sha256")
		.update(`yen-app:${label}`)
		.digest("hex")
		.slice(0, 24)
		.toUpperCase();
}

function groupId(key: string): string {
	return GROUP_IDS[key] ?? newId(`group:${key}`);
}

/** The host's settings: the reference settings with each recorded change applied. */
export function hostSettings(
	model: ProjectModel,
	scope: string,
	config: string,
): PDict {
	const base = { ...(model.settings[scope]?.[config] ?? {}) };
	for (const c of model.changes) {
		if (
			c.scope !== scope ||
			(c.configuration !== "*" && c.configuration !== config)
		)
			continue;
		if (c.host === null) delete base[c.key];
		else base[c.key] = c.host;
	}
	return base;
}

function fileRef(path: string, type: string, extra: PDict = {}): PDict {
	return {
		isa: "PBXFileReference",
		lastKnownFileType: type,
		path,
		sourceTree: "<group>",
		...extra,
	};
}

function exceptionObjects(
	objects: Record<string, PDict>,
	sets: ExceptionSet[],
): Map<string, string[]> {
	const byGroup = new Map<string, string[]>();
	for (const set of sets) {
		const id = newId(`exceptions:${set.group}:${set.target}`);
		objects[id] = {
			isa: "PBXFileSystemSynchronizedBuildFileExceptionSet",
			membershipExceptions: set.paths,
			target: TARGETS[set.target]?.id ?? "",
		};
		byGroup.set(set.group, [...(byGroup.get(set.group) ?? []), id]);
	}
	return byGroup;
}

function addGroups(
	objects: Record<string, PDict>,
	sets: ExceptionSet[],
	names: Map<string, string>,
): void {
	const byGroup = exceptionObjects(objects, sets);
	for (const g of GROUPS) {
		const id = groupId(g.key);
		names.set(id, g.name);
		objects[id] = {
			isa: "PBXFileSystemSynchronizedRootGroup",
			explicitFileTypes: {},
			explicitFolders: [],
			name: g.name,
			path: g.folder.startsWith(`${HOST_DIR}/`)
				? g.folder.slice(HOST_DIR.length + 1)
				: `../${g.folder}`,
			sourceTree: "<group>",
			...(byGroup.has(g.key)
				? { exceptions: byGroup.get(g.key) as string[] }
				: {}),
		};
	}
}

function addFiles(
	objects: Record<string, PDict>,
	names: Map<string, string>,
): void {
	const files: [string, string, PDict][] = [
		[
			ID.infoPlist,
			"YEN-Info.plist",
			fileRef("inherited/macos/YEN-Info.plist", "text.plist", {
				name: "YEN-Info.plist",
			}),
		],
		[
			ID.entRelease,
			"YEN.entitlements",
			fileRef("inherited/macos/YEN.entitlements", "text.plist.entitlements", {
				name: "YEN.entitlements",
			}),
		],
		[
			ID.entDebug,
			"YENDebug.entitlements",
			fileRef(
				"inherited/macos/YENDebug.entitlements",
				"text.plist.entitlements",
				{ name: "YENDebug.entitlements" },
			),
		],
		[
			ID.entReleaseLocal,
			"YENReleaseLocal.entitlements",
			fileRef(
				"inherited/macos/YENReleaseLocal.entitlements",
				"text.plist.entitlements",
				{ name: "YENReleaseLocal.entitlements" },
			),
		],
		[
			ID.engineRef,
			"YENKit.xcframework",
			fileRef(`../${ENGINE_ARTIFACT}`, "wrapper.xcframework", {
				name: "YENKit.xcframework",
			}),
		],
		[
			ID.carbonRef,
			"Carbon.framework",
			{
				isa: "PBXFileReference",
				lastKnownFileType: "wrapper.framework",
				name: "Carbon.framework",
				path: "System/Library/Frameworks/Carbon.framework",
				sourceTree: "SDKROOT",
			},
		],
	];
	for (const [id, name, obj] of files) {
		objects[id] = obj;
		names.set(id, name);
	}
	objects[ID.sparkleBuild] = {
		isa: "PBXBuildFile",
		productRef: ID.sparkleProduct,
	};
	objects[ID.carbonBuild] = { isa: "PBXBuildFile", fileRef: ID.carbonRef };
	objects[ID.engineBuild] = { isa: "PBXBuildFile", fileRef: ID.engineRef };
	objects[ID.copyDockTileBuild] = {
		isa: "PBXBuildFile",
		fileRef: TARGETS.DockTilePlugin?.product as string,
		settings: { ATTRIBUTES: ["CodeSignOnCopy", "RemoveHeadersOnCopy"] },
	};
	names.set(ID.sparkleBuild, "Sparkle in Frameworks");
	names.set(ID.carbonBuild, "Carbon.framework in Frameworks");
	names.set(ID.engineBuild, "YENKit.xcframework in Frameworks");
	names.set(
		ID.copyDockTileBuild,
		"DockTilePlugin.plugin in Copy DockTilePlugin",
	);
}

function addResources(
	objects: Record<string, PDict>,
	model: ProjectModel,
	names: Map<string, string>,
): void {
	for (const r of model.bundle.resources) {
		objects[r.file_ref] = fileRef(r.path, r.type, { name: r.name });
		objects[r.build_file] = { isa: "PBXBuildFile", fileRef: r.file_ref };
		names.set(r.file_ref, r.name);
		names.set(r.build_file, `${r.name} in Resources`);
	}
}

/** The shell text of a bundle script phase: the tracked script with the view's entries. */
export function bundleScriptText(s: BundleScript): string {
	const args = s.view.map((v) => ` \\\n\t'${v.at}=${v.from}'`).join("");
	return `exec /bin/bash "$SRCROOT/../${BUNDLE_SCRIPT}"${args}\n`;
}

/** The declared inputs of a bundle script phase: the script and each view entry's repository path. */
export function bundleScriptInputs(s: BundleScript): string[] {
	return [
		...[BUNDLE_SCRIPT, ...s.view.map((v) => v.from)].map(
			(p) => `$(SRCROOT)/../${p}`,
		),
		...s.edits,
	];
}

export function scriptId(s: BundleScript): string {
	return newId(`script:${s.target}:${s.name}`);
}

function addScripts(
	objects: Record<string, PDict>,
	model: ProjectModel,
	names: Map<string, string>,
): void {
	for (const s of model.bundle.scripts) {
		const id = scriptId(s);
		objects[id] = {
			isa: "PBXShellScriptBuildPhase",
			alwaysOutOfDate: "1",
			buildActionMask: "2147483647",
			files: [],
			inputFileListPaths: [],
			inputPaths: bundleScriptInputs(s),
			name: s.name,
			outputFileListPaths: [],
			outputPaths: [BUNDLE_RECEIPT, ...s.outputs],
			runOnlyForDeploymentPostprocessing: "0",
			shellPath: "/bin/bash",
			shellScript: bundleScriptText(s),
		};
		names.set(id, s.name);
	}
}

function phase(isa: string, files: string[]): PDict {
	return {
		isa,
		buildActionMask: "2147483647",
		files,
		runOnlyForDeploymentPostprocessing: "0",
	};
}

function configList(
	objects: Record<string, PDict>,
	listId: string,
	ids: Record<string, string>,
	settingsOf: (config: string) => PDict,
): void {
	for (const config of CONFIGS) {
		objects[ids[config] as string] = {
			isa: "XCBuildConfiguration",
			buildSettings: settingsOf(config),
			name: config,
		};
	}
	objects[listId] = {
		isa: "XCConfigurationList",
		buildConfigurations: CONFIGS.map((c) => ids[c] as string),
		defaultConfigurationIsVisible: "0",
		defaultConfigurationName: "ReleaseLocal",
	};
}

function addTarget(
	objects: Record<string, PDict>,
	model: ProjectModel,
	name: string,
	names: Map<string, string>,
): void {
	const t = TARGETS[name] as TargetIds;
	names.set(t.id, name);
	names.set(t.product, t.productName);
	objects[t.product] = {
		isa: "PBXFileReference",
		explicitFileType: t.explicitType,
		includeInIndex: "0",
		path: t.productName,
		sourceTree: "BUILT_PRODUCTS_DIR",
	};
	const isApp = name === "YEN";
	objects[t.sources] = phase("PBXSourcesBuildPhase", []);
	objects[t.frameworks] = phase(
		"PBXFrameworksBuildPhase",
		isApp ? [ID.sparkleBuild, ID.carbonBuild, ID.engineBuild] : [],
	);
	objects[t.resources] = phase(
		"PBXResourcesBuildPhase",
		model.bundle.resources
			.filter((r) => r.target === name)
			.map((r) => r.build_file),
	);
	const phases = [t.sources, t.frameworks, t.resources];
	if (isApp) {
		objects[ID.copyDockTile] = {
			...phase("PBXCopyFilesBuildPhase", [ID.copyDockTileBuild]),
			dstPath: "",
			dstSubfolderSpec: "13",
			name: "Copy DockTilePlugin",
		};
		phases.push(ID.copyDockTile);
	}
	for (const s of model.bundle.scripts.filter((x) => x.target === name)) {
		const after = phases.findIndex((id) => names.get(id) === s.after);
		if (after < 0)
			throw new Error(`${s.name}: no phase named ${s.after} in ${name}`);
		phases.splice(after + 1, 0, scriptId(s));
	}
	const deps: string[] = [];
	if (t.dependency) {
		const target = TARGETS[t.dependency.target] as TargetIds;
		objects[t.dependency.proxy] = {
			isa: "PBXContainerItemProxy",
			containerPortal: ID.project,
			proxyType: "1",
			remoteGlobalIDString: target.id,
			remoteInfo: t.dependency.info,
		};
		objects[t.dependency.id] = {
			isa: "PBXTargetDependency",
			target: target.id,
			targetProxy: t.dependency.proxy,
		};
		deps.push(t.dependency.id);
	}
	const groups = GROUPS.filter((g) => g.owner === name).map((g) =>
		groupId(g.key),
	);
	objects[t.id] = {
		isa: "PBXNativeTarget",
		buildConfigurationList: t.list,
		buildPhases: phases,
		buildRules: [],
		dependencies: deps,
		...(groups.length > 0 ? { fileSystemSynchronizedGroups: groups } : {}),
		name,
		packageProductDependencies: isApp ? [ID.sparkleProduct] : [],
		productName: name,
		productReference: t.product,
		productType: t.productType,
	};
	configList(objects, t.list, t.configs, (c) => hostSettings(model, name, c));
}

function addProject(objects: Record<string, PDict>, model: ProjectModel): void {
	objects[ID.project] = {
		isa: "PBXProject",
		attributes: {
			BuildIndependentTargetsInParallel: "1",
			LastSwiftUpdateCheck: "2610",
			LastUpgradeCheck: "1610",
			TargetAttributes: {
				[TARGETS.YENUITests?.id as string]: {
					CreatedOnToolsVersion: "26.1",
					TestTargetID: TARGETS.YEN?.id as string,
				},
				[TARGETS.DockTilePlugin?.id as string]: {
					CreatedOnToolsVersion: "26.2",
				},
				[TARGETS.YENTests?.id as string]: {
					CreatedOnToolsVersion: "26.0",
					TestTargetID: TARGETS.YEN?.id as string,
				},
				[TARGETS.YEN?.id as string]: {
					CreatedOnToolsVersion: "14.2",
					LastSwiftMigration: "1510",
				},
			},
		},
		buildConfigurationList: PROJECT_LIST,
		compatibilityVersion: "Xcode 14.0",
		developmentRegion: "en",
		hasScannedForEncodings: "0",
		knownRegions: ["en", "Base"],
		mainGroup: ID.mainGroup,
		packageReferences: [ID.sparklePkg],
		productRefGroup: ID.products,
		projectDirPath: "",
		projectRoot: "",
		targets: ["YEN", "DockTilePlugin", "YENTests", "YENUITests"].map(
			(n) => TARGETS[n]?.id as string,
		),
	};
	configList(objects, PROJECT_LIST, PROJECT_CONFIGS, (c) =>
		hostSettings(model, "project", c),
	);
	objects[ID.sparklePkg] = {
		isa: "XCRemoteSwiftPackageReference",
		repositoryURL: "https://github.com/sparkle-project/Sparkle",
		requirement: { kind: "exactVersion", version: "2.9.6" },
	};
	objects[ID.sparkleProduct] = {
		isa: "XCSwiftPackageProductDependency",
		package: ID.sparklePkg,
		productName: "Sparkle",
	};
}

function addMainGroups(
	objects: Record<string, PDict>,
	model: ProjectModel,
	names: Map<string, string>,
): void {
	objects[ID.frameworks] = {
		isa: "PBXGroup",
		children: [ID.carbonRef, ID.engineRef],
		name: "Frameworks",
		sourceTree: "<group>",
	};
	objects[ID.products] = {
		isa: "PBXGroup",
		children: ["YEN", "YENTests", "YENUITests", "DockTilePlugin"].map(
			(n) => TARGETS[n]?.product as string,
		),
		name: "Products",
		sourceTree: "<group>",
	};
	objects[ID.mainGroup] = {
		isa: "PBXGroup",
		children: [
			ID.infoPlist,
			ID.entRelease,
			ID.entDebug,
			ID.entReleaseLocal,
			...[...new Set(model.bundle.resources.map((r) => r.file_ref))],
			...GROUPS.map((g) => groupId(g.key)),
			ID.frameworks,
			ID.products,
		],
		sourceTree: "<group>",
	};
	names.set(ID.frameworks, "Frameworks");
	names.set(ID.products, "Products");
}

/** The project text with the files admitted up to `through` (an admission order). */
export function renderProject(
	model: ProjectModel,
	plan: HostFile[],
	through: number,
): string {
	const objects: Record<string, PDict> = {};
	const names = new Map<string, string>();
	addGroups(objects, exceptionSets(plan, through), names);
	addFiles(objects, names);
	addResources(objects, model, names);
	addScripts(objects, model, names);
	names.set(ID.copyDockTile, "Copy DockTilePlugin");
	for (const name of Object.keys(TARGETS))
		addTarget(objects, model, name, names);
	addProject(objects, model);
	addMainGroups(objects, model, names);
	return writePbxproj(
		{ rootObject: ID.project, objectVersion: "70" },
		objects,
		names,
	);
}

/** The reference scheme with the test plan at its host path. */
export function renderScheme(referenceScheme: string): string {
	const out = referenceScheme.replace(
		'reference = "container:YEN.xctestplan"',
		'reference = "container:inherited/macos/YEN.xctestplan"',
	);
	if (out === referenceScheme)
		throw new Error(
			"reference scheme names no test plan at container:YEN.xctestplan",
		);
	return out;
}
