import ProjectDescription
import ProjectDescriptionHelpers

let app = ProjectConfiguration.appName
let variant = ProjectConfiguration.variant

let project = Project(
    name: "App",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.appSettings,
    targets: [
        .target(
            name: app,
            destinations: AlldotsProject.Platform.iOS.destinations,
            product: .app,
            bundleId: variant.bundleId,
            deploymentTargets: AlldotsProject.Platform.iOS.deploymentTargets,
            // Tuist's default app plist holds keys the app does not want (a Main storyboard, an armv7 requirement), so
            // the app lists its keys itself; Xcode adds the platform keys of the SDK.
            infoPlist: .dictionary([
                "CFBundleDevelopmentRegion": "en",
                "CFBundleDisplayName": .string(variant.displayName),
                "CFBundleExecutable": "$(EXECUTABLE_NAME)",
                "CFBundleIdentifier": "$(PRODUCT_BUNDLE_IDENTIFIER)",
                "CFBundleInfoDictionaryVersion": "6.0",
                "CFBundleLocalizations": ["en", "cs"],
                "CFBundleName": "$(PRODUCT_NAME)",
                "CFBundlePackageType": "$(PRODUCT_BUNDLE_PACKAGE_TYPE)",
                "CFBundleShortVersionString": "$(MARKETING_VERSION)",
                // The scheme a browser sign-in returns to (`alldots://oauth` for a mail account, `alldots://sign-in`
                // for signing in), caught by the sign-in's own session; the only URL the scene reads is a
                // password-reset link of alldots.app (`PasswordResetLink`).
                "CFBundleURLTypes": [
                    [
                        "CFBundleURLName": "$(PRODUCT_BUNDLE_IDENTIFIER).oauth",
                        "CFBundleURLSchemes": ["alldots"],
                    ],
                ],
                "CFBundleVersion": "$(CURRENT_PROJECT_VERSION)",
                "LSApplicationCategoryType": "public.app-category.productivity",
                // AlarmKit asks for this when the first sleep alarm is scheduled.
                "NSAlarmKitUsageDescription": "Alldots rings your alarms even in silent mode and through a Focus.",
                // The wake guard reads the codes that stop a sleep alarm with the camera, and so does the document
                // scanner of Add to Inbox.
                "NSCameraUsageDescription": "Alldots reads the barcodes and QR codes that stop your wake-up alarm, scans documents into your Inbox and takes photos you attach to a chat.",
                "NSMicrophoneUsageDescription": "Alldots records meetings and voice notes so that Semp can transcribe them.",
                "UIApplicationSceneManifest": ["UIApplicationSupportsMultipleScenes": true],
                // Without this an iPhone with a ProMotion display runs the app's own animations at 60 Hz, while the
                // system's apps run theirs at up to 120 Hz.
                "CADisableMinimumFrameDurationOnPhone": true,
                // The background tasks that send the Inbox captures waiting in the device's outbox
                // (`CaptureBackgroundTasks`, iOS only): a processing task that needs the network and an app refresh.
                "BGTaskSchedulerPermittedIdentifiers": [
                    "cz.alldots.app.inboxCaptures.send",
                    "cz.alldots.app.inboxCaptures.refresh",
                    "cz.alldots.app.notifications.refresh",
                ],
                // `remote-notification` lets a silent push wake the app to read its reminders again; `fetch` and
                // `processing` let the system run the app refresh and processing tasks above.
                "UIBackgroundModes": ["audio", "fetch", "processing", "remote-notification"],
                // The APNs environment the device token is registered for, by build configuration.
                "AlldotsApnsEnvironment": "$(ALLDOTS_APNS_ENVIRONMENT)",
                // The launch screen the system shows until the first frame, which `LaunchCover` takes over.
                "UILaunchStoryboardName": "LaunchScreen",
                // The build the app is: `prod` (App Store, TestFlight) or `dev` (RoamRun). It decides whether the debug
                // menu is always there (`DebugMenuAccess`) and which backend a fresh install signs in to.
                "AlldotsVariant": .string(variant.key),
                "AlldotsDefaultServerEnvironment": .string(variant.defaultServerEnvironment),
                // The app talks HTTPS only, which is exempt from the export compliance questions of App Store Connect.
                "ITSAppUsesNonExemptEncryption": false,
                // The types a drag carries within the app and between its windows: a calendar item (other apps take
                // the iCalendar and plain-text forms the same drag also offers) and a row of a sectioned collection
                // moved to another section (other apps take its title as plain text).
                "UTExportedTypeDeclarations": [
                    [
                        "UTTypeIdentifier": "cz.alldots.calendar-item",
                        "UTTypeDescription": "Alldots calendar item",
                        "UTTypeConformsTo": ["public.data"],
                    ],
                    [
                        "UTTypeIdentifier": "cz.alldots.collection-item",
                        "UTTypeDescription": "Alldots collection item",
                        "UTTypeConformsTo": ["public.data"],
                    ],
                ],
                "UISupportedInterfaceOrientations": [
                    "UIInterfaceOrientationPortrait",
                ],
                "UISupportedInterfaceOrientations~ipad": [
                    "UIInterfaceOrientationPortrait",
                    "UIInterfaceOrientationPortraitUpsideDown",
                    "UIInterfaceOrientationLandscapeLeft",
                    "UIInterfaceOrientationLandscapeRight",
                ],
            ]),
            sources: ["Sources/**"],
            resources: ["Resources/**"],
            scripts: [
                AlldotsProject.kotlinFrameworkScript(.embed),
                AlldotsProject.localNetworkingInDebugScript,
            ],
            dependencies: [
                .project(target: "CoreKit", path: "../../Modules/Core/CoreKit"),
                .project(target: "Dependencies", path: "../../Modules/Core/Dependencies"),
                .project(target: "DesignSystem", path: "../../Modules/Core/DesignSystem"),
                .project(target: "AccountFeature", path: "../../Modules/Features/Account"),
                .project(target: "AuthFeature", path: "../../Modules/Features/Auth"),
                .project(target: "CalendarFeature", path: "../../Modules/Features/Calendar"),
                .project(target: "CollectionsFeature", path: "../../Modules/Features/Collections"),
                .project(target: "JournalFeature", path: "../../Modules/Features/Journal"),
                .project(target: "NotesFeature", path: "../../Modules/Features/Notes"),
                .project(target: "MailFeature", path: "../../Modules/Features/Mail"),
                .project(target: "OverviewFeature", path: "../../Modules/Features/Overview"),
                .project(target: "SempFeature", path: "../../Modules/Features/Semp"),
                .project(target: "HabitsFeature", path: "../../Modules/Features/Habits"),
                .project(target: "RecordingsFeature", path: "../../Modules/Features/Recordings"),
                .project(target: "SleepFeature", path: "../../Modules/Features/Sleep"),
                .project(target: "SharingFeature", path: "../../Modules/Features/Sharing"),
                .project(target: "SpacesFeature", path: "../../Modules/Features/Spaces"),
                .project(target: "InboxFeature", path: "../../Modules/Features/Inbox"),
                .project(target: "TasksFeature", path: "../../Modules/Features/Tasks"),
                .external(name: "NavigatorUI"),
            ],
            // A Debug build is signed for the APNs sandbox, a Release build (App Store, TestFlight, Ad Hoc) for
            // production; `aps-environment` of the entitlements and `AlldotsApnsEnvironment` follow it.
            settings: .settings(
                base: AlldotsProject.kotlinFrameworkScriptSettings
                    .merging([
                        // `variant.iconName`: `Resources/AppIcon.icon`, an Icon Composer file, for production and
                        // the `AppIconDev` set of `Resources/Assets.xcassets` for the dev build.
                        "ASSETCATALOG_COMPILER_APPICON_NAME": .string(variant.iconName),
                        "CODE_SIGN_ENTITLEMENTS[sdk=iphone*]": "Entitlements/\(app)-iOS.entitlements",
                    ]) { _, new in new },
                configurations: [
                    .debug(
                        name: .debug,
                        settings: ["ALLDOTS_APS_ENVIRONMENT": "development", "ALLDOTS_APNS_ENVIRONMENT": "sandbox"]
                    ),
                    .release(
                        name: .release,
                        settings: [
                            "ALLDOTS_APS_ENVIRONMENT": "production",
                            "ALLDOTS_APNS_ENVIRONMENT": "production",
                        ]
                    ),
                ]
            )
        ),
        // The app's tests drive its NavigatorUI stacks directly. They read the entitlements files from their bundle.
        AlldotsProject.tests(
            "\(app)Tests",
            for: app,
            dependencies: [
                .project(target: "CoreKit", path: "../../Modules/Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Modules/Core/DesignSystem"),
                .project(target: "AccountFeature", path: "../../Modules/Features/Account"),
                .project(target: "OverviewFeature", path: "../../Modules/Features/Overview"),
                .project(target: "SempFeature", path: "../../Modules/Features/Semp"),
                .project(target: "SharingFeature", path: "../../Modules/Features/Sharing"),
                .external(name: "NavigatorUI"),
            ],
            resources: [.folderReference(path: "Entitlements")]
        ),
        // XCUITest drives the app from outside, by the accessibility identifiers the app and the features declare; it
        // compiles the identifier files of the app and of the features the UI tests drive, since it links none of their
        // modules.
        .target(
            name: "\(app)UITests",
            destinations: AlldotsProject.Platform.iOS.destinations,
            product: .uiTests,
            bundleId: "\(ProjectConfiguration.appleBundleId).\(app)UITests",
            deploymentTargets: AlldotsProject.Platform.iOS.deploymentTargets,
            // The bundle carries the app's version and build, which the About sheet shows.
            infoPlist: .extendingDefault(with: [
                "CFBundleShortVersionString": "$(MARKETING_VERSION)",
                "CFBundleVersion": "$(CURRENT_PROJECT_VERSION)",
            ]),
            sources: [
                "UITests/**",
                "Sources/AppIdentifiers.swift",
                "../../Modules/Core/NoteEditor/Sources/NoteEditorIdentifiers.swift",
                "../../Modules/Features/Account/Sources/AccountIdentifiers.swift",
                "../../Modules/Features/Auth/Sources/AuthIdentifiers.swift",
                "../../Modules/Features/Collections/Sources/CollectionsIdentifiers.swift",
                "../../Modules/Features/Inbox/Sources/InboxIdentifiers.swift",
                "../../Modules/Features/Journal/Sources/JournalIdentifiers.swift",
                "../../Modules/Features/Mail/Sources/MailIdentifiers.swift",
                "../../Modules/Features/Overview/Sources/OverviewIdentifiers.swift",
                "../../Modules/Features/Recordings/Sources/RecordingsIdentifiers.swift",
                "../../Modules/Features/Semp/Sources/SempIdentifiers.swift",
                "../../Modules/Features/Sleep/Sources/SleepIdentifiers.swift",
                "../../Modules/Features/Spaces/Sources/SpacesIdentifiers.swift",
                "../../Modules/Features/Tasks/Sources/TasksIdentifiers.swift",
            ],
            dependencies: [.target(name: app)]
        ),
    ],
    additionalFiles: ["Entitlements/**"],
    resourceSynthesizers: []
)
