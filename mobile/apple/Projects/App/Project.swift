import ProjectDescription
import ProjectDescriptionHelpers

let app = ProjectConfiguration.appName

let project = Project(
    name: "App",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.appSettings,
    targets: [
        .target(
            name: app,
            destinations: AlldotsProject.destinations,
            product: .app,
            bundleId: ProjectConfiguration.appleBundleId,
            deploymentTargets: AlldotsProject.deploymentTargets,
            // Tuist's default app plist mixes iOS and macOS keys (a Main storyboard, an armv7 requirement), so the
            // app lists its keys itself. macOS ignores the UIKit keys; Xcode adds the platform keys of each SDK.
            infoPlist: .dictionary([
                "CFBundleDevelopmentRegion": "en",
                "CFBundleDisplayName": .string(app),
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
                // AlarmKit asks for this when the first sleep alarm is scheduled; macOS has no AlarmKit and ignores it.
                "NSAlarmKitUsageDescription": "Alldots rings your alarms even in silent mode and through a Focus.",
                // The wake guard reads the codes that stop a sleep alarm with the camera, on iOS and on macOS; on iOS the
                // document scanner of Add to Inbox uses it too.
                "NSCameraUsageDescription": "Alldots reads the barcodes and QR codes that stop your wake-up alarm, and scans documents into your Inbox.",
                "NSMicrophoneUsageDescription": "Alldots records meetings and voice notes so that Semp can transcribe them.",
                "UIApplicationSceneManifest": ["UIApplicationSupportsMultipleScenes": true],
                // Without this an iPhone with a ProMotion display runs the app's own animations at 60 Hz, while the
                // system's apps run theirs at up to 120 Hz; macOS ignores it.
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
                // The launch screen the system shows until the first frame, which `LaunchCover` takes over (iOS only).
                "UILaunchStoryboardName": "LaunchScreen",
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
            // The launch storyboard compiles for iOS only; macOS has no launch screen.
            resources: [
                .glob(pattern: "Resources/**", excluding: ["Resources/LaunchScreen.storyboard"]),
                .glob(pattern: "Resources/LaunchScreen.storyboard", inclusionCondition: .when([.ios])),
            ],
            scripts: [
                AlldotsProject.kotlinFrameworkScript(.embed),
                // The one Info.plist is shared by both configurations, so the Debug build gets the exception for plain
                // HTTP to this machine's loopback, which the UI tests' server needs, from a phase that edits the
                // built plist; a Release build keeps the plist as written above.
                .post(
                    script: """
                    [ "$CONFIGURATION" = "Debug" ] || exit 0
                    plist="$TARGET_BUILD_DIR/$INFOPLIST_PATH"
                    /usr/libexec/PlistBuddy -c "Delete :NSAppTransportSecurity" "$plist" 2>/dev/null || true
                    /usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" "$plist"
                    """,
                    name: "Allow local networking in Debug",
                    inputPaths: ["$(TARGET_BUILD_DIR)/$(INFOPLIST_PATH)"],
                    basedOnDependencyAnalysis: false
                ),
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
                .project(target: "SpacesFeature", path: "../../Modules/Features/Spaces"),
                .project(target: "InboxFeature", path: "../../Modules/Features/Inbox"),
                .project(target: "TasksFeature", path: "../../Modules/Features/Tasks"),
                .external(name: "NavigatorUI"),
            ],
            // A Debug build is signed for the APNs sandbox, a Release build (App Store, TestFlight, Ad Hoc) for
            // production; `aps-environment` of the iOS entitlements and `AlldotsApnsEnvironment` follow it.
            // The macOS app claims alldots.app (Associated Domains) and Sign in with Apple only in Release: on macOS
            // those entitlements need a provisioning profile, and the Debug build and its tests are signed ad hoc
            // without one.
            settings: .settings(
                base: AlldotsProject.kotlinFrameworkScriptSettings
                    .merging([
                        // `Resources/AppIcon.icon`, an Icon Composer file, is the icon on every platform.
                        "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
                        "CODE_SIGN_ENTITLEMENTS[sdk=macosx*]": "Entitlements/\(app).entitlements",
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
                            "CODE_SIGN_ENTITLEMENTS[sdk=macosx*]": "Entitlements/\(app)-Release.entitlements",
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
                .external(name: "NavigatorUI"),
            ],
            resources: [.folderReference(path: "Entitlements")]
        ),
        // XCUITest drives the app from outside, by the accessibility identifiers the app and the features declare; it
        // compiles the identifier files of the app and of the features the UI tests drive, since it links none of their
        // modules. iPhone and iPad only: on macOS
        // XCUITest needs the Accessibility permission to control the app, which a build machine does not grant.
        .target(
            name: "\(app)UITests",
            destinations: [.iPhone, .iPad],
            product: .uiTests,
            bundleId: "\(ProjectConfiguration.appleBundleId).\(app)UITests",
            deploymentTargets: .iOS(ProjectConfiguration.iosMinimum),
            // The bundle carries the app's version and build, which the About sheet shows.
            infoPlist: .extendingDefault(with: [
                "CFBundleShortVersionString": "$(MARKETING_VERSION)",
                "CFBundleVersion": "$(CURRENT_PROJECT_VERSION)",
            ]),
            sources: [
                "UITests/**",
                "Sources/AppIdentifiers.swift",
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
