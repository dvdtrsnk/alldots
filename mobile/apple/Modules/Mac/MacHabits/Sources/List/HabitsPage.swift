import CoreKit
import MacKit
import SwiftUI

/// The habits: how today stands, then a line for each habit with a circle to complete it, its last weeks day by day
/// under one calendar, its streaks and its success rate. A line opens the page of its habit.
struct HabitsPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<HabitsState, HabitsAction, HabitsEffect>
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var cursor = MacListCursor<String>()
    @State private var width: CGFloat = 0
    @State private var stopping: HabitRow?

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeHabits()))
    }

    // MARK: - Body
    var body: some View {
        content
            .macPage(title: String(localized: "habits.title", bundle: .module))
            .macCommands([HabitCommands.refresh(store)])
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
            .accessibilityIdentifier(MacHabitsIdentifiers.page)
    }
}

// MARK: - Subviews
private extension HabitsPage {

    var state: HabitsState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content:
            if state.habits.isEmpty {
                MacStatusView(.empty(title: Text("habits.empty", bundle: .module), symbol: "flame"))
            } else {
                list(today: habits(.today), running: habits(.running), ended: habits(.ended))
            }
        }
    }

    func habits(_ section: HabitSection) -> [HabitRow] {
        state.habits.filter { $0.section == section }
    }

    func list(today: [HabitRow], running: [HabitRow], ended: [HabitRow]) -> some View {
        let ids = (today + running + ended).map(\.id)
        return ScrollViewReader { reader in
            MacReadingPage(width: 1_080) {
                VStack(alignment: .leading, spacing: 0) {
                    HabitsSummary(scheduled: today.count, done: state.doneToday)
                        .padding(.bottom, 20)
                    if width > 0 {
                        let layout = HabitGridLayout(width: width)
                        section("habits.section.today", today, layout, isFirst: true)
                        section("habits.section.running", running, layout, isFirst: today.isEmpty)
                        section("habits.section.ended", ended, layout, isFirst: today.isEmpty && running.isEmpty)
                    }
                }
                // The width there is, also while the lines are still laid out for a wider place.
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            }
            .macListKeys($cursor, ids: ids, onOpen: { open($0) }, onToggle: { $0.forEach(complete) })
            .macPageOrder(ids.map { .habit(seriesId: $0) })
            .onChange(of: cursor.current) { _, id in if let id { reader.scrollTo(id) } }
        }
    }

    /// The header of the first section carries the days and the names of the columns.
    @ViewBuilder
    func section(
        _ title: LocalizedStringKey,
        _ habits: [HabitRow],
        _ layout: HabitGridLayout,
        isFirst: Bool
    ) -> some View {
        if !habits.isEmpty {
            HabitSectionHeader(title: title, today: state.today, layout: layout, showsColumns: isFirst)
                .padding(.top, isFirst ? 0 : 22)
            ForEach(habits) { habit in
                HabitLine(
                    habit: habit,
                    today: state.today,
                    layout: layout,
                    isCompleting: state.completing.contains(habit.id),
                    isSelected: cursor.isSelected(habit.id),
                    complete: { complete(habit.id) },
                    open: {
                        cursor.select(habit.id)
                        navigator.follow(.habit(seriesId: habit.id))
                    }
                )
                .id(habit.id)
                .contextMenu { menu(habit) }
            }
        }
    }

    @ViewBuilder
    func menu(_ habit: HabitRow) -> some View {
        if habit.openDay != nil {
            Button { complete(habit.id) } label: {
                Label { Text(verbatim: habit.completeText(today: state.today)) } icon: {
                    Image(systemName: "checkmark")
                }
            }
            Divider()
        }
        Button { open(habit.id) } label: { Text("habits.open", bundle: .module) }
        Button { navigator.open(.habit(seriesId: habit.id), .backgroundTab) } label: {
            Text("habits.openInNewTab", bundle: .module)
        }
        if habit.currentItemId != nil {
            Button { store.send(.openTask(seriesId: habit.id)) } label: { Text("habits.openTask", bundle: .module) }
        }
        if !habit.ended {
            Divider()
            Button(role: .destructive) { stopping = habit } label: { Text("habits.stop", bundle: .module) }
        }
    }

    func open(_ id: String) {
        navigator.open(.habit(seriesId: id), .peek)
    }

    /// The shared model completes the open day of the habit, and nothing when there is none.
    func complete(_ id: String) {
        store.write(.complete(seriesId: id))
    }
}

// MARK: - Shared with the page of a habit
extension ScreenStore where State == HabitsState, Action == HabitsAction {

    /// Sends a change that a page closed meanwhile must not cancel.
    func write(_ action: HabitsAction) {
        send(action) { !$0.completing.isEmpty }
    }
}

// MARK: - Failure
extension HabitsState {

    /// What the bar at the bottom says after a change that was not saved.
    var failureText: String? {
        guard writeFailed else { return nil }
        return "\(String(localized: "habits.writeFailed", bundle: .module)). \(writeFailure.macMessage)"
    }
}

/// The commands both pages of the area have.
@MainActor
enum HabitCommands {

    static func refresh(_ store: ScreenStore<HabitsState, HabitsAction, HabitsEffect>) -> MacCommand {
        MacCommand(
            "habits.refresh", title: String(localized: "habits.refresh", bundle: .module), menu: .view,
            shortcut: MacShortcut("r")
        ) { store.send(.refresh) }
    }
}

// MARK: - Stop
extension View {

    /// Asks before the habit in `habit` stops being tracked.
    func habitStop(
        _ habit: Binding<HabitRow?>,
        store: ScreenStore<HabitsState, HabitsAction, HabitsEffect>
    ) -> some View {
        confirmationDialog(
            Text(verbatim: habit.wrappedValue?.title ?? ""),
            isPresented: Binding(get: { habit.wrappedValue != nil }, set: { if !$0 { habit.wrappedValue = nil } }),
            presenting: habit.wrappedValue
        ) { row in
            Button(role: .destructive) { store.write(.stopTracking(seriesId: row.id)) } label: {
                Text("habits.stop", bundle: .module)
            }
            Button(role: .cancel) {} label: { Text("habits.stop.cancel", bundle: .module) }
        } message: { _ in
            Text("habits.stop.confirm", bundle: .module)
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.habits = { ScriptedHabitsScreenModel(state: .preview) }
    return HabitsPage(models: models).frame(width: 900, height: 520)
}

// MARK: - Preview state
extension HabitsState {

    /// A habit that waits for today and one that ended.
    static let preview = HabitsState(phase: .content, today: "2026-12-22", habits: [
        HabitRow(
            id: "s1", name: "Read 20 pages", ended: false, section: .today, currentStreak: 4, bestStreak: 21,
            doneCount: 96, rate30: 0.9, rate90: 0.84, rateAll: 0.8, weekdayRates: [1, 0.9, 0.8, 0.9, 0.7, 0.5, 0.6],
            lastDoneOn: "2026-12-21", todayMark: .pending, openDay: "2026-12-22", currentItemId: "t1",
            days: [
                HabitDayRow(date: "2026-12-19", mark: .missed), HabitDayRow(date: "2026-12-20", mark: .done),
                HabitDayRow(date: "2026-12-21", mark: .done), HabitDayRow(date: "2026-12-22", mark: .pending)
            ]
        ),
        HabitRow(
            id: "s2", name: "Stretch", ended: true, section: .ended, currentStreak: 0, bestStreak: 5, doneCount: 12,
            rate30: nil, rate90: 0.4, rateAll: 0.4, weekdayRates: Array(repeating: nil, count: 7),
            lastDoneOn: "2026-10-02", todayMark: nil, openDay: nil, currentItemId: nil, days: []
        )
    ])
}
