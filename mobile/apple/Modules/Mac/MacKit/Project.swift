import ProjectDescription
import ProjectDescriptionHelpers

let project = Project(
    name: "MacKit",
    options: .options(automaticSchemesOptions: .disabled),
    settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true),
    targets: [
        AlldotsProject.framework(
            "MacKit",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem")
            ],
            resources: ["Resources/**"]
        ),
        AlldotsProject.tests(
            "MacKitTests",
            for: "MacKit",
            platform: .mac,
            dependencies: [
                .project(target: "CoreKit", path: "../../Core/CoreKit"),
                .project(target: "DesignSystem", path: "../../Core/DesignSystem")
            ]
        )
    ],
    resourceSynthesizers: []
)
