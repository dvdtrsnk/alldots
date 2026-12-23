import SwiftUI

/// The measures of the Mac app, denser than the iPhone's.
public enum MacMetrics {

    // MARK: - Window
    public static let tabStripHeight: CGFloat = 38
    public static let pageHeaderHeight: CGFloat = 40

    // MARK: - Rows
    /// A row of the sidebar or of a plain list.
    public static let rowHeight: CGFloat = 28
    /// A row of a list with an avatar or a checkbox.
    public static let tallRowHeight: CGFloat = 32

    // MARK: - Reading
    /// The widest column of text.
    public static let readingWidth: CGFloat = 760
    /// The margin beside the column in a narrow window.
    public static let readingMargin: CGFloat = 40

    // MARK: - Radius
    public enum Radius {

        /// A row, a button, a field.
        public static let small: CGFloat = 6
        /// A card, a popover's inner panel.
        public static let medium: CGFloat = 8
        /// A floating panel.
        public static let large: CGFloat = 12
    }

    // MARK: - Spacing
    public enum Spacing {

        public static let tiny: CGFloat = 4
        public static let small: CGFloat = 8
        public static let medium: CGFloat = 12
        public static let large: CGFloat = 24
    }

    // MARK: - Fill
    /// The opacities of the label colour that fill what the pointer is over, what is selected and what is pressed.
    public enum Fill {

        public static let hover: Double = 0.05
        public static let selected: Double = 0.09
        public static let pressed: Double = 0.12
    }

    // MARK: - Motion
    /// Every animation of the app is this short; nil with Reduce Motion, when nothing is animated.
    @MainActor public static var animation: Animation? {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? nil : .easeOut(duration: 0.16)
    }
}

/// The type of the Mac app. Text the person reads or writes at length takes `reading(scale:)` with
/// `@Environment(\.macTextScale)`.
public enum MacTypography {

    public static let pageTitle = Font.system(size: 28, weight: .bold)
    public static let sectionTitle = Font.system(size: 17, weight: .semibold)
    public static let body = Font.system(size: 13)
    public static let bodyStrong = Font.system(size: 13, weight: .medium)
    /// Second lines, metadata, times.
    public static let caption = Font.system(size: 11.5)
    /// The header over a group of rows.
    public static let groupHeader = Font.system(size: 11.5, weight: .semibold)

    public static let readingSize: CGFloat = 15

    public static func reading(scale: CGFloat) -> Font { .system(size: readingSize * scale) }
}

// MARK: - Environment
extension EnvironmentValues {

    /// The zoom of View > Zoom In and Zoom Out, 1 for the actual size, for text to read and write.
    @Entry public var macTextScale: CGFloat = 1
}
