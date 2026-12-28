import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Style
extension InboxCardType {

    /// The SF Symbol of the kind.
    var symbol: String {
        switch self {
        case .task: "checkmark.circle"
        case .event: "calendar"
        case .page: "doc.text"
        case .journal: "book.closed"
        case .project: "folder"
        case .company: "building.2"
        case .person: "person"
        case .health: "heart"
        case .file: "doc"
        case .recording: "mic"
        case .mcp: "powerplug"
        case .invalid: "exclamationmark.triangle"
        case .clarify: "questionmark"
        case .transcriptEvent: "waveform"
        case .speaker: "person.wave.2"
        case .approval: "checkmark.shield"
        case .unsupported: "questionmark.square.dashed"
        }
    }

    /// The color of the kind. The yellow is a darker one than on the iPhone in light appearance, where the small text
    /// of a Mac would not be read.
    var tint: Color {
        switch self {
        case .task: .blue
        case .event, .project, .transcriptEvent: .purple
        case .page, .journal, .mcp: .orange
        case .approval: .indigo
        case .company, .file, .recording, .unsupported: .gray
        case .person, .speaker: .teal
        case .health: .pink
        case .invalid: .red
        case .clarify: Color(light: 0x9A7400, dark: 0xFFD60A)
        }
    }

    var title: String {
        switch self {
        case .task: inboxText("inbox.type.task")
        case .event: inboxText("inbox.type.event")
        case .page: inboxText("inbox.type.page")
        case .journal: inboxText("inbox.type.journal")
        case .project: inboxText("inbox.type.project")
        case .company: inboxText("inbox.type.company")
        case .person: inboxText("inbox.type.person")
        case .health: inboxText("inbox.type.health")
        case .file: inboxText("inbox.type.file")
        case .recording: inboxText("inbox.type.recording")
        case .mcp: inboxText("inbox.type.mcp")
        case .invalid: inboxText("inbox.type.invalid")
        case .clarify: inboxText("inbox.type.clarify")
        case .transcriptEvent: inboxText("inbox.type.transcriptEvent")
        case .speaker: inboxText("inbox.type.speaker")
        case .approval: inboxText("inbox.type.approval")
        case .unsupported: inboxText("inbox.type.unsupported")
        }
    }

    /// What the fields of the card answer.
    var question: String {
        switch self {
        case .clarify: inboxText("inbox.section.clarify")
        case .transcriptEvent: inboxText("inbox.section.event")
        case .speaker: inboxText("inbox.section.speaker")
        case .task, .event, .page, .journal, .project, .company, .person, .health, .file, .recording, .mcp,
             .invalid, .approval, .unsupported:
            inboxText("inbox.section.proposal")
        }
    }

    /// What the approval of the card is called.
    var approveTitle: String {
        switch self {
        case .approval: inboxText("inbox.approve")
        case .clarify: inboxText("inbox.prepare")
        case .task, .event, .page, .journal, .project, .company, .person, .health, .file, .recording, .mcp,
             .invalid, .transcriptEvent, .speaker, .unsupported:
            inboxText("inbox.process")
        }
    }

    var rejectTitle: String { inboxText(self == .approval ? "inbox.deny" : "inbox.discard") }
}

// MARK: - Risk
extension InboxRiskLevel {

    var tint: Color {
        switch self {
        case .irreversible: .red
        case .outbound, .breaksLink: .orange
        case .write: .secondary
        }
    }

    var title: String {
        switch self {
        case .irreversible: inboxText("inbox.risk.irreversible")
        case .outbound: inboxText("inbox.risk.outbound")
        case .breaksLink: inboxText("inbox.risk.breaksLink")
        case .write: inboxText("inbox.risk.write")
        }
    }
}

// MARK: - Captured item
extension JournalInboxStatus {

    /// Where the item stands, in words; nil when there is nothing to say.
    var title: String? {
        switch self {
        case .none: nil
        case .waiting: inboxText("inbox.item.status.waiting")
        case .pending: inboxText("inbox.item.status.pending")
        case .failed: inboxText("inbox.item.status.failed")
        case .needsClarification: inboxText("inbox.item.status.needsClarification")
        case .proposed: inboxText("inbox.item.status.proposed")
        case .confirmed: inboxText("inbox.item.status.confirmed")
        case .rejected: inboxText("inbox.item.status.rejected")
        case .invalid: inboxText("inbox.item.status.invalid")
        }
    }

    var symbol: String {
        switch self {
        case .none: "tray"
        case .waiting: "clock"
        case .pending: "sparkles"
        case .failed, .invalid: "exclamationmark.triangle"
        case .needsClarification: "questionmark"
        case .proposed: "tray.full"
        case .confirmed: "checkmark"
        case .rejected: "xmark"
        }
    }

    var tint: Color {
        switch self {
        case .failed, .invalid: .red
        case .needsClarification: InboxCardType.clarify.tint
        case .proposed: Theme.Colors.appAccent
        case .confirmed: .green
        case .none, .waiting, .pending, .rejected: .secondary
        }
    }
}
