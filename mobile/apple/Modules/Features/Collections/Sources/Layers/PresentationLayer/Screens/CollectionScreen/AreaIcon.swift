import DesignSystem
import SwiftUI

/// The mark of an area: a disc of its colour holding its SF Symbol in white or its emoji on a pale disc, as a
/// reminders list shows its icon. An area without an icon is a plain disc.
struct AreaIcon: View {

    // MARK: - Dependencies
    let icon: String?
    let color: Color
    let size: CGFloat

    // MARK: - Body
    var body: some View {
        ZStack {
            Circle().fill(isEmoji ? color.opacity(0.28) : color)
            if let icon, !icon.isEmpty {
                if AreaStyle.isSymbol(icon) {
                    Image(systemName: icon)
                        .font(.system(size: size * 0.46, weight: .semibold))
                        .foregroundStyle(.white)
                } else {
                    Text(verbatim: icon).font(.system(size: size * 0.5))
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var isEmoji: Bool {
        guard let icon, !icon.isEmpty else { return false }
        return !AreaStyle.isSymbol(icon)
    }
}

#Preview {
    HStack {
        AreaIcon(icon: "house.fill", color: Color(red: 0.92, green: 0.3, blue: 0.24), size: 56)
        AreaIcon(icon: "🏠", color: Color(red: 0.92, green: 0.3, blue: 0.24), size: 56)
        AreaIcon(icon: nil, color: .gray, size: 56)
    }
}
