import AppKit
import DesignSystem
import SwiftUI

/// The surfaces of the Mac app, in the warm white and the near black of the app's paper. A page needs no background of
/// its own: the shell draws `page` behind it.
public enum MacColors {

    /// Behind a page.
    public static let page = Color(light: 0xFDFCFB, dark: 0x151618)
    /// The tint of the sidebar's glass.
    public static let sidebar = Color(light: 0xF4F2EE, dark: 0x0E0F10)
    /// A card, a field on a page, the tint of the glass of bars and panels.
    public static let floating = Color(light: 0xFFFFFF, dark: 0x232427)
    /// What stands out of a track inside glass: the active tab.
    public static let raised = Color(nsColor: NSColor(name: nil) { appearance in
        let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        return NSColor(white: 1, alpha: isDark ? 0.16 : 0.95)
    })
    /// The opaque capsule of actions in a panel.
    public static let actionBar = Color(light: 0xEFEDEA, dark: 0x323337)
    /// The fill of the selected day or period, which has white text: the accent, in dark deep enough for that text.
    public static let selection = Color(light: 0x164A78, dark: 0x4277AC)
    /// The selected segment, neutral as the one of the iPhone's segmented control.
    static let segment = Color(light: 0xFFFFFF, dark: 0x5A5A5F)
    /// A hairline between two surfaces.
    public static let separator = Color.primary.opacity(0.09)
    /// The text of an `NSTextView` or an `NSTextField`. Not `labelColor`: glass gives its AppKit views a vibrant
    /// appearance, in which that one is paler.
    public static let text = NSColor(Color.primary)
    /// The quieter text there, for the same reason not `secondaryLabelColor`.
    public static let secondaryText = NSColor(Color.secondary)
    /// The tint of the glass of bars and panels: `floating`, thinner in light, where dark text stays readable over more
    /// of the page than light text does in dark.
    static let glassTint = Color(nsColor: NSColor(name: nil) { appearance in
        let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        return NSColor(floating).withAlphaComponent(isDark ? 0.75 : 0.5)
    })
    /// `.secondary` inside glass.
    static let secondaryOnGlass = Color.primary.opacity(0.8)
    /// `.tertiary` inside glass, for symbols and hints.
    static let tertiaryOnGlass = Color.primary.opacity(0.45)
    /// The fill the system's buttons take from the foreground levels inside glass.
    static let fillOnGlass = Color.primary.opacity(0.1)
    /// The edge of a fill with Increase Contrast.
    static let contrastEdge = Color.primary.opacity(0.4)
}
