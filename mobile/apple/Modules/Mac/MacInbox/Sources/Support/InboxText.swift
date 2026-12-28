import CoreKit
import Foundation

/// The words of `key` in the app's language, with `arguments` in their places.
func inboxText(_ key: String.LocalizationValue, _ arguments: any CVarArg...) -> String {
    let text = String(localized: key, bundle: .module)
    return arguments.isEmpty ? text : String(format: text, locale: .current, arguments: arguments)
}

// MARK: - Field
extension InboxField {

    /// The label of the field: the server's, or the app's own for a field the app declares itself and for the
    /// recording parameters.
    var title: String {
        label.isEmpty ? Bundle.module.localizedString(forKey: "inbox.field.\(key)", value: key, table: nil) : label
    }

    /// Identifier of the whole field.
    var identifier: String { MacInboxIdentifiers.fieldPrefix + key }
}

// MARK: - Choice
extension InboxChoice {

    /// The text of a choice: the server's, or the app's own for a static option of the field `fieldKey` (`start`,
    /// `http`, `auto`) and for the "none" choice.
    func title(in fieldKey: String) -> String {
        if !label.isEmpty { return label }
        if none { return inboxText("inbox.option.none") }
        // An item whose name the server has not told yet, or cannot tell.
        if let id, UUID(uuidString: id) != nil { return "…" }
        let key = "inbox.option.\(fieldKey).\(id ?? "")"
        return Bundle.module.localizedString(forKey: key, value: id ?? "", table: nil)
    }

    /// The title as VoiceOver reads it, which says that a project is shared.
    func spokenTitle(in fieldKey: String) -> String {
        guard isShared else { return title(in: fieldKey) }
        return title(in: fieldKey) + ", " + inboxText("project.shared")
    }

    /// The first letters of a label, for the avatar of a person.
    var avatarInitials: String {
        if let initials, !initials.isEmpty { return initials }
        return String(label.split(separator: " ").prefix(2).compactMap(\.first)).uppercased()
    }

    /// When and for how long an event is, and the hint of the choice.
    var detail: String? {
        let span = [timeFrom, timeTo].compactMap { InboxFormatting.time($0) }.joined(separator: "–")
        let when = [InboxFormatting.day(date) ?? "", span].filter { !$0.isEmpty }.joined(separator: " ")
        let parts = [when, hint ?? ""].filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

// MARK: - Attachment
extension InboxAttachment {

    var title: String { name ?? inboxText("inbox.attachment") }

    /// Whether the file can be shown as a picture of itself in the card.
    var hasThumbnail: Bool {
        guard let mediaType else { return false }
        return mediaType.hasPrefix("image/") || mediaType == "application/pdf"
    }

    var symbol: String {
        guard let mediaType else { return "doc" }
        if mediaType.hasPrefix("image/") { return "photo" }
        if mediaType.hasPrefix("audio/") { return "waveform" }
        return "doc"
    }
}

// MARK: - Problem
extension InboxProblem {

    var title: String {
        switch self {
        case .edit: inboxText("inbox.problem.edit")
        case .decision: inboxText("inbox.problem.decision")
        case .undo: inboxText("inbox.problem.undo")
        case .recompute: inboxText("inbox.problem.recompute")
        }
    }
}

// MARK: - Origin
extension InboxOrigin {

    /// Who asks for an approval.
    var runSource: String {
        switch sourceKind {
        case "tick": inboxText("inbox.source.tick")
        case "mcp": inboxText("inbox.source.mcp")
        default: inboxText("inbox.source.chat")
        }
    }
}
