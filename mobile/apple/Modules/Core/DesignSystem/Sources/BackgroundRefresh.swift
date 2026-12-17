import SwiftUI

/// Keeps a screen's data fresh without the user asking for it: no pull to refresh and no spinner. While the view is
/// on screen and the app is active it runs `refresh` again after `interval` (never when it is nil), and immediately
/// when the screen comes back or the app returns to the foreground.
private struct BackgroundRefresh: ViewModifier {

    // MARK: - Dependencies
    @Environment(\.scenePhase)
    private var scenePhase
    let interval: Duration?
    let refresh: @MainActor () async -> Void

    // MARK: - State
    @State private var hasStarted = false

    // MARK: - Body
    func body(content: Content) -> some View {
        content.task(id: scenePhase) {
            guard scenePhase == .active else { return }
            // The first run follows the load the screen has just started itself.
            if hasStarted { await refresh() }
            hasStarted = true
            while let interval, !Task.isCancelled {
                try? await Task.sleep(for: interval)
                if Task.isCancelled { break }
                await refresh()
            }
        }
    }
}

public extension View {

    /// Refreshes silently in the background while this view is visible; see `BackgroundRefresh`.
    func refreshesInBackground(
        every interval: Duration? = .seconds(30),
        perform refresh: @escaping @MainActor () async -> Void
    ) -> some View {
        modifier(BackgroundRefresh(interval: interval, refresh: refresh))
    }
}
