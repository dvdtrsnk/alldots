import CoreKit

/// How the Mac names the people of a shared project.
enum MemberWords {

    static func label(_ member: MemberView) -> String {
        member.former ? "\(member.name) (\(String(localized: "member.former", bundle: .module)))" : member.name
    }

    static func line(_ members: [MemberView]) -> String {
        guard !members.isEmpty else { return String(localized: "member.assignees.none", bundle: .module) }
        return members.map(label).joined(separator: ", ")
    }

    static func createdBy(_ attribution: Attribution?) -> String? {
        attribution?.createdBy.map {
            String(format: String(localized: "attribution.createdBy", bundle: .module), label($0))
        }
    }

    static func lastChangedBy(_ attribution: Attribution?) -> String? {
        attribution?.lastChangedBy.map {
            String(format: String(localized: "attribution.lastChangedBy", bundle: .module), label($0))
        }
    }
}
