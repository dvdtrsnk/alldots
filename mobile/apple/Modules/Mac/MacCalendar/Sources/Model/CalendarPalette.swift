import AppKit
import DesignSystem
import SwiftUI

/// The colours of the calendar grid. The grid stands on the plain page colour, and what marks the present is the red of
/// the system Calendar.
enum CalendarPalette {

    // MARK: - Grid
    static let today = NSColor.systemRed
    static let line = NSColor.separatorColor
    static let page = NSColor(name: nil) { appearance in
        appearance.isDark ? NSColor(white: 0.117, alpha: 1) : .white
    }
    static let weekend = NSColor(name: nil) { appearance in
        appearance.isDark ? NSColor(white: 1, alpha: 0.028) : NSColor(white: 0, alpha: 0.022)
    }
    static let sleep = NSColor(Theme.Colors.sleep)
    static let warning = NSColor.systemOrange
    static let accent = NSColor(Theme.Colors.appAccent)

    // MARK: - Items
    /// The colour `#RRGGBB`; the app's accent for anything else, such as an event that has no calendar yet.
    static func tint(_ hex: String) -> NSColor {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return accent }
        return NSColor(
            srgbRed: CGFloat((value >> 16) & 0xFF) / 255,
            green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255,
            alpha: 1
        )
    }

    /// Text in the colour of its calendar, as dark (or in the dark as light) as it has to be to be read on the
    /// calendar's own light fill.
    static func text(on tint: NSColor) -> NSColor {
        NSColor(name: nil) { appearance in
            appearance.isDark
                ? tint.blended(withFraction: 0.62, of: .white) ?? tint
                : tint.blended(withFraction: 0.56, of: .black) ?? tint
        }
    }

    /// The fill of a block of the colour `tint`, opaque, so that a block over another hides it.
    static func fill(_ tint: NSColor, strength: CGFloat) -> NSColor {
        NSColor(name: nil) { appearance in
            var page = NSColor.white
            appearance.performAsCurrentDrawingAppearance { page = Self.page.usingColorSpace(.sRGB) ?? .white }
            return page.blended(withFraction: strength * (appearance.isDark ? 1.5 : 1), of: tint) ?? tint
        }
    }
}

// MARK: - Appearance
extension NSAppearance {

    var isDark: Bool { bestMatch(from: [.darkAqua, .aqua]) == .darkAqua }
}

// MARK: - SwiftUI
extension Color {

    /// The colour of a calendar, `#RRGGBB`.
    init(calendar hex: String) {
        self.init(nsColor: CalendarPalette.tint(hex))
    }
}
