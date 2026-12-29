#!/usr/bin/env python3
"""生成零第三方依赖的 DYWorkerMobile.xcodeproj/project.pbxproj。"""
import os
import hashlib

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SRC_DIR = os.path.join(BASE_DIR, "DYWorkerMobile")
PROJ_DIR = os.path.join(BASE_DIR, "DYWorkerMobile.xcodeproj")
os.makedirs(PROJ_DIR, exist_ok=True)


def make_id(seed: str) -> str:
    return hashlib.sha1(seed.encode("utf-8")).hexdigest()[:24].upper()


swift_files = []
for root, _, files in os.walk(SRC_DIR):
    for f in sorted(files):
        if f.endswith(".swift"):
            rel = os.path.relpath(os.path.join(root, f), BASE_DIR)
            swift_files.append((rel, f))
swift_files.sort()

web_assets_dir = os.path.join(SRC_DIR, "Resources", "WebAssets")
resource_files = [("DYWorkerMobile/Resources/Send.wav", "Send.wav")]
if os.path.isdir(web_assets_dir):
    for f in sorted(os.listdir(web_assets_dir)):
        if f.startswith(".") or f == ".DS_Store":
            continue
        full = os.path.join(web_assets_dir, f)
        if os.path.isfile(full):
            rel = os.path.relpath(full, BASE_DIR)
            resource_files.append((rel, f))

file_refs = []
build_files = []
source_build_ids = []
resource_build_ids = []
group_children_ids = []

for rel, name in swift_files:
    f_id = make_id(f"FILEREF:{rel}")
    b_id = make_id(f"BUILDFILE:{rel}")
    file_refs.append(
        f'\t\t{f_id} /* {name} */ = {{isa = PBXFileReference; lastKnownFileType = sourcecode.swift; name = "{name}"; path = "{rel}"; sourceTree = "<group>"; }};'
    )
    build_files.append(
        f"\t\t{b_id} /* {name} in Sources */ = {{isa = PBXBuildFile; fileRef = {f_id} /* {name} */; }};"
    )
    source_build_ids.append(f"\t\t\t\t{b_id} /* {name} in Sources */,")
    group_children_ids.append(f"\t\t\t\t{f_id} /* {name} */,")

for rel, name in resource_files:
    f_id = make_id(f"FILEREF:{rel}")
    b_id = make_id(f"BUILDFILE:{rel}")
    resource_type = "audio.wav" if name.endswith(".wav") else "text"
    file_refs.append(
        f'\t\t{f_id} /* {name} */ = {{isa = PBXFileReference; lastKnownFileType = {resource_type}; name = "{name}"; path = "{rel}"; sourceTree = "<group>"; }};'
    )
    build_files.append(
        f"\t\t{b_id} /* {name} in Resources */ = {{isa = PBXBuildFile; fileRef = {f_id} /* {name} */; }};"
    )
    resource_build_ids.append(f"\t\t\t\t{b_id} /* {name} in Resources */,")
    group_children_ids.append(f"\t\t\t\t{f_id} /* {name} */,")

info_plist_ref = make_id("FILEREF:Info.plist")
assets_ref = make_id("FILEREF:Assets.xcassets")
assets_build = make_id("BUILDFILE:Assets.xcassets")
product_ref = make_id("PRODUCT:DYWorkerMobile.app")
main_group = make_id("GROUP:Main")
sources_group = make_id("GROUP:Sources")
products_group = make_id("GROUP:Products")
sources_phase = make_id("PHASE:Sources")
resources_phase = make_id("PHASE:Resources")
frameworks_phase = make_id("PHASE:Frameworks")
target_id = make_id("TARGET:DYWorkerMobile")
project_id = make_id("PROJECT:DYWorkerMobile")
proj_cfg_list = make_id("CFGLIST:Project")
proj_cfg_debug = make_id("CFG:Project:Debug")
proj_cfg_release = make_id("CFG:Project:Release")
tgt_cfg_list = make_id("CFGLIST:Target")
tgt_cfg_debug = make_id("CFG:Target:Debug")
tgt_cfg_release = make_id("CFG:Target:Release")

pbxproj = f"""// !$*UTF8*$!
{{
	archiveVersion = 1;
	classes = {{}};
	objectVersion = 56;
	objects = {{

/* Begin PBXBuildFile section */
		{assets_build} /* Assets.xcassets in Resources */ = {{isa = PBXBuildFile; fileRef = {assets_ref} /* Assets.xcassets */; }};
{chr(10).join(build_files)}
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
		{product_ref} /* DYWorkerMobile.app */ = {{isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = DYWorkerMobile.app; sourceTree = BUILT_PRODUCTS_DIR; }};
		{info_plist_ref} /* Info.plist */ = {{isa = PBXFileReference; lastKnownFileType = text.plist.xml; name = Info.plist; path = DYWorkerMobile/App/Info.plist; sourceTree = "<group>"; }};
		{assets_ref} /* Assets.xcassets */ = {{isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; name = Assets.xcassets; path = DYWorkerMobile/Resources/Assets.xcassets; sourceTree = "<group>"; }};
{chr(10).join(file_refs)}
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
		{frameworks_phase} /* Frameworks */ = {{
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = ();
			runOnlyForDeploymentPostprocessing = 0;
		}};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
		{main_group} = {{
			isa = PBXGroup;
			children = (
				{sources_group} /* Sources */,
				{products_group} /* Products */,
			);
			sourceTree = "<group>";
		}};
		{sources_group} /* Sources */ = {{
			isa = PBXGroup;
			children = (
				{info_plist_ref} /* Info.plist */,
				{assets_ref} /* Assets.xcassets */,
{chr(10).join(group_children_ids)}
			);
			name = Sources;
			sourceTree = "<group>";
		}};
		{products_group} /* Products */ = {{
			isa = PBXGroup;
			children = (
				{product_ref} /* DYWorkerMobile.app */,
			);
			name = Products;
			sourceTree = "<group>";
		}};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		{target_id} /* DYWorkerMobile */ = {{
			isa = PBXNativeTarget;
			buildConfigurationList = {tgt_cfg_list} /* Build configuration list for PBXNativeTarget "DYWorkerMobile" */;
			buildPhases = (
				{sources_phase} /* Sources */,
				{frameworks_phase} /* Frameworks */,
				{resources_phase} /* Resources */,
			);
			buildRules = ();
			dependencies = ();
			name = DYWorkerMobile;
			productName = DYWorkerMobile;
			productReference = {product_ref} /* DYWorkerMobile.app */;
			productType = "com.apple.product-type.application";
		}};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		{project_id} /* Project object */ = {{
			isa = PBXProject;
			attributes = {{
				BuildIndependentTargetsInParallel = 1;
				LastSwiftUpdateCheck = 1600;
				LastUpgradeCheck = 1600;
			}};
			buildConfigurationList = {proj_cfg_list} /* Build configuration list for PBXProject "DYWorkerMobile" */;
			compatibilityVersion = "Xcode 14.0";
			developmentRegion = zh_CN;
			hasScannedForEncodings = 0;
			knownRegions = (
				zh_CN,
				en,
				Base,
			);
			mainGroup = {main_group};
			productRefGroup = {products_group} /* Products */;
			projectDirPath = "";
			projectRoot = "";
			targets = (
				{target_id} /* DYWorkerMobile */,
			);
		}};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		{resources_phase} /* Resources */ = {{
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				{assets_build} /* Assets.xcassets in Resources */,
{chr(10).join(resource_build_ids)}
			);
			runOnlyForDeploymentPostprocessing = 0;
		}};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		{sources_phase} /* Sources */ = {{
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
{chr(10).join(source_build_ids)}
			);
			runOnlyForDeploymentPostprocessing = 0;
		}};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
		{proj_cfg_debug} /* Debug */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				ALWAYS_SEARCH_USER_PATHS = NO;
				CLANG_ENABLE_MODULES = YES;
				CLANG_ENABLE_OBJC_ARC = YES;
				CODE_SIGNING_ALLOWED = YES;
				COPY_PHASE_STRIP = NO;
				DEBUG_INFORMATION_FORMAT = dwarf;
				ENABLE_STRICT_OBJC_MSGSEND = YES;
				ENABLE_TESTABILITY = YES;
				GCC_OPTIMIZATION_LEVEL = 0;
				IPHONEOS_DEPLOYMENT_TARGET = 17.0;
				MTL_ENABLE_DEBUG_INFO = INCLUDE_SOURCE;
				ONLY_ACTIVE_ARCH = YES;
				SDKROOT = iphoneos;
				SWIFT_ACTIVE_COMPILATION_CONDITIONS = DEBUG;
				SWIFT_OPTIMIZATION_LEVEL = "-Onone";
				SWIFT_VERSION = 5.0;
			}};
			name = Debug;
		}};
		{proj_cfg_release} /* Release */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				ALWAYS_SEARCH_USER_PATHS = NO;
				CLANG_ENABLE_MODULES = YES;
				CLANG_ENABLE_OBJC_ARC = YES;
				COPY_PHASE_STRIP = NO;
				DEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";
				ENABLE_STRICT_OBJC_MSGSEND = YES;
				IPHONEOS_DEPLOYMENT_TARGET = 17.0;
				SDKROOT = iphoneos;
				SWIFT_COMPILATION_MODE = wholemodule;
				SWIFT_OPTIMIZATION_LEVEL = "-O";
				SWIFT_VERSION = 5.0;
			}};
			name = Release;
		}};
		{tgt_cfg_debug} /* Debug */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
				CODE_SIGN_ENTITLEMENTS = DYWorkerMobile/App/DYWorkerMobile.entitlements;
				CODE_SIGN_STYLE = Automatic;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = FB2LB8L36P;
				GENERATE_INFOPLIST_FILE = NO;
				INFOPLIST_FILE = DYWorkerMobile/App/Info.plist;
				IPHONEOS_DEPLOYMENT_TARGET = 17.0;
				MARKETING_VERSION = 0.1.0;
				PRODUCT_BUNDLE_IDENTIFIER = com.maquesoft.dyworker.ios;
				PRODUCT_NAME = "$(TARGET_NAME)";
				SUPPORTED_PLATFORMS = "iphoneos iphonesimulator";
				SUPPORTS_MACCATALYST = NO;
				SWIFT_EMIT_LOC_STRINGS = YES;
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
			}};
			name = Debug;
		}};
		{tgt_cfg_release} /* Release */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
				CODE_SIGN_ENTITLEMENTS = DYWorkerMobile/App/DYWorkerMobile.entitlements;
				CODE_SIGN_STYLE = Automatic;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = FB2LB8L36P;
				GENERATE_INFOPLIST_FILE = NO;
				INFOPLIST_FILE = DYWorkerMobile/App/Info.plist;
				IPHONEOS_DEPLOYMENT_TARGET = 17.0;
				MARKETING_VERSION = 0.1.0;
				PRODUCT_BUNDLE_IDENTIFIER = com.maquesoft.dyworker.ios;
				PRODUCT_NAME = "$(TARGET_NAME)";
				SUPPORTED_PLATFORMS = "iphoneos iphonesimulator";
				SUPPORTS_MACCATALYST = NO;
				SWIFT_EMIT_LOC_STRINGS = YES;
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
			}};
			name = Release;
		}};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		{proj_cfg_list} /* Build configuration list for PBXProject "DYWorkerMobile" */ = {{
			isa = XCConfigurationList;
			buildConfigurations = (
				{proj_cfg_debug} /* Debug */,
				{proj_cfg_release} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		}};
		{tgt_cfg_list} /* Build configuration list for PBXNativeTarget "DYWorkerMobile" */ = {{
			isa = XCConfigurationList;
			buildConfigurations = (
				{tgt_cfg_debug} /* Debug */,
				{tgt_cfg_release} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		}};
/* End XCConfigurationList section */
	}};
	rootObject = {project_id} /* Project object */;
}}
"""

pbx_path = os.path.join(PROJ_DIR, "project.pbxproj")
with open(pbx_path, "w", encoding="utf-8") as f:
    f.write(pbxproj)
print(f"Generated {pbx_path} with {len(swift_files)} Swift source files and {len(resource_files)} resource(s).")
