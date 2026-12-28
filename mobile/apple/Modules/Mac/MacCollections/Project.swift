import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "MacCollections",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "MacCollections",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem"),
                .project(target: "ItemMoves", path: "../../Core/ItemMoves"),
                .project(target: "MacKit", path: "../MacKit"),
                .project(target: "MacNotes", path: "../MacNotes")
            ],
            resources: ["Resources/**"]
        ),
        AlldotsProject.tests(
            "MacCollectionsTests",
            for: "MacCollections",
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
