import SwiftUI

/// The icon tile of a row, drawn as the Settings app draws its own. In light appearance the tile is filled with `tint`
/// under a soft light-to-dark gradient and a bright rim along its top edge, with a white symbol. In dark appearance the
/// tile is near black with a faint rim and the symbol takes `tint`, with a small glow of the same color.
public struct AppIconTile: View {

    // MARK: - Dependencies
    private let symbol: String
    private let tint: Color
    private let size: CGFloat

    // MARK: - Environment
    @Environment(\.colorScheme)
    private var colorScheme

    // MARK: - Init
    public init(symbol: String, tint: Color, size: CGFloat = 30) {
        self.symbol = symbol
        self.tint = tint
        self.size = size
    }

    // MARK: - Body
    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.27, style: .continuous)
        let isDark = colorScheme == .dark
        Image(systemName: symbol)
            .font(.system(size: size * 0.5, weight: .semibold))
            .foregroundStyle(isDark ? tint : Color.white)
            .shadow(
                color: isDark ? tint.opacity(0.35) : .black.opacity(0.2),
                radius: isDark ? 2.5 : 0.75,
                y: isDark ? 0 : 0.5
            )
            .frame(width: size, height: size)
            .background { fill(shape, isDark: isDark) }
            .overlay { rim(shape, isDark: isDark) }
            .accessibilityHidden(true)
    }

    // MARK: - Layers
    @ViewBuilder
    private func fill(_ shape: RoundedRectangle, isDark: Bool) -> some View {
        if isDark {
            shape.fill(LinearGradient(
                colors: [Color(white: 0.17), Color(white: 0.05)],
                startPoint: .top,
                endPoint: .bottom
            ))
        } else {
            shape
                .fill(tint)
                .overlay {
                    shape.fill(LinearGradient(
                        stops: [
                            .init(color: .white.opacity(0.28), location: 0),
                            .init(color: .white.opacity(0), location: 0.55),
                            .init(color: .black.opacity(0.1), location: 1)
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    ))
                }
        }
    }

    private func rim(_ shape: RoundedRectangle, isDark: Bool) -> some View {
        shape.strokeBorder(
            LinearGradient(
                colors: isDark
                    ? [.white.opacity(0.22), .white.opacity(0.03)]
                    : [.white.opacity(0.5), .black.opacity(0.1)],
                startPoint: .top,
                endPoint: .bottom
            ),
            lineWidth: 0.75
        )
    }
}
