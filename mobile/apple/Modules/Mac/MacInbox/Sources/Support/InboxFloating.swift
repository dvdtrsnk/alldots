import MacKit
import SwiftUI

// MARK: - Floating
extension View {

    /// A note that floats over the card.
    func inboxFloating() -> some View {
        background(MacColors.floating, in: .rect(cornerRadius: 9))
            .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(Color.primary.opacity(0.1)) }
            .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
    }
}
