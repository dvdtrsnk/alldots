import SwiftUI

/// The symbol of a kind on a tile in its color, pale as the chip of a card on the iPhone.
struct InboxSymbol: View {

    // MARK: - Dependencies
    let symbol: String
    let tint: Color
    let size: CGFloat

    // MARK: - Body
    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * 0.48, weight: .semibold))
            .foregroundStyle(tint)
            .frame(width: size, height: size)
            .background(tint.opacity(0.14), in: .rect(cornerRadius: size * 0.27))
            .accessibilityHidden(true)
    }
}
