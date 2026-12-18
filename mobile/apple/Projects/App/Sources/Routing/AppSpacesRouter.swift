import CoreKit
import SpacesFeature

/// Routes of the Spaces feature, inside the profile sheet: the settings of a space are pushed onto the sheet's own
/// stack over the spaces page, and leave it when the person has no more access to the space.
@MainActor
final class AppSpacesRouter {

    // MARK: - Dependencies
    private let path: AccountPath

    // MARK: - Init
    init(path: AccountPath) {
        self.path = path
    }
}

// MARK: - Protocol conformance
extension AppSpacesRouter: SpacesRouting {

    /// Pushes the settings of the space, unless they already are the page on top (a second tap that arrived with the
    /// first).
    func showSettings(spaceId: String) {
        let page = ProfileSheetPage.spaceSettings(spaceId: spaceId)
        guard path.pages.last != page else { return }
        path.pages.append(page)
    }

    /// Removes the settings page from the top of the stack; any other page on top stays.
    func closeSettings() {
        guard case .spaceSettings = path.pages.last else { return }
        path.pages.removeLast()
    }
}
