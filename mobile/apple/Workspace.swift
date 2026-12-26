import ProjectDescription
import ProjectDescriptionHelpers

let app = ProjectConfiguration.appName
let macApp = ProjectConfiguration.macAppTarget

let workspace = Workspace(
    name: app,
    projects: [
        "Projects/App",
        "Projects/MacApp",
        "Modules/Core/CoreKit",
        "Modules/Core/Dependencies",
        "Modules/Core/DesignSystem",
        "Modules/Core/ItemMoves",
        "Modules/Core/NoteEditor",
        "Modules/Features/Account",
        "Modules/Features/Auth",
        "Modules/Features/Calendar",
        "Modules/Features/Collections",
        "Modules/Features/Journal",
        "Modules/Features/Notes",
        "Modules/Features/Inbox",
        "Modules/Features/Mail",
        "Modules/Features/Overview",
        "Modules/Features/Semp",
        "Modules/Features/Habits",
        "Modules/Features/Recordings",
        "Modules/Features/Sleep",
        "Modules/Features/Sharing",
        "Modules/Features/Spaces",
        "Modules/Features/Tasks",
        "Modules/Mac/MacKit",
        "Modules/Mac/MacShell",
        "Modules/Mac/MacNotes",
        "Modules/Mac/MacJournal",
        "Modules/Mac/MacCalendar",
        "Modules/Mac/MacTasks",
        "Modules/Mac/MacCollections",
        "Modules/Mac/MacMail",
        "Modules/Mac/MacInbox",
        "Modules/Mac/MacSemp",
        "Modules/Mac/MacHabits",
        "Modules/Mac/MacSleep",
        "Modules/Mac/MacRecordings",
        "Modules/Mac/MacSettings",
        "Modules/Mac/MacSharing",
    ],
    schemes: [
        .scheme(
            name: app,
            shared: true,
            buildAction: .buildAction(targets: [.project(path: "Projects/App", target: app)]),
            testAction: .targets(
                [
                    .testableTarget(target: .project(path: "Modules/Core/CoreKit", target: "CoreKitTests")),
                    .testableTarget(target: .project(path: "Modules/Core/DesignSystem", target: "DesignSystemTests")),
                    .testableTarget(target: .project(path: "Modules/Core/ItemMoves", target: "ItemMovesTests")),
                    .testableTarget(target: .project(path: "Modules/Core/NoteEditor", target: "NoteEditorTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Account", target: "AccountFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Auth", target: "AuthFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Calendar", target: "CalendarFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Collections", target: "CollectionsFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Journal", target: "JournalFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Notes", target: "NotesFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Inbox", target: "InboxFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Mail", target: "MailFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Overview", target: "OverviewFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Semp", target: "SempFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Habits", target: "HabitsFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Recordings", target: "RecordingsFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Sleep", target: "SleepFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Sharing", target: "SharingFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Spaces", target: "SpacesFeatureTests")),
                    .testableTarget(target: .project(path: "Modules/Features/Tasks", target: "TasksFeatureTests")),
                    .testableTarget(target: .project(path: "Projects/App", target: "\(app)Tests")),
                ],
                // The tests run inside the app, which keeps its session, server choice and offline data in memory here
                // (`UITestLaunch`) instead of restoring what a build on the same device or Mac stored.
                arguments: .arguments(environmentVariables: ["ALLDOTS_UNIT_TEST_HOST": "1"]),
                options: .options(language: "en", region: "US")
            ),
            runAction: .runAction(configuration: .debug),
            archiveAction: .archiveAction(configuration: .release)
        ),
        // The Mac app with the tests of its modules and of the core modules it shares with the scheme above.
        .scheme(
            name: macApp,
            shared: true,
            buildAction: .buildAction(targets: [.project(path: "Projects/MacApp", target: macApp)]),
            testAction: .targets(
                [
                    .testableTarget(target: .project(path: "Modules/Core/CoreKit", target: "CoreKitTests")),
                    .testableTarget(target: .project(path: "Modules/Core/DesignSystem", target: "DesignSystemTests")),
                    .testableTarget(target: .project(path: "Modules/Core/ItemMoves", target: "ItemMovesTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacKit", target: "MacKitTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacShell", target: "MacShellTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacNotes", target: "MacNotesTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacJournal", target: "MacJournalTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacCalendar", target: "MacCalendarTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacTasks", target: "MacTasksTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacCollections", target: "MacCollectionsTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacMail", target: "MacMailTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacInbox", target: "MacInboxTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacSemp", target: "MacSempTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacHabits", target: "MacHabitsTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacSleep", target: "MacSleepTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacRecordings", target: "MacRecordingsTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacSettings", target: "MacSettingsTests")),
                    .testableTarget(target: .project(path: "Modules/Mac/MacSharing", target: "MacSharingTests")),
                    .testableTarget(target: .project(path: "Projects/MacApp", target: "\(macApp)Tests")),
                ],
                options: .options(language: "en", region: "US")
            ),
            runAction: .runAction(configuration: .debug),
            archiveAction: .archiveAction(configuration: .release)
        ),
        // The app's XCUITest bundle, on an iOS simulator only (see AlldotsUITests in Projects/App/Project.swift), in
        // a scheme of its own because it needs a booted simulator.
        .scheme(
            name: "\(app)UITests",
            shared: true,
            buildAction: .buildAction(targets: [.project(path: "Projects/App", target: app)]),
            testAction: .targets(
                [.testableTarget(target: .project(path: "Projects/App", target: "\(app)UITests"))],
                options: .options(language: "en", region: "US")
            ),
            runAction: .runAction(configuration: .debug)
        ),
    ],
    generationOptions: .options(autogeneratedWorkspaceSchemes: .disabled)
)
