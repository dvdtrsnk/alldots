import CoreKit
import SwiftUI

/// The scheduled days of a habit as columns of weeks, Monday at the top, like a contribution graph. A day the schedule
/// does not give is a faint empty square, so a weekends-only habit shows two rows of marks and no gaps to blame. It is
/// one element for VoiceOver, with `summary` as its label, because a hundred squares are no list to read.
struct HabitHeatmap: View {

    // MARK: - Dependencies
    let columns: [[HabitCalendar.Cell]]
    let cellSize: CGFloat
    /// When set, the weeks share the width they are given and the squares grow with it, up to `maxCellSize`.
    var fillsWidth = false
    let summary: String

    private static let maxCellSize: CGFloat = 28

    // MARK: - Body
    var body: some View {
        HStack(spacing: spacing) {
            ForEach(Array(columns.enumerated()), id: \.offset) { _, week in
                VStack(spacing: spacing) {
                    ForEach(week) { cell in
                        square(cell)
                    }
                }
            }
        }
        .frame(maxWidth: fillsWidth ? Self.maxCellSize * CGFloat(columns.count) : nil, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(summary)
    }
}

// MARK: - Subviews
private extension HabitHeatmap {

    var spacing: CGFloat { max(2, cellSize / 5) }

    @ViewBuilder
    func square(_ cell: HabitCalendar.Cell) -> some View {
        let shape = RoundedRectangle(cornerRadius: cellSize / 4, style: .continuous)
        if cell.isFuture {
            sized(shape.fill(Color.clear))
        } else if let mark = cell.mark {
            sized(shape.fill(mark.fill)
                .overlay { if let outline = mark.outline { shape.strokeBorder(outline, lineWidth: 1.5) } })
        } else {
            sized(shape.fill(Color.secondary.opacity(0.1)))
        }
    }

    @ViewBuilder
    func sized(_ square: some View) -> some View {
        if fillsWidth {
            square.aspectRatio(1, contentMode: .fit)
        } else {
            square.frame(width: cellSize, height: cellSize)
        }
    }
}
