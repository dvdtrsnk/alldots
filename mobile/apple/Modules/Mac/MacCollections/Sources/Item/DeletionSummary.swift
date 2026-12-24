import CoreKit
import Foundation

/// What deleting an item reaches, worded for the confirmation: the item goes to the trash for 30 days, and every
/// collection, nested item, page and taken-over value the deletion touches is named with its number. The subprojects
/// of a project are not deleted with it: it says how many of them become standalone projects.
struct DeletionSummary {

    // MARK: - Dependencies
    let title: String
    let impact: ImpactView
    /// The names of the databases the item is connected to, by their canonical key.
    let names: [String: String]

    // MARK: - Methods
    var message: String {
        var reached = impact.related.map { "\(names[$0.databaseKey ?? ""] ?? $0.databaseKey ?? ""): \($0.count)" }
        reached += counted("delete.nestedItems", impact.nestedItems)
        reached += counted("delete.nestedPages", impact.nestedPages)
        reached += counted("delete.takenOver", impact.takenOverValues)
        reached += counted("delete.series", impact.seriesInstances)
        reached += counted("delete.attachments", impact.attachments)
        reached += counted("delete.hostEvents", impact.hostEvents)
        if impact.subprojects > 0 {
            reached.append(String(localized: "delete.subprojects \(impact.subprojects)", bundle: .module))
        }
        let intro = String(
            format: String(localized: reached.isEmpty ? "delete.introAlone" : "delete.intro", bundle: .module),
            locale: .current,
            title
        )
        return ([intro] + reached).joined(separator: "\n")
    }

    private func counted(_ key: String, _ count: Int) -> [String] {
        guard count > 0 else { return [] }
        let format = Bundle.module.localizedString(forKey: key, value: nil, table: nil)
        return [String(format: format, locale: .current, count)]
    }
}
