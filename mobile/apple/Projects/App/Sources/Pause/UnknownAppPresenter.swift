import Combine
import Foundation

/// The "unknown app" screen that `ShowUnknownAppIntent` asks for: the name of an app the catalog does not hold,
/// shown by one scene of the app (`UnknownAppPresentation`) until the person closes it.
///
/// It is one per process, because the system runs the intent outside any scene; the screen is shown by the first
/// active scene that claims it, so only one window shows it. A second request replaces the first.
@MainActor
final class UnknownAppPresenter: ObservableObject {

    // MARK: - Shared
    static let shared = UnknownAppPresenter()

    // MARK: - Published Properties
    /// The name the phone reported for the app, while the screen is asked for.
    @Published private(set) var appName: String?
    /// The scene that shows the screen; nil until an active scene claims it.
    @Published private(set) var scene: UUID?

    // MARK: - Methods
    /// Asks a scene to show the screen for `appName`; a screen that is shown already changes to it.
    func present(appName: String) {
        self.appName = appName
    }

    /// Lets the active scene `scene` show the screen, unless another scene already does or none is asked for.
    func claim(scene: UUID) {
        guard appName != nil, self.scene == nil else { return }
        self.scene = scene
    }

    /// The person closed the screen, or the system dismissed it.
    func dismiss() {
        appName = nil
        scene = nil
    }
}
