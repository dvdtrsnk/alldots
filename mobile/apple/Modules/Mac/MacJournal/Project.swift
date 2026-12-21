import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "MacJournal",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "MacJournal",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem"),
                .project(target: "MacKit", path: "../MacKit"),
                .project(target: "MacNotes", path: "../MacNotes"),
            ],
            resources: ["Resources/**"]
        ),
        AlldotsProject.tests(
            "MacJournalTests",
            for: "MacJournal",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "MacKit", path: "../MacKit"),
            ]
        ),
    ],
    resourceSynthesizers: []
)
