import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "MacTasks",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "MacTasks",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem"),
                .project(target: "ItemMoves", path: "../../Core/ItemMoves"),
                .project(target: "MacKit", path: "../MacKit"),
                .project(target: "MacNotes", path: "../MacNotes"),
            ],
            resources: ["Resources/**"]
        ),
        AlldotsProject.tests(
            "MacTasksTests",
            for: "MacTasks",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "MacKit", path: "../MacKit"),
            ]
        ),
    ],
    resourceSynthesizers: []
)
