import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "MacNotes",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "MacNotes",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem"),
                .project(target: "MacKit", path: "../MacKit")
            ],
            resources: ["Resources/**"]
        ),
        AlldotsProject.tests(
            "MacNotesTests",
            for: "MacNotes",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem"),
                .project(target: "MacKit", path: "../MacKit")
            ]
        )
    ],
    resourceSynthesizers: []
)
