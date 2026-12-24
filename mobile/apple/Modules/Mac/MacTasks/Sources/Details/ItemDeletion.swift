import CoreKit
import Foundation

/// The question before an item is deleted from its details.
enum ItemDeletion {

    /// A repeating event asks, as the system Calendar does, by saying it repeats; anything else asks whether to delete.
    static func title(of state: ItemDetailsState) -> String {
        if state.repeating { return String(localized: "details.delete.repeating", bundle: .module) }
        return state.kind == .event
            ? String(localized: "details.delete.askEvent", bundle: .module)
            : String(localized: "details.delete.askTask", bundle: .module)
    }

    /// What deleting takes with the item: a series with every occurrence, done ones included, subtasks, and the
    /// attachments that stay.
    static func impact(of state: ItemDetailsState) -> String {
        if state.kind == .event { return String(localized: "details.delete.impactEvent", bundle: .module) }
        var parts: [String] = []
        if state.repeats != .never { parts.append(String(localized: "details.delete.impactSeries", bundle: .module)) }
        if !state.subtasks.isEmpty { parts.append(String(localized: "tasks.delete.withSubtasks", bundle: .module)) }
        parts.append(String(localized: "details.delete.impactTask", bundle: .module))
        switch state.files.count {
        case 0: break
        case 1: parts.append(String(localized: "details.delete.impactFile", bundle: .module))
        default:
            let files = String(localized: "details.delete.impactFiles", bundle: .module)
            parts.append(String(format: files, locale: .current, state.files.count))
        }
        return parts.joined(separator: " ")
    }
}
