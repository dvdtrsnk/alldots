import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Two weeks of nights as bars from bedtime down to waking up, the week before today's and today's own. A click opens
/// the night, where it can be changed. The nights are the calendar's, which resolves the plans and the changes.
struct SleepNights: View {

    // MARK: - Constants
    private static let dayCount = 14
    private static let height: CGFloat = 190
    private static let hours: CGFloat = 40

    // MARK: - Dependencies
    @StateObject private var calendar: ScreenStore<CalendarState, CalendarAction, CalendarEffect>
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    /// The first evening that shows, a Monday.
    @State private var first: String

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        let today = SleepFormat.day(Date())
        _first = State(initialValue: Self.first(for: today))
        _calendar = StateObject(wrappedValue: ScreenStore(models.makeCalendar(initialDay: today)))
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            VStack(alignment: .leading, spacing: 10) {
                chart
                legend
            }
            .padding(14)
            .macCard()
        }
        .observing(calendar)
    }

    /// Whether `days` are empty because they could not be read: the calendar then keeps the days it read before.
    static func lacksNights(_ days: [String], in state: CalendarState) -> Bool {
        let nights = SleepNightBar.nights(of: state.days)
        return state.problem && !days.contains { nights[$0] != nil }
    }
}

// MARK: - Subviews
private extension SleepNights {

    var days: [String] { (0..<Self.dayCount).compactMap { SleepFormat.night(first, movedBy: $0) } }

    var header: some View {
        HStack(spacing: 2) {
            SleepHeader("sleep.nights.title")
            Text(verbatim: SleepFormat.span(from: days.first, to: days.last))
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .padding(.leading, 6)
            Spacer()
            Button { move(by: -7) } label: { Image(systemName: "chevron.left") }
                .macButton(.icon)
                .macHelp(Text("sleep.nights.previous", bundle: .module))
                .accessibilityIdentifier(MacSleepIdentifiers.nightsPrevious)
            Button { show(Self.first(for: calendar.state.today)) } label: {
                Text("sleep.nights.thisWeek", bundle: .module)
            }
            .macButton(.quiet)
            .accessibilityIdentifier(MacSleepIdentifiers.nightsToday)
            Button { move(by: 7) } label: { Image(systemName: "chevron.right") }
                .macButton(.icon)
                .macHelp(Text("sleep.nights.next", bundle: .module))
                .accessibilityIdentifier(MacSleepIdentifiers.nightsNext)
        }
    }

    @ViewBuilder var chart: some View {
        switch calendar.state.phase {
        case .loading: MacStatusView(.loading).frame(height: Self.height + 34)
        case .failure(let failure): failed(failure)
        case .content where Self.lacksNights(days, in: calendar.state): failed(calendar.state.problemFailure)
        case .content:
            let nights = SleepNightBar.nights(of: calendar.state.days)
            let shown = days.compactMap { nights[$0] }
            let range = SleepChartRange(shown)
            ZStack(alignment: .topLeading) {
                lines(range)
                HStack(spacing: 0) {
                    ForEach(days, id: \.self) { day in
                        SleepNightColumn(
                            day: day, night: nights[day], range: range, height: Self.height,
                            isToday: day == calendar.state.today
                        ) {
                            navigator.follow(.sleep(night: day), plain: .peek)
                        }
                    }
                }
                .padding(.leading, Self.hours)
            }
            .overlay {
                // The nights are the calendar's, which has none while the plan is off or sleep is hidden in it.
                if shown.isEmpty {
                    Text("sleep.nights.hidden", bundle: .module)
                        .font(MacTypography.body)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.leading, Self.hours)
                        .allowsHitTesting(false)
                }
            }
        }
    }

    func failed(_ failure: FailureKind?) -> some View {
        MacStatusView(.failure(failure) { calendar.send(.navigation(.retry)) }).frame(height: Self.height + 34)
    }

    func lines(_ range: SleepChartRange) -> some View {
        ForEach(range.hours, id: \.self) { minutes in
            HStack(spacing: 8) {
                Text(verbatim: SleepFormat.time(minutes + 720))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.tertiary)
                    .frame(width: Self.hours - 8, alignment: .trailing)
                Rectangle().fill(MacColors.separator).frame(height: 1)
            }
            .frame(height: 12)
            .offset(y: CGFloat(range.place(minutes)) * Self.height - 6)
        }
        .accessibilityHidden(true)
    }

    var legend: some View {
        HStack(spacing: 14) {
            key("sleep.nights.goal") { Capsule().fill(Theme.Colors.sleep).frame(width: 14, height: 8) }
            key("sleep.nights.belowGoal") { Capsule().fill(.orange).frame(width: 14, height: 8) }
            key("sleep.nights.changed") { SleepChangedMark().frame(width: 7, height: 7) }
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .padding(.leading, Self.hours)
        .accessibilityHidden(true)
    }

    func key(_ title: LocalizedStringKey, @ViewBuilder mark: () -> some View) -> some View {
        HStack(spacing: 5) {
            mark()
            Text(title, bundle: .module)
        }
    }

    func move(by days: Int) {
        if let moved = SleepFormat.night(first, movedBy: days) { show(moved) }
    }

    /// Shows the two weeks from `day`; the calendar reads the month around them when it does not hold them.
    func show(_ day: String) {
        first = day
        if let middle = SleepFormat.night(day, movedBy: Self.dayCount / 2) {
            calendar.send(.navigation(.show(zoom: .day, day: middle)))
        }
    }

    /// The Monday of the week before the one of `today`.
    static func first(for today: String) -> String {
        SleepFormat.monday(of: today).flatMap { SleepFormat.night($0, movedBy: -7) } ?? today
    }
}

/// The dot that marks a night changed from its plan.
private struct SleepChangedMark: View {

    var body: some View {
        Circle().fill(.white).overlay { Circle().strokeBorder(Theme.Colors.sleep, lineWidth: 1.5) }
    }
}

/// One night of the chart: its bar, and its evening under it.
private struct SleepNightColumn: View {

    // MARK: - Dependencies
    let day: String
    let night: SleepNightBar?
    let range: SleepChartRange
    let height: CGFloat
    let isToday: Bool
    let open: () -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            VStack(spacing: 6) {
                ZStack(alignment: .top) {
                    Color.clear
                    if let night { bar(night) }
                }
                .frame(height: height)
                VStack(spacing: 0) {
                    Text(verbatim: SleepFormat.weekday(of: day)).foregroundStyle(isToday ? color : Color.secondary)
                    Text(verbatim: SleepFormat.dayOfMonth(day))
                        .fontWeight(isToday ? .bold : .regular)
                        .foregroundStyle(isToday ? color : Color.primary)
                }
                .font(MacTypography.caption.monospacedDigit())
                .frame(height: 28)
            }
            .frame(maxWidth: .infinity)
            .background(
                Color.primary.opacity(isHovering ? MacMetrics.Fill.hover : 0),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .macHover($isHovering)
        .help(summary)
        .accessibilityLabel(Text(verbatim: "\(SleepFormat.range(of: day) ?? day), \(summary)"))
        .accessibilityIdentifier(MacSleepIdentifiers.nightPrefix + day)
    }

    private var color: Color { Theme.Colors.today }

    private func bar(_ night: SleepNightBar) -> some View {
        let top = CGFloat(range.place(night.start)) * height
        return RoundedRectangle(cornerRadius: MacMetrics.Radius.small, style: .continuous)
            .fill((night.meetsGoal == false ? Color.orange : Theme.Colors.sleep).opacity(isHovering ? 1 : 0.85))
            .overlay(alignment: .top) {
                if night.isChanged { SleepChangedMark().frame(width: 7, height: 7).padding(.top, 5) }
            }
            .frame(maxWidth: 20)
            .padding(.horizontal, 4)
            .frame(height: max(CGFloat(range.place(night.end)) * height - top, 6))
            .offset(y: top)
    }

    private var summary: String {
        guard let night else { return SleepFormat.range(of: day) ?? day }
        let times = "\(SleepFormat.time(night.bedMinutes))\u{2013}\(SleepFormat.time(night.wakeMinutes))"
        let parts = [times, SleepFormat.duration(night.durationMinutes)]
            + (night.meetsGoal == false ? [String(localized: "sleep.nights.belowGoal", bundle: .module)] : [])
            + (night.isChanged ? [String(localized: "sleep.nights.changed", bundle: .module)] : [])
        return parts.joined(separator: " \u{00B7} ")
    }
}
