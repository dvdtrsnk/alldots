import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The mark of an item: its initials, or the type of a file, on a tint; round for people and projects and a rounded
/// square for everything else.
struct ItemBadge: View {

    // MARK: - Dependencies
    let title: String
    let tint: Color
    let isRound: Bool
    var label: String?
    var size: CGFloat = 20

    // MARK: - Body
    var body: some View {
        ZStack {
            shape.fill(tint.opacity(0.18))
            Text(label ?? initials)
                .font(.system(size: size * (label == nil ? 0.42 : 0.34), weight: .semibold))
                .foregroundStyle(tint.readable)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .padding(.horizontal, 1)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

// MARK: - Subviews
private extension ItemBadge {

    var shape: AnyShape {
        isRound ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: size * 0.26, style: .continuous))
    }

    /// The first letters of the first two words of the title.
    var initials: String {
        title.split(separator: " ").prefix(2).compactMap(\.first).map { String($0).uppercased() }.joined()
    }
}

// MARK: - Files
extension ItemBadge {

    /// What the mark of a file says: its type, else the extension of its name.
    static func fileLabel(type: String?, name: String) -> String? {
        if let type { return type }
        let ending = (name as NSString).pathExtension
        return ending.isEmpty || ending.count > 5 ? nil : ending.uppercased()
    }
}

// MARK: - Contrast
extension Color {

    /// This colour as text on a pale fill of itself: moved towards the label colour, because a stored yellow or green
    /// alone would not be read.
    var readable: Color { mix(with: .primary, by: 0.3) }
}
