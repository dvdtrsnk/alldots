import CoreKit
import Foundation

// MARK: - Tabs
extension TasksTab {

    /// The lists the Mac offers: the tasks assigned to the person are a list of a space, which it has no pages of.
    static let offered: [TasksTab] = allCases.filter { $0 != .assignedToMe }

    var title: String {
        switch self {
        case .today: String(localized: "tasks.tab.today", bundle: .module)
        case .planned: String(localized: "tasks.tab.planned", bundle: .module)
        case .all: String(localized: "tasks.tab.all", bundle: .module)
        case .assignedToMe: String(localized: "tasks.tab.assignedToMe", bundle: .module)
        }
    }

    var identifier: String {
        switch self {
        case .today: "today"
        case .planned: "planned"
        case .all: "all"
        case .assignedToMe: "assignedToMe"
        }
    }
}

// MARK: - Groups
extension TaskSectionKind {

    var title: String {
        switch self {
        case .late: String(localized: "tasks.section.late", bundle: .module)
        case .today: String(localized: "tasks.section.today", bundle: .module)
        case .tomorrow: String(localized: "tasks.section.tomorrow", bundle: .module)
        case .week: String(localized: "tasks.section.week", bundle: .module)
        case .later: String(localized: "tasks.section.later", bundle: .module)
        case .noDate: String(localized: "tasks.section.noDate", bundle: .module)
        }
    }

    var identifier: String {
        switch self {
        case .late: "late"
        case .today: "today"
        case .tomorrow: "tomorrow"
        case .week: "week"
        case .later: "later"
        case .noDate: "noDate"
        }
    }
}

// MARK: - Reminders
extension TaskReminder {

    var title: String {
        switch self {
        case .off: String(localized: "details.reminder.off", bundle: .module)
        case .notification: String(localized: "details.reminder.notification", bundle: .module)
        case .alarm: String(localized: "details.reminder.alarm", bundle: .module)
        }
    }

    var symbol: String {
        switch self {
        case .off: "bell.slash"
        case .notification: "bell"
        case .alarm: "alarm"
        }
    }
}
