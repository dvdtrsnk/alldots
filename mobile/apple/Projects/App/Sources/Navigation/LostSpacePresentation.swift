import Combine
import Foundation

/// The notice of one window that the space it showed is no longer available. The window's `NavigationContext` raises
/// it (`closeLostSpaces()`), and the person closes it.
@MainActor
final class LostSpacePresentation: ObservableObject {

    // MARK: - Published Properties
    /// Whether the window shows the notice; the alert sets it to false when the person closes it.
    @Published var isShown = false
}
