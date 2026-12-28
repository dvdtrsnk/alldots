import CoreKit
import SwiftUI

/// The screens of the Overview feature. A screen calls `makeModel` once, when SwiftUI creates its `@StateObject`, and
/// owns that model for as long as SwiftUI keeps the screen. The search overlay makes its own model each time it opens.
@MainActor
public enum OverviewScreenFactory {

    // MARK: - Screens
    /// `title` is the name of the space when the overview is the one of a space, and nil for the personal overview.
    /// `top` is drawn above the first row of the list, and may show nothing.
    public static func overview(
        title: String? = nil,
        top: AnyView? = nil,
        makeModel: @escaping @MainActor () -> any OverviewScreenModel,
        makeSearch: @escaping @MainActor () -> any SearchScreenModel,
        router: any OverviewRouting
    ) -> some View {
        OverviewScreen(
            viewModel: OverviewViewModel(model: makeModel(), router: router),
            makeSearch: makeSearch,
            router: router,
            title: title,
            top: top
        )
    }
}
