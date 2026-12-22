import Foundation

/// Keeps a screen model for a while after its page is gone, so that what the person sent or saved a moment before still
/// reaches the server: releasing the model cancels its work.
@MainActor
enum SempFarewell {

    static func keep(_ store: AnyObject, for duration: Duration) {
        Task {
            try? await Task.sleep(for: duration)
            withExtendedLifetime(store) {}
        }
    }
}
