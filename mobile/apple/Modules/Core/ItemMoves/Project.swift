import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "ItemMoves",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "ItemMoves",
            platform: .all,
            dependencies: [
                .project(target: "CoreKit", path: "../CoreKit"),
                .project(target: "DesignSystem", path: "../DesignSystem"),
            ],
            resources: ["Resources/**"]
        ),
        AlldotsProject.tests(
            "ItemMovesTests",
            for: "ItemMoves",
            platform: .all,
            dependencies: [.project(target: "CoreKit", path: "../CoreKit")]
        ),
    ],
    resourceSynthesizers: []
)
