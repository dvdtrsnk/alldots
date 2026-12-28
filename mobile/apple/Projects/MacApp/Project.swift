import ProjectDescription
import ProjectDescriptionHelpers

let app = ProjectConfiguration.appName
let macApp = ProjectConfiguration.macAppTarget
let variant = ProjectConfiguration.variant

let project = Project(
    name: "MacApp",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.appSettings,
    targets: [
        // The Mac app: the same names, bundle ids and variants as the iPhone app, its own UI over the same core modules.
        .target(
            name: macApp,
            destinations: AlldotsProject.Platform.mac.destinations,
            product: .app,
            productName: app,
            bundleId: variant.bundleId,
            deploymentTargets: AlldotsProject.Platform.mac.deploymentTargets,
            infoPlist: .dictionary([
                "CFBundleDevelopmentRegion": "en",
                "CFBundleDisplayName": .string(variant.displayName),
                "CFBundleExecutable": "$(EXECUTABLE_NAME)",
                "CFBundleIconFile": .string(variant.iconName),
                "CFBundleIconName": .string(variant.iconName),
                "CFBundleIdentifier": "$(PRODUCT_BUNDLE_IDENTIFIER)",
                "CFBundleInfoDictionaryVersion": "6.0",
                "CFBundleLocalizations": ["en", "cs"],
                "CFBundleName": .string(variant.displayName),
                "CFBundlePackageType": "$(PRODUCT_BUNDLE_PACKAGE_TYPE)",
                "CFBundleShortVersionString": "$(MARKETING_VERSION)",
                // The scheme a browser sign-in returns to (`alldots://oauth`, `alldots://sign-in`), caught by the
                // sign-in's own session.
                "CFBundleURLTypes": [
                    [
                        "CFBundleURLName": "$(PRODUCT_BUNDLE_IDENTIFIER).oauth",
                        "CFBundleURLSchemes": ["alldots"],
                    ],
                ],
                "CFBundleVersion": "$(CURRENT_PROJECT_VERSION)",
                // The build the app is, read as in the iPhone app: whether the debug menu is always there
                // (`DebugMenuAccess`) and which backend a fresh install signs in to.
                "AlldotsVariant": .string(variant.key),
                "AlldotsDefaultServerEnvironment": .string(variant.defaultServerEnvironment),
                // The app talks HTTPS only, which is exempt from the export compliance questions of App Store Connect.
                "ITSAppUsesNonExemptEncryption": false,
                "LSApplicationCategoryType": "public.app-category.productivity",
                "LSMinimumSystemVersion": "$(MACOSX_DEPLOYMENT_TARGET)",
                "NSPrincipalClass": "NSApplication",
                "NSMicrophoneUsageDescription": "Alldots records meetings and voice notes so that Semp can transcribe them.",
                // The types a drag carries within the app and between its windows; other apps take the plain forms
                // the same drags offer.
                "UTExportedTypeDeclarations": [
                    [
                        "UTTypeIdentifier": "cz.alldots.calendar-item",
                        "UTTypeDescription": "Alldots calendar item",
                        "UTTypeConformsTo": ["public.data"],
                    ],
                    [
                        "UTTypeIdentifier": "cz.alldots.semp-target",
                        "UTTypeDescription": "Alldots object for Semp",
                        "UTTypeConformsTo": ["public.data"],
                    ],
                ],
            ]),
            // The files of the iPhone app that hold no UIKit and no iPhone screen are compiled into this app from
            // where they are.
            sources: [
                "Sources/**",
                "../App/Sources/Background/CaptureSending.swift",
                "../App/Sources/Background/WaitingCaptures.swift",
                "../App/Sources/Navigation/PasswordResetLink.swift",
                "../App/Sources/Notifications/LocalNotificationCenter.swift",
                "../App/Sources/Notifications/NotificationCenterDelegate.swift",
                "../App/Sources/Preview/PreviewFallbackNotice.swift",
                "../App/Sources/Preview/PreviewLog.swift",
                "../App/Sources/Preview/PreviewSupport.swift",
                "../App/Sources/UndoBridge.swift",
            ],
            // The production icon is the iPhone app's; the dev icon is its mark as an Icon Composer file, which macOS
            // needs to give it the shape of an app icon.
            resources: ["Resources/**", "../App/Resources/AppIcon.icon"],
            scripts: [AlldotsProject.kotlinFrameworkScript(.embed), AlldotsProject.localNetworkingInDebugScript],
            dependencies: [
                .project(target: "CoreKit", path: "../../Modules/Core/CoreKit"),
                .project(target: "Dependencies", path: "../../Modules/Core/Dependencies"),
                .project(target: "DesignSystem", path: "../../Modules/Core/DesignSystem"),
                .project(target: "MacKit", path: "../../Modules/Mac/MacKit"),
                .project(target: "MacShell", path: "../../Modules/Mac/MacShell"),
                .project(target: "MacNotes", path: "../../Modules/Mac/MacNotes"),
                .project(target: "MacJournal", path: "../../Modules/Mac/MacJournal"),
                .project(target: "MacCalendar", path: "../../Modules/Mac/MacCalendar"),
                .project(target: "MacTasks", path: "../../Modules/Mac/MacTasks"),
                .project(target: "MacCollections", path: "../../Modules/Mac/MacCollections"),
                .project(target: "MacMail", path: "../../Modules/Mac/MacMail"),
                .project(target: "MacInbox", path: "../../Modules/Mac/MacInbox"),
                .project(target: "MacSemp", path: "../../Modules/Mac/MacSemp"),
                .project(target: "MacHabits", path: "../../Modules/Mac/MacHabits"),
                .project(target: "MacSleep", path: "../../Modules/Mac/MacSleep"),
                .project(target: "MacRecordings", path: "../../Modules/Mac/MacRecordings"),
                .project(target: "MacSettings", path: "../../Modules/Mac/MacSettings"),
                .project(target: "MacSharing", path: "../../Modules/Mac/MacSharing"),
            ],
            // The app claims alldots.app (Associated Domains) and Sign in with Apple only in Release: on macOS those
            // entitlements need a provisioning profile, and the Debug build and its tests are signed ad hoc without
            // one.
            settings: .settings(
                base: AlldotsProject.kotlinFrameworkScriptSettings
                    .merging([
                        "PRODUCT_MODULE_NAME": .string(macApp),
                        "ASSETCATALOG_COMPILER_APPICON_NAME": .string(variant.iconName),
                    ]) { _, new in new },
                configurations: [
                    .debug(name: .debug, settings: ["CODE_SIGN_ENTITLEMENTS": "Entitlements/\(macApp).entitlements"]),
                    .release(
                        name: .release,
                        settings: ["CODE_SIGN_ENTITLEMENTS": "Entitlements/\(macApp)-Release.entitlements"]
                    ),
                ]
            )
        ),
        AlldotsProject.tests(
            "\(macApp)Tests",
            for: macApp,
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Modules/Core/CoreKit"),
                .project(target: "MacKit", path: "../../Modules/Mac/MacKit"),
                .project(target: "MacRecordings", path: "../../Modules/Mac/MacRecordings"),
                .project(target: "MacShell", path: "../../Modules/Mac/MacShell"),
            ],
            resources: [.folderReference(path: "Entitlements")]
        ),
    ],
    additionalFiles: ["Entitlements/**"],
    resourceSynthesizers: []
)
