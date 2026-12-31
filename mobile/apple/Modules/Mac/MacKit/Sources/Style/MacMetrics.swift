import SwiftUI

/// The measures of the Mac app, denser than the iPhone's.
public enum MacMetrics {

    // MARK: - Window
    public static let tabStripHeight: CGFloat = 42
    /// The strip of the tabs of one pane, under that of the workspaces.
    public static let paneBarHeight: CGFloat = 36
    public static let pageHeaderHeight: CGFloat = 40

    // MARK: - Rows
    /// A row of the sidebar or of a plain list.
    public static let rowHeight: CGFloat = 28
    /// A row of a list with an avatar or a checkbox.
    public static let tallRowHeight: CGFloat = 32
    /// A result of the palette.
    public static let paletteRowHeight: CGFloat = 40

    // MARK: - Reading
    /// The widest column of text.
    public static let readingWidth: CGFloat = 760
    /// The margin beside the column in a narrow window.
    public static let readingMargin: CGFloat = 40

    // MARK: - Glass
    /// The heights of glass shapes.
    public enum Glass {

        /// A shape in the tab strip.
        public static let strip: CGFloat = 30
        /// A group of buttons in a page header.
        public static let group: CGFloat = 28
        /// A floating bar of one line.
        public static let bar: CGFloat = 40
    }

    // MARK: - Radius
    public enum Radius {

        /// A field in a row, a key cap, a fill inside a card.
        public static let small: CGFloat = 6
        /// A row of a list or of the sidebar.
        public static let row: CGFloat = 8
        /// A thumbnail, a highlight, a notice or a drop mark that is not a card.
        public static let medium: CGFloat = 10
        /// A card, and what shares its corner.
        public static let card: CGFloat = 16
        /// A floating panel, a bar of more than one line, the slid-in sidebar.
        public static let large: CGFloat = 16
        /// The palette, quick create, move project, the sign-in card.
        public static let palette: CGFloat = 24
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

    // MARK: - Shadow
    /// The shadow of something opaque that floats, for `macShadow(_:)`. Glass brings its own.
    public struct Shadow: Sendable {

        /// A page that floats over another one: the peek, the panel of Semp.
        public static let place = Shadow(opacity: 0.2, radius: 16, offset: CGSize(width: -3, height: 0))
        /// A row or a card under the pointer that drags it.
        public static let drag = Shadow(opacity: 0.18, radius: 8, offset: CGSize(width: 0, height: 3))

        let opacity: Double
        let radius: CGFloat
        let offset: CGSize
    }

    // MARK: - Motion
    /// Moves everything that has no curve of its own; nil with Reduce Motion.
    @MainActor public static var animation: Animation? { motion(.easeOut(duration: 0.16)) }
    /// Opens a panel and the slid-in sidebar; nil with Reduce Motion.
    @MainActor public static var panelAnimation: Animation? { motion(.spring(duration: 0.22, bounce: 0)) }
    /// How long `panelAnimation` moves what it moves.
    public static let panelAnimationDuration = Duration.milliseconds(220)

    @MainActor
    static func motion(
        _ animation: Animation,
        isReduced: Bool = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    ) -> Animation? {
        isReduced ? nil : animation
    }
}

/// The type of the Mac app. Text the person reads or writes at length takes `reading(scale:)` with
/// `@Environment(\.macTextScale)`.
public enum MacTypography {

    public static let pageTitle = Font.system(size: pageTitleSize, weight: .bold)
    /// The title of a page in the peek or in another panel at the side.
    public static let panelTitle = Font.system(size: panelTitleSize, weight: .bold)
    public static let sectionTitle = Font.system(size: 17, weight: .semibold)
    public static let body = Font.system(size: 13)
    public static let bodyStrong = Font.system(size: 13, weight: .medium)
    /// Second lines, metadata, times.
    public static let caption = Font.system(size: 11.5)
    /// The header over a group of rows.
    public static let groupHeader = Font.system(size: 11.5, weight: .semibold)
    /// What the person types into the palette.
    public static let paletteField = Font.system(size: 22)
    /// The title of a result in the palette.
    public static let paletteRow = Font.system(size: 14)

    /// The sizes of the titles for a title that is edited in an AppKit field.
    public static let pageTitleSize: CGFloat = 28
    public static let panelTitleSize: CGFloat = 21

    public static let readingSize: CGFloat = 15

    public static func reading(scale: CGFloat) -> Font { .system(size: readingSize * scale) }
}

// MARK: - Environment
extension EnvironmentValues {

    /// The zoom of View > Zoom In and Zoom Out, 1 for the actual size, for text to read and write.
    @Entry public var macTextScale: CGFloat = 1
}
