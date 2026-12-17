import CoreKit
import Foundation

extension UndoKind {

    /// The name the system puts in its "Undo …" and "Redo …" alert and menu items.
    var actionName: String {
        switch self {
        case .addTask: String(localized: "tasks.undo.addTask", bundle: .module)
        case .deleteTask: String(localized: "tasks.undo.deleteTask", bundle: .module)
        case .editTask: String(localized: "tasks.undo.editTask", bundle: .module)
        case .completeTask: String(localized: "tasks.undo.completeTask", bundle: .module)
        case .flagTask: String(localized: "tasks.undo.flagTask", bundle: .module)
        case .moveTask: String(localized: "tasks.undo.moveTask", bundle: .module)
        }
    }
}
