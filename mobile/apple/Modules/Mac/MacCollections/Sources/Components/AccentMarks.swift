import DesignSystem
import MacKit
import SwiftUI

// MARK: - Marks
extension View {

    /// The ring around what the keyboard is in: a cell of the table, a tile of the gallery, a value being typed.
    func keyboardRing(isShown: Bool = true, radius: CGFloat = MacMetrics.Radius.small) -> some View {
        overlay {
            if isShown {
                RoundedRectangle(cornerRadius: radius)
                    .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
                    .allowsHitTesting(false)
            }
        }
    }
}

/// Where what is dragged would land.
struct DropMark: View {

    var radius = MacMetrics.Radius.small

    var body: some View {
        RoundedRectangle(cornerRadius: radius)
            .fill(Theme.Colors.appAccent.opacity(0.08))
            .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
            .allowsHitTesting(false)
    }
}
