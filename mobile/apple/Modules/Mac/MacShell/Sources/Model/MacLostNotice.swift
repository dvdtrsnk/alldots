import Foundation

/// The projects a window showed that the person lost; a name is nil when the app never learned it.
struct MacLostNotice: Equatable {

    var names: [String?]

    var title: String {
        names.count == 1
            ? String(localized: "project.lost.title", bundle: .module)
            : String(localized: "project.lost.several.title", bundle: .module)
    }

    var message: String {
        guard names.count == 1 else { return String(localized: "project.lost.several.message", bundle: .module) }
        guard let name = names[0] else { return String(localized: "project.lost.unnamed", bundle: .module) }
        return String(localized: "project.lost.message \(name)", bundle: .module)
    }
}
