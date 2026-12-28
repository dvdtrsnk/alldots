import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "MacCalendar",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "MacCalendar",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem"),
                .project(target: "ItemMoves", path: "../../Core/ItemMoves"),
                .project(target: "MacKit", path: "../MacKit"),
            ],
            resources: ["Resources/**"]
        ),
        AlldotsProject.tests(
            "MacCalendarTests",
            for: "MacCalendar",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "MacKit", path: "../MacKit"),
            ]
        ),
    ],
    resourceSynthesizers: []
)
