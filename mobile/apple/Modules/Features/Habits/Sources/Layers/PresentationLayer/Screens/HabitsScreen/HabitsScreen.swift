import CoreKit
import DesignSystem
import SwiftUI

/// The habits of the person: how today stands, the habits scheduled for today with a button to complete them, the other
/// running habits and the ended ones. A card opens the detail of its habit.
struct HabitsScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: HabitsViewModel

    // MARK: - State
    @State private var selected: String?
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Init
    /// The view model runs once per screen, when SwiftUI creates the state object.
    init(viewModel: @autoclosure @escaping () -> HabitsViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .background(Theme.Colors.groupedBackground)
            .navigationTitle(Text("habits.title", bundle: .module))
            .sheet(item: $selected.asIdentified) { identified in
                HabitDetailScreen(viewModel: viewModel, seriesId: identified.id)
            }
            .alert(
                Text("habits.writeFailed", bundle: .module),
                isPresented: Binding(
                    get: { viewModel.state.writeFailed },
                    set: { if !$0 { viewModel.send(.dismissFailure) } }
                ),
                actions: { Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) } },
                message: { Text(FailureKind.message(for: viewModel.state.writeFailure)) }
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(HabitsIdentifiers.screen)
            .task { await viewModel.observe() }
            .onChange(of: viewModel.isFinished) { _, finished in if finished { dismiss() } }
    }
}

// MARK: - Subviews
private extension HabitsScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(
                .failure(
                    message: Text(FailureKind.message(for: viewModel.state.failure)),
                    retry: { viewModel.send(.retry) }
                )
            )
        case .content:
            if viewModel.state.habits.isEmpty {
                StatusView(.empty(message: Text("habits.empty", bundle: .module), systemImage: "flame"))
            } else {
                list
            }
        }
    }

    var list: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Theme.Spacing.medium) {
                HabitsSummaryCard(scheduled: scheduledToday.count, done: scheduledToday.filter(isDoneToday).count)
                section("habits.section.today", habits: scheduledToday)
                section("habits.section.running", habits: runningOthers)
                section("habits.section.ended", habits: ended)
            }
            .padding(Theme.Spacing.medium)
        }
        .refreshable { await viewModel.refresh() }
    }

    @ViewBuilder
    func section(_ title: LocalizedStringKey, habits: [HabitRow]) -> some View {
        if !habits.isEmpty {
            Text(title, bundle: .module)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Colors.secondaryText)
                .textCase(.uppercase)
            ForEach(habits) { habit in
                Button { selected = habit.id } label: {
                    HabitCard(
                        habit: habit,
                        today: viewModel.state.today,
                        isCompleting: viewModel.state.completing.contains(habit.id),
                        onComplete: { viewModel.send(.complete(seriesId: habit.id)) }
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }

    /// Running habits that have a day to do today or an occurrence still open.
    var scheduledToday: [HabitRow] {
        viewModel.state.habits.filter { !$0.ended && ($0.todayMark != nil || $0.openDay != nil) }
    }

    var runningOthers: [HabitRow] {
        viewModel.state.habits.filter { !$0.ended && $0.todayMark == nil && $0.openDay == nil }
    }

    var ended: [HabitRow] {
        viewModel.state.habits.filter(\.ended)
    }

    func isDoneToday(_ habit: HabitRow) -> Bool {
        habit.todayMark == .done
    }
}

// MARK: - Selection
/// A selected series id the sheet can identify itself by.
struct SelectedHabit: Identifiable, Equatable {

    let id: String
}

private extension Binding where Value == String? {

    var asIdentified: Binding<SelectedHabit?> {
        Binding<SelectedHabit?>(
            get: { wrappedValue.map(SelectedHabit.init) },
            set: { wrappedValue = $0?.id }
        )
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        HabitsScreen(
            viewModel: HabitsViewModel(
                model: ScriptedHabitsScreenModel(state: HabitsPreview.state),
                router: PreviewHabitsRouter()
            )
        )
    }
}
