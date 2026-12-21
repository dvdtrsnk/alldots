import CoreKit
import DesignSystem
import SwiftUI

/// The icon of a page, a tab or a sidebar row: an SF Symbol in a color, the same symbol and color the iPhone app gives
/// the thing.
public struct MacPageIcon: Hashable, Codable, Sendable {

    // MARK: - Properties
    public let symbol: String
    /// `#RRGGBB`; nil draws the symbol in the color of secondary text.
    public let hex: String?

    // MARK: - Init
    public init(symbol: String, hex: String? = nil) {
        self.symbol = symbol
        self.hex = hex
    }
}

/// An icon as a small tile, the way the iPhone app's overview draws it, or as a bare symbol.
public struct MacPageIconView: View {

    // MARK: - Style
    public enum Style: Sendable {

        case tile
        case symbol
    }

    // MARK: - Dependencies
    private let icon: MacPageIcon
    private let size: CGFloat
    private let style: Style

    // MARK: - Init
    public init(_ icon: MacPageIcon, size: CGFloat = 18, style: Style = .tile) {
        self.icon = icon
        self.size = size
        self.style = style
    }

    // MARK: - Body
    public var body: some View {
        if style == .tile, let color = Color(macHex: icon.hex) {
            AppIconTile(symbol: icon.symbol, tint: color, size: size)
        } else {
            Image(systemName: icon.symbol)
                .font(.system(size: size * 0.78, weight: .medium))
                .foregroundStyle(Color(macHex: icon.hex) ?? Color.secondary)
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        }
    }
}

// MARK: - Hex
extension Color {

    /// The color of a stored `#RRGGBB` value, or nil when `macHex` is missing or not of that form. The near black the
    /// recordings use turns light in dark appearance, where it would not show.
    public init?(macHex hex: String?) {
        guard let hex, hex.hasPrefix("#"), hex.count == 7, let value = UInt32(hex.dropFirst(), radix: 16) else {
            return nil
        }
        self.init(light: value, dark: value == 0x1C1C1E ? 0xAEAEB2 : value)
    }
}
