import Foundation

public enum HabitsPhase: Equatable, Sendable {

    case loading
    case content
    case error
}

/// What a scheduled day of a habit came to; a day the schedule does not give has no mark and is not listed.
public enum HabitMark: Equatable, Sendable {

    case done
    case skipped
    case missed
    case pending
}

/// Where a list of habits puts one: `today` a running habit with a day to do today or an earlier one still open,
/// `running` any other running one.
public enum HabitSection: Equatable, Sendable {

    case today
    case running
    case ended
}

/// One scheduled day; `date` is `YYYY-MM-DD`.
public struct HabitDayRow: Equatable, Sendable, Identifiable {

    public let date: String
    public let mark: HabitMark

    public var id: String { date }

    public init(date: String, mark: HabitMark) {
        self.date = date
        self.mark = mark
    }
}

/// One habit. A rate is a share from 0 to 1, `nil` before any day is judged; `weekdayRates` has seven entries, Monday
/// first. `openDay` is the day completing would complete, `nil` when nothing is open or the habit ended; `days` are the
/// scheduled days of the loaded year, oldest first.
public struct HabitRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String?
    public let ended: Bool
    public let section: HabitSection
    public let currentStreak: Int
    public let bestStreak: Int
    public let doneCount: Int
    public let rate30: Double?
    public let rate90: Double?
    public let rateAll: Double?
    public let weekdayRates: [Double?]
    public let lastDoneOn: String?
    public let todayMark: HabitMark?
    public let openDay: String?
    public let currentItemId: String?
    public let days: [HabitDayRow]
    /// The shared space the habit's series lives in; `nil` for the person's own tenant.
    public let spaceId: String?

    public init(
        id: String,
        name: String?,
        ended: Bool,
        section: HabitSection,
        currentStreak: Int,
        bestStreak: Int,
        doneCount: Int,
        rate30: Double?,
        rate90: Double?,
        rateAll: Double?,
        weekdayRates: [Double?],
        lastDoneOn: String?,
        todayMark: HabitMark?,
        openDay: String?,
        currentItemId: String?,
        days: [HabitDayRow],
        spaceId: String? = nil
    ) {
        self.id = id
        self.name = name
        self.ended = ended
        self.section = section
        self.currentStreak = currentStreak
        self.bestStreak = bestStreak
        self.doneCount = doneCount
        self.rate30 = rate30
        self.rate90 = rate90
        self.rateAll = rateAll
        self.weekdayRates = weekdayRates
        self.lastDoneOn = lastDoneOn
        self.todayMark = todayMark
        self.openDay = openDay
        self.currentItemId = currentItemId
        self.days = days
        self.spaceId = spaceId
    }
}

public struct HabitsState: Equatable, Sendable {

    public var phase: HabitsPhase
    public var failure: FailureKind?
    public var refreshing: Bool
    public var today: String
    public var habits: [HabitRow]
    /// How many habits of the section `today` are done today.
    public var doneToday: Int
    /// The series whose completion or end is being saved.
    public var completing: Set<String>
    /// The last change was not saved; `writeFailure` is why, `nil` when unknown.
    public var writeFailed: Bool
    public var writeFailure: FailureKind?

    public init(
        phase: HabitsPhase = .loading,
        failure: FailureKind? = nil,
        refreshing: Bool = false,
        today: String = "",
        habits: [HabitRow] = [],
        doneToday: Int = 0,
        completing: Set<String> = [],
        writeFailed: Bool = false,
        writeFailure: FailureKind? = nil
    ) {
        self.phase = phase
        self.failure = failure
        self.refreshing = refreshing
        self.today = today
        self.habits = habits
        self.doneToday = doneToday
        self.completing = completing
        self.writeFailed = writeFailed
        self.writeFailure = writeFailure
    }
}

public enum HabitsAction: Equatable, Sendable {

    case retry
    case refresh
    case complete(seriesId: String)
    case stopTracking(seriesId: String)
    case openTask(seriesId: String)
    case dismissFailure
}

public enum HabitsEffect: Equatable, Sendable {

    /// The task `itemId`, the open occurrence of a habit.
    case showTask(itemId: String, spaceId: String? = nil)

    /// The Habits app module was switched off: the screen ends.
    case close
}

public typealias HabitsScreenModel = ScreenModel<HabitsState, HabitsAction, HabitsEffect>

/// Habits screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedHabitsScreenModel = ScriptedScreenModel<HabitsState, HabitsAction, HabitsEffect>
