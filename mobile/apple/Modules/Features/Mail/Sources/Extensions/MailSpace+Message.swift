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
        case .linkChanged: String(localized: "mail.space.refusal.linkChanged", bundle: .module)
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

    /// The project as the thread and the list name it: its name, below the name of the shared root when it is a
    /// subproject; what is known of it while a name is missing.
    var title: String {
        switch phase {
        case .unavailable:
            named(String(localized: "mail.space.project.unavailable", bundle: .module))
        case .loading, .ready, .error:
            named(projectName ?? String(localized: "mail.space.project.unnamed", bundle: .module))
        }
    }

    private func named(_ project: String) -> String {
        guard let spaceName, projectName != spaceName else { return project }
        return ProjectPath.text([spaceName, project])
    }

    /// Whether the project is the root of the shared project, which carries the mark.
    var isRoot: Bool {
        guard let projectName else { return false }
        return projectName == spaceName
    }

    /// The link as VoiceOver reads it.
    var accessibilityText: String {
        guard usable else { return String(localized: "mail.space.linked.unavailable", bundle: .module) }
        return String(format: String(localized: "mail.space.linked", bundle: .module), locale: .current, title)
    }

    /// The linked project as something of its space the app can open; `nil` once the space does not have it.
    var item: MailSpaceItem? {
        guard usable else { return nil }
        return MailSpaceItem(kind: .project, spaceId: project.spaceId, itemId: project.projectId)
    }
}

// MARK: - Question
/// The buttons of the question; `add` alone shares the conversation.
enum MailShareChoice: CaseIterable {
    case add
    case cancel

    var action: MailThreadSpaceAction {
        switch self {
        case .add: .confirmLink
        case .cancel: .dismissLink
        }
    }
}

extension MailShareQuestion {

    var title: String {
        String(localized: "mail.space.confirm.title \(project.title)", bundle: .module)
    }

    /// Who will see what, with the size of it once it is counted.
    var message: String {
        var lines = [String(localized: "mail.space.confirm.message", bundle: .module)]
        if let preview {
            if preview.attachments == 0 {
                lines.append(String(localized: "mail.space.confirm.messages \(preview.messages)", bundle: .module))
            } else {
                let size = MailFormatting.fileSize(preview.attachmentBytes)
                lines.append(String(localized: "mail.space.confirm.size \(preview.messages) \(size)", bundle: .module))
            }
            if !preview.attachmentsKnown {
                lines.append(String(localized: "mail.space.confirm.more", bundle: .module))
            }
        }
        return lines.joined(separator: "\n")
    }
}
