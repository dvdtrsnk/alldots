import DesignSystem
import SwiftUI

/// The surfaces of the Mac app, in the warm white and the near black of the app's paper. A page needs no background of
/// its own: the shell draws `page` behind it.
public enum MacColors {

    /// Behind a page.
    public static let page = Color(light: 0xFDFCFB, dark: 0x151618)
    /// The sidebar and the tab strip.
    public static let sidebar = Color(light: 0xF4F2EE, dark: 0x0E0F10)
    /// A panel that floats over the window, a popover's inner card, a field on a page.
    public static let floating = Color(light: 0xFFFFFF, dark: 0x232427)
    /// A hairline between two surfaces.
    public static let separator = Color.primary.opacity(0.09)
}
