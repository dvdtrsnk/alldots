import CoreKit
import Foundation

// MARK: - Titles
extension TasksTab {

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
