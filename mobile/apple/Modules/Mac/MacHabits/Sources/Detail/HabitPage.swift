import CoreKit
import MacKit
import SwiftUI

/// One habit in full: the streak it is on, its best, how often it was done, a year of its days and how it goes on each
/// weekday. A habit that is gone from the list says so.
struct HabitPage: View {

    // MARK: - Dependencies
    private let seriesId: String
    @StateObject private var store: ScreenStore<HabitsState, HabitsAction, HabitsEffect>
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - State
    @State private var stopping: HabitRow?

    // MARK: - Init
    init(seriesId: String, models: any ScreenModelFactory) {
        self.seriesId = seriesId
        _store = StateObject(wrappedValue: ScreenStore(models.makeHabits()))
    }

    // MARK: - Body
    var body: some View {
        content
            .macPage(
                title: habit?.title,
                breadcrumb: [MacCrumb(MacDestination.habits.kindTitle, icon: nil, destination: .habits)],
                actions: { openTaskButton },
                menu: { menu }
            )
            .macSempSubject(subject)
            .macCommands(commands)
            .macNotice(store.state.failureText) { store.send(.dismissFailure) }
            .habitStop($stopping, store: store)
            .observing(store) { effect in
                switch effect {
                case .showTask(let itemId, let spaceId):
                    navigator.follow(.item(kind: .task, id: itemId, spaceId: spaceId))
                case .close: navigator.leave()
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacHabitsIdentifiers.detail)
    }
}

// MARK: - Subviews
private extension HabitPage {

    var habit: HabitRow? { store.state.habits.first { $0.id == seriesId } }

    /// Semp takes the task the habit is, which it has as long as it goes on.
    var subject: SempTarget? {
        habit.flatMap { habit in
            habit.currentItemId.map {
                SempTarget(kind: .task, title: habit.title, itemId: $0, spaceId: habit.spaceId)
            }
        }
    }

    @ViewBuilder var content: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(store.state.failure) { store.send(.retry) })
        case .content:
            if let habit {
                details(habit)
            } else {
                MacStatusView(.empty(title: Text("habits.gone", bundle: .module), symbol: "flame"))
            }
        }
    }

    func details(_ habit: HabitRow) -> some View {
        MacReadingPage(width: 900) {
            VStack(alignment: .leading, spacing: 28) {
                header(habit)
                HabitNumbers(habit: habit)
                HabitYear(habit: habit, today: store.state.today)
                HabitWeekdays(rates: habit.weekdayRates)
            }
        }
    }

    func header(_ habit: HabitRow) -> some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: habit.title)
                    .font(placement == .tab ? MacTypography.pageTitle : MacTypography.panelTitle)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 5) {
                    if habit.ended {
                        Text("habits.ended", bundle: .module)
                    } else {
                        Image(systemName: "flame.fill")
                            .foregroundStyle(habit.currentStreak > 0 ? Color.orange : Color.secondary)
                        Text(verbatim: habit.streakText)
                    }
                }
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            completion(habit)
        }
    }

    @ViewBuilder
    func completion(_ habit: HabitRow) -> some View {
        if habit.todayMark == .done {
            Label { Text("habits.completed", bundle: .module) } icon: { Image(systemName: "checkmark.circle.fill") }
                .font(MacTypography.bodyStrong)
                .foregroundStyle(.green)
                .frame(minHeight: 28)
        } else if habit.openDay != nil {
            Button { complete(habit) } label: {
                Label {
                    Text(verbatim: habit.completeText(today: store.state.today))
                } icon: {
                    Image(systemName: "checkmark")
                }
            }
            .macButton(.primary)
            .disabled(store.state.completing.contains(habit.id))
            .fixedSize()
            .accessibilityIdentifier(MacHabitsIdentifiers.complete)
        }
    }

    @ViewBuilder var openTaskButton: some View {
        if habit?.currentItemId != nil {
            Button { store.send(.openTask(seriesId: seriesId)) } label: { Image(systemName: "checkmark.circle") }
                .macHelp(Text("habits.openTask", bundle: .module))
                .accessibilityIdentifier(MacHabitsIdentifiers.openTask)
        }
    }

    @ViewBuilder var menu: some View {
        if let habit {
            if habit.currentItemId != nil {
                Button { store.send(.openTask(seriesId: seriesId)) } label: { Text("habits.openTask", bundle: .module) }
            }
            Button { store.send(.refresh) } label: { Text("habits.refresh", bundle: .module) }
            if !habit.ended {
                Divider()
                Button(role: .destructive) { stopping = habit } label: { Text("habits.stop", bundle: .module) }
                    .accessibilityIdentifier(MacHabitsIdentifiers.stop)
            }
        }
    }

    var commands: [MacCommand] {
        let refresh = HabitCommands.refresh(store)
        guard let habit, habit.openDay != nil else { return [refresh] }
        return [
            MacCommand(
                "habits.complete", title: habit.completeText(today: store.state.today), symbol: "checkmark",
                shortcut: MacShortcut(MacShortcut.return)
            ) { store.write(.complete(seriesId: seriesId)) },
            refresh
        ]
    }

    func complete(_ habit: HabitRow) {
        store.write(.complete(seriesId: habit.id))
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.habits = { ScriptedHabitsScreenModel(state: .preview) }
    return HabitPage(seriesId: "s1", models: models).frame(width: 900, height: 620)
}
