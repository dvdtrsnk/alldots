import MacKit
import SwiftUI

// MARK: - Writing
extension View {

    /// The frame of a larger text to write in.
    func inboxWriting(isActive: Bool) -> some View {
        padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                    .strokeBorder(Color.primary.opacity(isActive ? 0.24 : 0.11))
                    .allowsHitTesting(false)
            }
    }
}
