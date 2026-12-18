import CoreKit
import DesignSystem
import SwiftUI

/// The time axis of the diary: a row of years, months and days that move together. All rows show the same moment in
/// their middle, each at its own scale, so a day sits under its month and the month under its year.
///
/// On iOS the rows are UIKit scroll views that follow one another synchronously and are moved to a period by Core
/// Animation, which plays them in the render server whatever the main thread is doing (`JournalAxisUIView`). On macOS
/// they are SwiftUI scroll views (`JournalAxisSwiftUIView`).
///
/// The axis draws no background of its own: the screen lays it on glass. A divider ends it under the last row.
struct JournalAxisView: View {

    // MARK: - Dependencies
    let rows: [JournalAxisRow]
    let selectionStart: String
    let selectionKind: JournalPeriodKind
    let onSelect: (JournalAxisCell) -> Void
    let onMove: (String) -> Void
    /// Told `true` when a row starts to move the axis and `false` when the axis comes to rest.
    let onMoving: (Bool) -> Void

    // MARK: - Body
    var body: some View {
        #if os(iOS)
        JournalAxisHost(
            rows: rows,
            selectionStart: selectionStart,
            selectionKind: selectionKind,
            onSelect: onSelect,
            onMove: onMove,
            onMoving: onMoving
        )
        .overlay(alignment: .bottom) { JournalDivider() }
        // The periods sit in cells of a fixed size, so their text may grow only as far as the cells hold it.
        .dynamicTypeSize(...JournalAxisLayout.largestText)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("journal.axis.label", bundle: .module))
        #else
        JournalAxisSwiftUIView(
            rows: rows,
            selectionStart: selectionStart,
            selectionKind: selectionKind,
            onSelect: onSelect,
            onMove: onMove,
            onMoving: onMoving
        )
        #endif
    }
}

// MARK: - Layout
/// The sizes the axis is laid out with, on both platforms.
enum JournalAxisLayout {

    /// The space around each row.
    static let rowSpacing: CGFloat = 2
    /// The room between the last row and the divider under it, as between the calendar's week strip and its divider.
    static let dividerGap: CGFloat = 3
    /// The largest text size whose periods still fit their cells.
    static let largestText: DynamicTypeSize = .xxLarge
    /// How close to the edge of the windows a scroll may rest before they move: a year, so that the periods around
    /// the one in the middle are always there.
    static let edgeDays: Double = 365

    /// How tall the axis is for rows of `kinds`, one under another.
    static func height(of kinds: [JournalPeriodKind]) -> CGFloat {
        kinds.reduce(0) { $0 + $1.height + rowSpacing } + (kinds.isEmpty ? 0 : dividerGap)
    }

    /// Where the row at `index` of `kinds` starts, from the top of the axis.
    static func top(ofRow index: Int, in kinds: [JournalPeriodKind]) -> CGFloat {
        kinds.prefix(index).reduce(0) { $0 + $1.height + rowSpacing } + rowSpacing / 2
    }
}
