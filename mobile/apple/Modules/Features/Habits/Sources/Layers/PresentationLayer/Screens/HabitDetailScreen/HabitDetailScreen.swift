import CoreKit
import DesignSystem
import SwiftUI

/// One habit in full: the streak it is on, its best, how often it was done, a year of its days and how it goes on each
/// weekday. It reads the habit from the list's view model, so completing today updates it in place, and it closes once
/// the habit is gone from the list.
struct HabitDetailScreen: View {

    // MARK: - Constants
    private static let weeks = 53

    // MARK: - Dependencies
    @ObservedObject var viewModel: HabitsViewModel
    let seriesId: String

    // MARK: - State
    @State private var confirmsStop = false
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Group {
                if let habit = viewModel.habit(seriesId) {
                    details(of: habit)
                } else {
                    StatusView(.empty(message: Text("habits.gone", bundle: .module), systemImage: "flame"))
                }
            }
            .background(Theme.Colors.groupedBackground)
            .navigationTitle(viewModel.habit(seriesId)?.name ?? String(localized: "habits.untitled", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                PlainToolbarItem(placement: .confirmationAction) {
                    Button { dismiss() } label: { Text("habits.done", bundle: .module) }
                        .accessibilityIdentifier(HabitsIdentifiers.done)
                }
            }
        }
        .sheet(item: openedTask) { viewModel.taskDetails($0.id) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(HabitsIdentifiers.detailScreen)
    }
}

// MARK: - Subviews
private extension HabitDetailScreen {

    /// The task shown over this sheet, which the Open task button asks for.
    var openedTask: Binding<SelectedHabit?> {
        Binding(
            get: { viewModel.openedTask.map(SelectedHabit.init) },
            set: { viewModel.openedTask = $0?.id }
        )
    }

    func details(of habit: HabitRow) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
                streaks(habit)
                rates(habit)
                history(habit)
                weekdays(habit)
                actions(habit)
            }
            .padding(Theme.Spacing.medium)
        }
    }

    func streaks(_ habit: HabitRow) -> some View {
        HStack(spacing: Theme.Spacing.medium) {
            tile(
                value: "\(habit.currentStreak)",
                title: "habits.streak.current",
                symbol: "flame.fill",
                tint: habit.currentStreak > 0 ? .orange : .secondary
            )
            tile(value: "\(habit.bestStreak)", title: "habits.streak.best", symbol: "trophy.fill", tint: .yellow)
            tile(value: "\(habit.doneCount)", title: "habits.done.count", symbol: "checkmark.circle.fill", tint: .green)
        }
    }

    func rates(_ habit: HabitRow) -> some View {
        card {
            Text("habits.rate", bundle: .module).font(.headline)
            HStack {
                rate("habits.rate.30", habit.rate30)
                rate("habits.rate.90", habit.rate90)
                rate("habits.rate.all", habit.rateAll)
            }
        }
    }

    func history(_ habit: HabitRow) -> some View {
        card {
            Text("habits.history", bundle: .module).font(.headline)
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    HabitHeatmap(
                        columns: HabitCalendar.columns(
                            today: viewModel.state.today,
                            weeks: Self.weeks,
                            marks: HabitCalendar.marks(of: habit.days)
                        ),
                        cellSize: 14,
                        summary: yearSummary(habit)
                    )
                    .id("end")
                    .accessibilityIdentifier(HabitsIdentifiers.heatmapPrefix + habit.id)
                }
                .onAppear { proxy.scrollTo("end", anchor: .trailing) }
            }
            legend
        }
    }

    var legend: some View {
        HStack(spacing: Theme.Spacing.medium) {
            ForEach([HabitMark.done, .skipped, .missed, .pending], id: \.self) { mark in
                HStack(spacing: 4) {
                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                        .fill(mark.fill)
                        .overlay {
                            if let outline = mark.outline {
                                RoundedRectangle(cornerRadius: 3, style: .continuous)
                                    .strokeBorder(outline, lineWidth: 1.5)
                            }
                        }
                        .frame(width: 12, height: 12)
                    Text(mark.localizedName, bundle: .module).font(.caption)
                }
            }
        }
        .foregroundStyle(Theme.Colors.secondaryText)
        .accessibilityHidden(true)
    }

    func weekdays(_ habit: HabitRow) -> some View {
        card {
            Text("habits.weekdays", bundle: .module).font(.headline)
            HStack(alignment: .bottom, spacing: Theme.Spacing.small) {
                ForEach(Array(habit.weekdayRates.enumerated()), id: \.offset) { index, share in
                    VStack(spacing: 4) {
                        ZStack(alignment: .bottom) {
                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                .fill(Color.secondary.opacity(0.12))
                                .frame(height: 64)
                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                .fill(Color.green)
                                .frame(height: 64 * CGFloat(share ?? 0))
                        }
                        Text(Self.weekdayLetter(index)).font(.caption2).foregroundStyle(Theme.Colors.secondaryText)
                    }
                    .frame(maxWidth: .infinity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text("\(Self.weekdayName(index)) \(HabitFormatting.percent(share))"))
                }
            }
        }
    }

    @ViewBuilder
    func actions(_ habit: HabitRow) -> some View {
        VStack(spacing: Theme.Spacing.small) {
            if habit.ended {
                Text("habits.ended", bundle: .module).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            }
            if habit.currentItemId != nil {
                Button { viewModel.send(.openTask(seriesId: habit.id)) } label: {
                    Label { Text("habits.openTask", bundle: .module) } icon: { Image(systemName: "checkmark.circle") }
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier(HabitsIdentifiers.openTask)
            }
            if !habit.ended {
                Button(role: .destructive) { confirmsStop = true } label: {
                    Text("habits.stop", bundle: .module).frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier(HabitsIdentifiers.stop)
                .confirmationDialog(
                    Text("habits.stop.confirm", bundle: .module),
                    isPresented: $confirmsStop,
                    titleVisibility: .visible
                ) {
                    Button(role: .destructive) {
                        viewModel.send(.stopTracking(seriesId: habit.id))
                    } label: { Text("habits.stop", bundle: .module) }
                }
            }
        }
    }

    func tile(value: String, title: LocalizedStringKey, symbol: String, tint: Color) -> some View {
        VStack(spacing: 4) {
            Image(systemName: symbol).foregroundStyle(tint)
            Text(value).font(.title2.weight(.semibold))
            Text(title, bundle: .module).font(.caption).foregroundStyle(Theme.Colors.secondaryText)
        }
        .frame(maxWidth: .infinity)
        .padding(Theme.Spacing.medium)
        .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    func rate(_ title: LocalizedStringKey, _ share: Double?) -> some View {
        VStack(spacing: 2) {
            Text(HabitFormatting.percent(share)).font(.title3.weight(.semibold))
            Text(title, bundle: .module).font(.caption).foregroundStyle(Theme.Colors.secondaryText)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) { content() }
            .padding(Theme.Spacing.medium)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    func yearSummary(_ habit: HabitRow) -> String {
        let done = HabitCalendar.count(.done, in: habit.days, today: viewModel.state.today, weeks: Self.weeks)
        let missed = HabitCalendar.count(.missed, in: habit.days, today: viewModel.state.today, weeks: Self.weeks)
        return String(
            format: String(localized: "habits.heatmap.summary", bundle: .module),
            locale: .current,
            Self.weeks,
            done,
            missed
        )
    }

    /// The short weekday names of the current locale, Monday first.
    static func weekdayLetter(_ index: Int) -> String {
        let symbols = Calendar.current.veryShortStandaloneWeekdaySymbols
        return symbols[(index + 1) % 7]
    }

    static func weekdayName(_ index: Int) -> String {
        let symbols = Calendar.current.standaloneWeekdaySymbols
        return symbols[(index + 1) % 7]
    }
}

// MARK: - Preview
#Preview {
    HabitDetailScreen(
        viewModel: HabitsViewModel(
            model: ScriptedHabitsScreenModel(state: HabitsPreview.state),
            router: PreviewHabitsRouter()
        ),
        seriesId: HabitsPreview.stretch.id
    )
}
