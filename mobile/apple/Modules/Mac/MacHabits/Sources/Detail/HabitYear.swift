import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A year of a habit, each week a column from Monday down to Sunday, like a contribution graph. The squares grow with
/// the page; a place too narrow for the whole year scrolls and starts at today. The day under the pointer is told
/// under the graph.
struct HabitYear: View {

    // MARK: - Constants
    private static let weeks = 53
    private static let labels: CGFloat = 26
    private static let steps: ClosedRange<CGFloat> = 13...17

    // MARK: - Dependencies
    let habit: HabitRow
    let today: String

    // MARK: - State
    @State private var width: CGFloat = 0
    @State private var hovered: HabitCalendar.Cell?

    // MARK: - Body
    var body: some View {
        let columns = HabitCalendar.columns(
            today: today, weeks: Self.weeks, marks: HabitCalendar.marks(of: habit.days)
        )
        VStack(alignment: .leading, spacing: 10) {
            Text("habits.history", bundle: .module).font(MacTypography.bodyStrong)
            HStack(alignment: .bottom, spacing: 0) {
                weekdays
                ScrollView(.horizontal, showsIndicators: false) { graph(columns) }
                    .defaultScrollAnchor(.trailing)
                    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            }
            footer
        }
        .padding(14)
        .habitCard()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("habits.history", bundle: .module))
        .accessibilityValue(Text(verbatim: summary(columns)))
        .accessibilityIdentifier(MacHabitsIdentifiers.heatmap)
    }
}

// MARK: - Subviews
private extension HabitYear {

    /// The distance from one square to the next.
    var step: CGFloat { min(max((width / CGFloat(Self.weeks)), Self.steps.lowerBound), Self.steps.upperBound) }
    var square: CGFloat { (step * 0.8).rounded() }

    func graph(_ columns: [[HabitCalendar.Cell]]) -> some View {
        let months = HabitCalendar.monthStarts(columns)
        return VStack(alignment: .leading, spacing: 4) {
            ZStack(alignment: .topLeading) {
                Color.clear.frame(height: 13)
                ForEach(months.sorted { $0.key < $1.key }, id: \.key) { index, day in
                    Text(verbatim: HabitFormatting.month(day)).fixedSize().offset(x: CGFloat(index) * step)
                }
            }
            .font(.system(size: 10))
            .foregroundStyle(.secondary)
            squares(columns)
        }
    }

    func squares(_ columns: [[HabitCalendar.Cell]]) -> some View {
        Canvas { context, _ in
            for (column, week) in columns.enumerated() {
                for (row, cell) in week.enumerated() where !cell.isFuture {
                    let rect = CGRect(
                        x: CGFloat(column) * step, y: CGFloat(row) * step, width: square, height: square
                    )
                    let shape = Path(roundedRect: rect, cornerRadius: square / 4, style: .continuous)
                    context.fill(shape, with: .color(cell.mark?.fill ?? Color.primary.opacity(0.06)))
                    if let outline = cell.mark?.outline {
                        let inner = Path(
                            roundedRect: rect.insetBy(dx: 0.75, dy: 0.75), cornerRadius: square / 4, style: .continuous
                        )
                        context.stroke(inner, with: .color(outline), lineWidth: 1.5)
                    }
                    if cell == hovered {
                        context.stroke(shape, with: .color(.primary.opacity(0.7)), lineWidth: 1)
                    }
                }
            }
        }
        .frame(width: CGFloat(columns.count) * step, height: 7 * step)
        .onContinuousHover { phase in
            switch phase {
            case .active(let point): hover(Self.cell(at: point, step: step, in: columns))
            case .ended: hover(nil)
            }
        }
    }

    func hover(_ cell: HabitCalendar.Cell?) {
        if hovered != cell { hovered = cell }
    }

    /// Monday, Wednesday, Friday and Sunday beside their rows.
    var weekdays: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(0..<7, id: \.self) { index in
                Text(verbatim: index.isMultiple(of: 2) ? HabitFormatting.weekdayShort(index) : "")
                    .frame(width: Self.labels, height: step, alignment: .leading)
            }
        }
        .font(.system(size: 10))
        .foregroundStyle(.secondary)
        .offset(y: -(step - square) / 2)
    }

    @ViewBuilder var footer: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) {
                legend
                Spacer(minLength: 12)
                day
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 14) { legend }
                day
            }
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
    }

    var legend: some View {
        ForEach([HabitMark.done, .skipped, .missed, .pending], id: \.self) { mark in
            HStack(spacing: 5) {
                HabitSquare(mark: mark, size: 10)
                Text(verbatim: mark.name).fixedSize()
            }
        }
    }

    /// Keeps its height, so that the page does not move under the pointer.
    var day: some View {
        Text(verbatim: hovered?.summary ?? " ").fixedSize()
    }

    func summary(_ columns: [[HabitCalendar.Cell]]) -> String {
        String(
            format: String(localized: "habits.heatmap.summary", bundle: .module),
            locale: .current,
            Self.weeks,
            HabitCalendar.count(.done, in: columns),
            HabitCalendar.count(.missed, in: columns)
        )
    }
}

// MARK: - Hit testing
extension HabitYear {

    /// The day at `point` of the graph, whose squares are `step` apart; nil beside them and for a day to come.
    static func cell(at point: CGPoint, step: CGFloat, in columns: [[HabitCalendar.Cell]]) -> HabitCalendar.Cell? {
        guard point.x >= 0, point.y >= 0, step > 0 else { return nil }
        let (column, row) = (Int(point.x / step), Int(point.y / step))
        guard columns.indices.contains(column), columns[column].indices.contains(row) else { return nil }
        let cell = columns[column][row]
        return cell.isFuture ? nil : cell
    }
}
