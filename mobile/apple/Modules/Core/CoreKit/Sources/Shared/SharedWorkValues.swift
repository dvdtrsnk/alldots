@preconcurrency internal import SharedSDK

// MARK: - Kinds and states
extension ItemKind {

    init(_ kind: SharedSDK.ItemKind) {
        switch kind {
        case .task: self = .task
        case .event: self = .event
        }
    }

    var shared: SharedSDK.ItemKind {
        switch self {
        case .task: .task
        case .event: .event
        }
    }
}

// MARK: - Reminder
extension TaskReminder {

    init(_ reminder: SharedSDK.TaskReminder) {
        switch reminder {
        case .off: self = .off
        case .notification: self = .notification
        case .alarm: self = .alarm
        }
    }

    var shared: SharedSDK.TaskReminder {
        switch self {
        case .off: .off
        case .notification: .notification
        case .alarm: .alarm
        }
    }
}

// MARK: - Response
extension EventResponse {

    init(_ response: SharedSDK.EventResponse) {
        switch response {
        case .accepted: self = .accepted
        case .tentative: self = .tentative
        case .declined: self = .declined
        }
    }

    var shared: SharedSDK.EventResponse {
        switch self {
        case .accepted: .accepted
        case .tentative: .tentative
        case .declined: .declined
        }
    }
}

// MARK: - Repeat
extension TaskRepeat {

    init(_ repeats: SharedSDK.TaskRepeat) {
        switch repeats {
        case .none: self = .never
        case .daily: self = .daily
        case .weekdays: self = .weekdays
        case .weekly: self = .weekly
        case .monthly: self = .monthly
        case .yearly: self = .yearly
        case .custom: self = .custom
        }
    }

    var shared: SharedSDK.TaskRepeat {
        switch self {
        case .never: .none
        case .daily: .daily
        case .weekdays: .weekdays
        case .weekly: .weekly
        case .monthly: .monthly
        case .yearly: .yearly
        case .custom: .custom
        }
    }
}

// MARK: - Repeat rule
extension RepeatRule {

    init(_ rule: SharedSDK.RepeatRule) {
        self.init(
            frequency: Frequency(rule.frequency),
            interval: Int(rule.interval),
            afterCompletion: rule.afterCompletion,
            weekdays: rule.weekdays.map { Int(truncating: $0) },
            monthPattern: MonthPattern(rule.monthPattern),
            monthDays: rule.monthDays.map { Int(truncating: $0) },
            ordinal: rule.ordinal.map { Int(truncating: $0) },
            weekday: rule.weekday.map { Int(truncating: $0) },
            month: rule.month.map { Int(truncating: $0) },
            day: rule.day.map { Int(truncating: $0) },
            dates: rule.dates,
            skipWeekends: rule.skipWeekends,
            until: rule.until,
            count: rule.count.map { Int(truncating: $0) }
        )
    }

    var shared: SharedSDK.RepeatRule {
        SharedSDK.RepeatRule(
            frequency: frequency.shared,
            interval: Int32(interval),
            afterCompletion: afterCompletion,
            weekdays: weekdays.map { KotlinInt(int: Int32($0)) },
            monthPattern: monthPattern.shared,
            monthDays: monthDays.map { KotlinInt(int: Int32($0)) },
            ordinal: ordinal.map { KotlinInt(int: Int32($0)) },
            weekday: weekday.map { KotlinInt(int: Int32($0)) },
            month: month.map { KotlinInt(int: Int32($0)) },
            day: day.map { KotlinInt(int: Int32($0)) },
            dates: dates,
            skipWeekends: skipWeekends,
            until: until,
            count: count.map { KotlinInt(int: Int32($0)) }
        )
    }
}

// MARK: - Repeat frequency
extension RepeatRule.Frequency {

    init(_ frequency: SharedSDK.RepeatFrequency) {
        switch frequency {
        case .daily: self = .daily
        case .weekly: self = .weekly
        case .monthly: self = .monthly
        case .yearly: self = .yearly
        case .dates: self = .dates
        }
    }

    var shared: SharedSDK.RepeatFrequency {
        switch self {
        case .daily: .daily
        case .weekly: .weekly
        case .monthly: .monthly
        case .yearly: .yearly
        case .dates: .dates
        }
    }
}

// MARK: - Month pattern
extension RepeatRule.MonthPattern {

    init(_ pattern: SharedSDK.MonthPattern) {
        switch pattern {
        case .days: self = .days
        case .weekday: self = .weekday
        case .workday: self = .workday
        }
    }

    var shared: SharedSDK.MonthPattern {
        switch self {
        case .days: .days
        case .weekday: .weekday
        case .workday: .workday
        }
    }
}

// MARK: - Link state
extension LinkState {

    init(_ state: SharedSDK.LinkState) {
        switch state {
        case .inherited: self = .inherited
        case .broken: self = .broken
        case .derived: self = .derived
        }
    }
}

// MARK: - Linked value
extension LinkedValue {

    var shared: SharedSDK.LinkedValue {
        switch self {
        case .project: .project
        case .people: .people
        }
    }
}

// MARK: - Tab
extension TasksTab {

    init(_ tab: SharedSDK.TasksTab) {
        switch tab {
        case .today: self = .today
        case .planned: self = .planned
        case .all: self = .all
        case .assignedToMe: self = .assignedToMe
        }
    }

    var shared: SharedSDK.TasksTab {
        switch self {
        case .today: .today
        case .planned: .planned
        case .all: .all
        case .assignedToMe: .assignedToMe
        }
    }
}

// MARK: - Section kind
extension TaskSectionKind {

    init(_ kind: SharedSDK.TaskSectionKind) {
        switch kind {
        case .late: self = .late
        case .today: self = .today
        case .tomorrow: self = .tomorrow
        case .week: self = .week
        case .later: self = .later
        case .none: self = .noDate
        }
    }

    var shared: SharedSDK.TaskSectionKind {
        switch self {
        case .late: .late
        case .today: .today
        case .tomorrow: .tomorrow
        case .week: .week
        case .later: .later
        case .noDate: .none
        }
    }
}

// MARK: - Things items point at
extension EntityRef {

    init(_ ref: SharedSDK.EntityRef) {
        self.init(id: ref.id, title: ref.title, color: ref.color)
    }
}

// MARK: - Project
extension ProjectRef {

    init(_ ref: SharedSDK.ProjectRef) {
        self.init(
            id: ref.id,
            title: ref.title,
            color: ref.color,
            parentId: ref.parentId,
            ancestors: ref.ancestors,
            spaceId: ref.spaceId,
            isShared: ref.isShared,
            readOnly: ref.readOnly,
            eventColor: ref.eventColor
        )
    }
}

// MARK: - Link
extension ValueLink {

    init(_ link: SharedSDK.ValueLink) {
        self.init(state: LinkState(link.state), sourceTitle: link.sourceTitle, brokenBySemp: link.brokenBySemp)
    }
}
