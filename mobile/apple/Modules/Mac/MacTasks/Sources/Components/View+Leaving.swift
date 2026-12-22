import AppKit
import SwiftUI

// MARK: - Leaving
extension View {

    /// Runs `finish` when this view goes away and when the app quits, for text that is typed and not sent yet. It
    /// answers whether it sent something; the app then stays a moment longer for the device to take it.
    func onLeaving(_ finish: @escaping @MainActor () -> Bool) -> some View {
        onDisappear { _ = finish() }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in
                guard finish() else { return }
                let end = Date(timeIntervalSinceNow: 0.4)
                while Date() < end { RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.02)) }
            }
    }
}
