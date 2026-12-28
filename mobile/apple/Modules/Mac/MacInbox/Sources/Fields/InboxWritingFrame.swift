import MacKit
import SwiftUI

// MARK: - Writing
extension View {

    /// The frame of a larger text to write in.
    func inboxWriting() -> some View {
        padding(.horizontal, 12)
            .padding(.vertical, 9)
            .macCard()
    }
}
