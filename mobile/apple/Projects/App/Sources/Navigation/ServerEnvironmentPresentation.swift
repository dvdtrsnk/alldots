import Combine
import Foundation

/// The debug menu sheet of one window, which the sign-in form's hidden gesture opens
/// (`NavigationContext.openDebugMenu()`). The window's `NavigationContext` closes it with the sheets of the window's
/// stacks, so that what covers the whole window, as the wake guard does, has no sheet above it.
@MainActor
final class ServerEnvironmentPresentation: ObservableObject {

    // MARK: - Published Properties
    /// Whether the window shows the sheet; the sheet sets it to false when the person closes it.
    @Published var isPresented = false
}
