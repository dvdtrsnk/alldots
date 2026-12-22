import CoreKit
import DesignSystem
import SwiftUI

/// How the event sheet writes and marks a meeting's attendance: the section title with its count, a person's name and
/// initials, the symbol and colour of each answer, and which attendees the section lists before its "Show all" row.
enum AttendanceFormatting {

    /// How many attendees the section lists; more are reached through the page of all of them.
    static let previewCount = 4

    /// `Invited (3)`: the title of the section and of the page, with the number of attendees.
    static func invitedTitle(count: Int, locale: Locale = .current) -> String {
        String(format: String(localized: "details.invited", bundle: .module), locale: locale, count)
    }

    /// The attendees the section lists, and whether there are more than it lists.
    static func preview(_ attendees: [AttendanceAttendee]) -> (shown: [AttendanceAttendee], hasMore: Bool) {
        (Array(attendees.prefix(previewCount)), attendees.count > previewCount)
    }

    /// The name the provider gives, else the address, else a word for someone unnamed.
    static func displayName(name: String?, address: String?) -> String {
        if let name = name?.trimmingCharacters(in: .whitespaces), !name.isEmpty { return name }
        if let address = address?.trimmingCharacters(in: .whitespaces), !address.isEmpty { return address }
        return String(localized: "details.attendance.unnamed", bundle: .module)
    }

    /// Up to two initials of the name, or the first letter of the address; empty when there is neither.
    static func initials(name: String?, address: String?) -> String {
        if let name, !name.trimmingCharacters(in: .whitespaces).isEmpty {
            return name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
        }
        return address?.first.map { String($0).uppercased() } ?? ""
    }

    /// The symbol of an answer: a check, a cross, a question mark, or an empty circle for no answer.
    static func symbol(_ status: AttendeeStatus) -> String {
        switch status {
        case .accepted: "checkmark.circle.fill"
        case .declined: "xmark.circle.fill"
        case .tentative: "questionmark.circle.fill"
        case .needsAction, .unknown: "circle.dashed"
        }
    }

    /// Green for accepted, red for declined, orange for maybe, grey for no answer.
    static func tint(_ status: AttendeeStatus) -> Color {
        switch status {
        case .accepted: .green
        case .declined: Theme.Colors.destructive
        case .tentative: .orange
        case .needsAction, .unknown: Theme.Colors.secondaryText
        }
    }

    /// What the symbol says to VoiceOver.
    static func statusLabel(_ status: AttendeeStatus) -> String {
        switch status {
        case .accepted: String(localized: "details.attendance.status.accepted", bundle: .module)
        case .declined: String(localized: "details.attendance.status.declined", bundle: .module)
        case .tentative: String(localized: "details.attendance.status.tentative", bundle: .module)
        case .needsAction, .unknown: String(localized: "details.attendance.status.none", bundle: .module)
        }
    }

    /// The title of a button of the answer bar.
    static func replyTitle(_ reply: AttendanceReply) -> String {
        switch reply {
        case .accept: String(localized: "details.attendance.accept", bundle: .module)
        case .tentative: String(localized: "details.attendance.tentative", bundle: .module)
        case .decline: String(localized: "details.attendance.decline", bundle: .module)
        }
    }
}
