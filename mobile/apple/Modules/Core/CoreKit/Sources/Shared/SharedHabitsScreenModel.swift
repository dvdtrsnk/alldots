@preconcurrency internal import SharedSDK

/// The Kotlin `HabitsViewModel` as a `HabitsScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedHabitsScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.HabitsViewModel
    private let effectQueue: EffectQueue<HabitsEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.HabitsViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedHabitsScreenModel: ScreenModel {

    var state: HabitsState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<HabitsState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<HabitsEffect> {
        effectQueue.stream()
    }

    func send(_ action: HabitsAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedHabitsScreenModel {

    static func state(_ state: SharedSDK.HabitsState) -> HabitsState {
        HabitsState(
            phase: phase(state.phase),
            failure: state.failure.map(FailureKind.init),
            refreshing: state.refreshing,
            today: state.today,
            habits: state.habits.map(HabitRow.init),
            doneToday: Int(state.doneToday),
            completing: Set(state.completing),
            writeFailed: state.writeFailed,
            writeFailure: state.writeFailure.map(FailureKind.init)
        )
    }

    private static func phase(_ phase: SharedSDK.HabitsPhase) -> HabitsPhase {
        switch phase {
        case .loading: .loading
        case .content: .content
        case .error: .error
        }
    }

    static func action(_ action: HabitsAction) -> any SharedSDK.HabitsAction {
        switch action {
        case .retry: SharedSDK.HabitsActionRetry.shared
        case .refresh: SharedSDK.HabitsActionRefresh.shared
        case .complete(let seriesId): SharedSDK.HabitsActionComplete(seriesId: seriesId)
        case .stopTracking(let seriesId): SharedSDK.HabitsActionStopTracking(seriesId: seriesId)
        case .openTask(let seriesId): SharedSDK.HabitsActionOpenTask(seriesId: seriesId)
        case .dismissFailure: SharedSDK.HabitsActionDismissFailure.shared
        }
    }

    static func effect(_ effect: any SharedSDK.HabitsEffect) -> HabitsEffect {
        switch onEnum(of: effect) {
        case .showTask(let show): .showTask(itemId: show.itemId, spaceId: show.spaceId)
        case .close: .close
        }
    }
}

// MARK: - Shared habit values
extension HabitRow {

    init(_ item: SharedSDK.HabitItem) {
        self.init(
            id: item.seriesId,
            name: item.name,
            ended: item.ended,
            section: HabitSection(item.section),
            currentStreak: Int(item.currentStreak),
            bestStreak: Int(item.bestStreak),
            doneCount: Int(item.doneCount),
            rate30: item.rate30?.doubleValue,
            rate90: item.rate90?.doubleValue,
            rateAll: item.rateAll?.doubleValue,
            // A Kotlin list of nullable numbers arrives as `Any` elements: a `KotlinDouble`, or `NSNull` for a null.
            weekdayRates: item.weekdayRates.map { ($0 as? KotlinDouble)?.doubleValue },
            lastDoneOn: item.lastDoneOn,
            todayMark: item.todayMark.map(HabitMark.init),
            openDay: item.openDay,
            currentItemId: item.currentItemId,
            days: item.days.map { HabitDayRow(date: $0.date, mark: HabitMark($0.mark)) },
            spaceId: item.spaceId
        )
    }
}

// MARK: - Sections
extension HabitSection {

    init(_ section: SharedSDK.HabitSection) {
        switch section {
        case .today: self = .today
        case .running: self = .running
        case .ended: self = .ended
        }
    }
}

// MARK: - Marks
extension HabitMark {

    init(_ mark: SharedSDK.HabitMark) {
        switch mark {
        case .done: self = .done
        case .skipped: self = .skipped
        case .missed: self = .missed
        case .pending: self = .pending
        }
    }
}
