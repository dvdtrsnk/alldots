import CoreKit
import Foundation
import MacKit

/// The sentences of the list that hold a name or a number.
enum TasksWords {

    static func openCount(_ count: Int) -> String {
        String(localized: "tasks.openCount \(count)", bundle: .module)
    }

    /// Why a change of a task was not saved.
    static func notSaved(_ failure: FailureKind?) -> String {
        let reason = failure.macMessage
        return String(format: String(localized: "tasks.notice.text", bundle: .module), locale: .current, reason)
    }

    static func nothingFound(_ search: String) -> String {
        String(format: String(localized: "tasks.search.empty", bundle: .module), locale: .current, search)
    }
}
