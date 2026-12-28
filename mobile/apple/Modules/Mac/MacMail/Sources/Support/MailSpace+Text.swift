import CoreKit
import MacKit

// MARK: - Refusals
extension MailSpaceRefusal {

    /// The localized text that says why the server refused what the person did with a shared project.
    var message: String {
        switch self {
        case .notFound: mailText("mail.space.refusal.notFound")
        case .notOwner: mailText("mail.space.refusal.notOwner")
        case .projectUnavailable: mailText("mail.space.refusal.projectUnavailable")
        case .notLinked: mailText("mail.space.refusal.notLinked")
        case .linkChanged: mailText("mail.space.refusal.linkChanged")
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

    /// Whether the linked project is a shared root itself, the one that carries the mark.
    var isRoot: Bool { projectName != nil && projectName == spaceName }

    /// A shared root by its name, a subproject by its path.
    var title: String {
        let name = switch phase {
        case .unavailable: mailText("mail.space.project.unavailable")
        case .loading, .ready, .error: projectName ?? mailText("mail.space.project.unnamed")
        }
        guard let spaceName, spaceName != projectName else { return name }
        return ProjectPath.text([spaceName, name])
    }

    /// The link as VoiceOver reads it.
    var accessibilityText: String {
        usable ? mailText("mail.space.linked", title) : mailText("mail.space.linked.unavailable")
    }
}

// MARK: - Question
extension MailShareQuestion {

    var title: String { mailText("mail.space.confirm.title %@", project.title) }

    /// Who will see what, with the size of it once it is counted.
    var message: String {
        var lines = [mailText("mail.space.confirm.message")]
        if let preview {
            if preview.attachments == 0 {
                lines.append(String(localized: "mail.space.confirm.messages \(preview.messages)", bundle: .module))
            } else {
                let size = MailFormatting.fileSize(preview.attachmentBytes)
                lines.append(String(localized: "mail.space.confirm.size \(preview.messages) \(size)", bundle: .module))
            }
            if !preview.attachmentsKnown { lines.append(mailText("mail.space.confirm.more")) }
        }
        return lines.joined(separator: "\n")
    }
}

extension MailThreadSpaceState {
    /// The linked projects a task or a copy can be made in: none for a person who can only read every shared project.
    var targets: [MailSpaceProjectView] { canLink ? links.filter(\.usable) : [] }
}
