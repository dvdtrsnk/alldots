import CoreKit
import SwiftUI

/// A tab restored at launch may ask for its page before the device has read which app modules are on. Until then the
/// schema leaves their databases out, and the page reads as not found. So the first times it is, the page is read again
/// by itself, still loading, and only then says so.
struct LaunchRetry: ViewModifier {

    // MARK: - Dependencies
    let isMissing: Bool
    @Binding var attempts: Int
    let retry: () -> Void

    // MARK: - Properties
    private static let pauses: [Duration] = [.milliseconds(500), .milliseconds(1_500), .seconds(3)]

    /// Whether a page that is missing is still to be asked for again.
    static func isPending(_ attempts: Int) -> Bool { attempts < pauses.count }

    // MARK: - Body
    func body(content: Content) -> some View {
        content.task(id: isMissing) {
            guard isMissing, Self.isPending(attempts) else { return }
            guard (try? await Task.sleep(for: Self.pauses[attempts])) != nil else { return }
            attempts += 1
            retry()
        }
    }
}
