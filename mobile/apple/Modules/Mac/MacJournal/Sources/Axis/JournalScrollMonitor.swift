import AppKit

/// Hands the scroll events of a window to a view before SwiftUI routes them. SwiftUI takes a scroll to the scroll view
/// under the pointer, past the views that lie over it, and a scroll view decides by itself what a gesture is.
@MainActor
final class JournalScrollMonitor {

    // MARK: - Properties
    private var monitor: Any?

    // MARK: - Methods
    /// Calls `take` with each scroll event of `window` and swallows the ones it takes; nil stops.
    func watch(_ window: NSWindow?, take: @escaping @MainActor (NSEvent) -> Bool) {
        monitor.map(NSEvent.removeMonitor)
        monitor = nil
        guard let window else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak window] event in
            MainActor.assumeIsolated {
                guard let window, event.window === window, window.attachedSheet == nil else { return false }
                return take(event)
            } ? nil : event
        }
    }

    isolated deinit { monitor.map(NSEvent.removeMonitor) }
}
