import CoreKit
import SwiftUI

/// The screens of the Spaces feature: the spaces of the person, and the settings of one. A screen calls `makeModel`
/// once, when SwiftUI creates its `@StateObject`, and owns that model for as long as SwiftUI keeps the screen.
@MainActor
public enum SpacesScreenFactory {

    // MARK: - Screens
    public static func spaces(
        makeModel: @escaping @MainActor () -> any SpacesScreenModel,
        router: any SpacesRouting
    ) -> some View {
        SpacesScreen(viewModel: SpacesViewModel(model: makeModel(), router: router))
    }

    public static func spaceSettings(
        makeModel: @escaping @MainActor () -> any SpaceSettingsScreenModel,
        router: any SpacesRouting
    ) -> some View {
        SpaceSettingsScreen(viewModel: SpaceSettingsViewModel(model: makeModel(), router: router))
    }
}
