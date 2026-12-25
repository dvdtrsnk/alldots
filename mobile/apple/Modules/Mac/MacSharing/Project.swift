import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "MacSharing",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "MacSharing",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem"),
                .project(target: "MacKit", path: "../MacKit"),
            ],
            resources: ["Resources/**"]
        ),
        AlldotsProject.tests(
            "MacSharingTests",
            for: "MacSharing",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "MacKit", path: "../MacKit"),
            ]
        ),
    ],
    resourceSynthesizers: []
)
