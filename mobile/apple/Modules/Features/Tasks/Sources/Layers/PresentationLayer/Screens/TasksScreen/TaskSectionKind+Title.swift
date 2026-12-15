import CoreKit
import Foundation

// MARK: - Titles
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
}
