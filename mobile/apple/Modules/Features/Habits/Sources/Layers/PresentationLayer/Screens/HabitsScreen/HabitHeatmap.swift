import CoreKit
import SwiftUI

/// The scheduled days of a habit as columns of weeks, Monday at the top, like a contribution graph. A day the schedule
/// does not give is a faint empty square, so a weekends-only habit shows two rows of marks and no gaps to blame. It is
/// one element for VoiceOver, with `summary` as its label, because a hundred squares are no list to read.
struct HabitHeatmap: View {

    // MARK: - Dependencies
    let columns: [[HabitCalendar.Cell]]
    let cellSize: CGFloat
    let summary: String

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
            shape.fill(Color.clear).frame(width: cellSize, height: cellSize)
        } else if let mark = cell.mark {
            shape.fill(mark.fill)
                .overlay { if let outline = mark.outline { shape.strokeBorder(outline, lineWidth: 1.5) } }
                .frame(width: cellSize, height: cellSize)
        } else {
            shape.fill(Color.secondary.opacity(0.1)).frame(width: cellSize, height: cellSize)
        }
    }
}
