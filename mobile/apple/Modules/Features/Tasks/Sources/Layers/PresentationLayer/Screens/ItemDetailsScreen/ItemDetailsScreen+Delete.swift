import SwiftUI

// MARK: - Delete
extension ItemDetailsScreen {

    /// A repeating event asks, as the system Calendar does, by saying it repeats; anything else asks whether to delete.
    var deleteTitle: LocalizedStringKey {
        if state.repeating { return "details.delete.repeating" }
        return isEvent ? "details.delete.askEvent" : "details.delete.askTask"
    }

    /// What the question says under its title: what deleting takes with the item.
    var deleteImpact: String {
        if isEvent { return String(localized: "details.delete.impactEvent", bundle: .module) }
        var base = String(localized: "details.delete.impactTask", bundle: .module)
        // Deleting any occurrence of a repeating task trashes the whole series, done occurrences included.
        if state.repeats != .never {
            base = String(localized: "details.delete.impactSeries", bundle: .module) + " " + base
        }
        switch state.files.count {
        case 0:
            return base
        case 1:
            return base + " " + String(localized: "details.delete.impactFile", bundle: .module)
        default:
            let files = String(localized: "details.delete.impactFiles", bundle: .module)
            return base + " " + String(format: files, locale: .current, state.files.count)
        }
    }
}
