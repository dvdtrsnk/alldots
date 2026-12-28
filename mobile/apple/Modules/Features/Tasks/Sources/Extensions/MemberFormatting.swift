import CoreKit
import Foundation

/// How the members of a space are named on the Tasks screens: a member's display name, else their e-mail address (the
/// shared layer decides which), with a former member marked.
enum MemberFormatting {

    // MARK: - Names
    /// The member's name, followed by the mark of a former member.
    static func label(_ member: MemberView) -> String {
        guard member.former else { return member.name }
        return "\(member.name) (\(String(localized: "member.former", bundle: .module)))"
    }

    /// The assigned members as one line, or the line that says nobody is assigned.
    static func assignees(_ members: [MemberView]) -> String {
        guard !members.isEmpty else { return String(localized: "member.assignees.none", bundle: .module) }
        return members.map(label).joined(separator: ", ")
    }

    // MARK: - Attribution
    /// "Created by <name>", or `nil` where nobody holds the creator.
    static func createdBy(_ attribution: Attribution?) -> String? {
        line("attribution.createdBy", member: attribution?.createdBy)
    }

    /// "Last changed by <name>", or `nil` where nobody holds the editor.
    static func lastChangedBy(_ attribution: Attribution?) -> String? {
        line("attribution.lastChangedBy", member: attribution?.lastChangedBy)
    }

    // MARK: - Private
    private static func line(_ key: String.LocalizationValue, member: MemberView?) -> String? {
        guard let member else { return nil }
        return String(format: String(localized: key, bundle: .module), locale: .current, label(member))
    }
}
