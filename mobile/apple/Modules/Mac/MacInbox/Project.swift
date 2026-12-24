import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "MacInbox",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "MacInbox",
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
            "MacInboxTests",
            for: "MacInbox",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "MacKit", path: "../MacKit"),
                .project(target: "MacNotes", path: "../MacNotes"),
            ]
        ),
    ],
    resourceSynthesizers: []
)
