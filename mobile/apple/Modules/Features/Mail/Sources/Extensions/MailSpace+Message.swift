import CoreKit
import Foundation

// MARK: - Refusals
extension MailSpaceRefusal {

    /// The localized text that says why the server refused what the person did in a space.
    var message: String {
        switch self {
        case .notFound: String(localized: "mail.space.refusal.notFound", bundle: .module)
        case .notOwner: String(localized: "mail.space.refusal.notOwner", bundle: .module)
        case .projectUnavailable: String(localized: "mail.space.refusal.projectUnavailable", bundle: .module)
        case .notLinked: String(localized: "mail.space.refusal.notLinked", bundle: .module)
        }
    }
}

// MARK: - Failures
extension MailSpaceFailure {

    /// The text of a link, a task or a copy that failed: the reason the server named, else the failure's.
    var message: String {
        refusal?.message ?? MailContentUnavailable.message(for: kind, unavailable: unavailable)
    }
}

// MARK: - Names
extension MailSpaceProjectView {

    /// The project with its space, as the thread and the list name it; what is known of it while a name is missing.
    var title: String {
        switch phase {
        case .unavailable:
            named(String(localized: "mail.space.project.unavailable", bundle: .module))
        case .loading, .ready, .error:
            named(projectName ?? String(localized: "mail.space.project.unnamed", bundle: .module))
        }
    }

    private func named(_ project: String) -> String {
        [project, spaceName].compactMap(\.self).joined(separator: " \u{00B7} ")
    }

    /// The linked project as something of its space the app can open; `nil` once the space does not have it.
    var item: MailSpaceItem? {
        guard phase != .unavailable else { return nil }
        return MailSpaceItem(kind: .project, spaceId: project.spaceId, itemId: project.projectId)
    }
}
