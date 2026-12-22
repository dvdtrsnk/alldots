import CoreKit
import Foundation

/// The value of an item that can be tied to another item.
enum LinkSubject: Equatable {

    case project
    case people
    /// The company of an event: always computed from its project, never followed or changed.
    case company

    var linkedValue: LinkedValue? {
        switch self {
        case .project: .project
        case .people: .people
        case .company: nil
        }
    }
}

/// The words of the small glass menu that tells what a value's chain means (Principles, "Tři druhy hodnot"): what
/// the value is, where it comes from, when the link ends, and the action that changes it.
enum LinkTexts {

    static func title(_ subject: LinkSubject, _ link: ValueLink) -> String {
        switch (link.state, subject) {
        case (.derived, _): String(localized: "link.derived.title", bundle: .module)
        case (.inherited, .people): String(localized: "link.inherited.people.title", bundle: .module)
        case (.inherited, _): String(localized: "link.inherited.project.title", bundle: .module)
        case (.broken, .people): String(localized: "link.broken.people.title", bundle: .module)
        case (.broken, _): String(localized: "link.broken.project.title", bundle: .module)
        }
    }

    static func text(_ subject: LinkSubject, _ link: ValueLink) -> String {
        let source = link.sourceTitle ?? String(localized: "link.unknownSource", bundle: .module)
        let format: String
        switch (link.state, subject) {
        case (.derived, _): return String(localized: "link.derived.text", bundle: .module)
        case (.inherited, .people): format = String(localized: "link.inherited.people.text", bundle: .module)
        case (.inherited, _): format = String(localized: "link.inherited.project.text", bundle: .module)
        case (.broken, .people):
            format = link.brokenBySemp
                ? String(localized: "link.broken.people.semp", bundle: .module)
                : String(localized: "link.broken.people.user", bundle: .module)
        case (.broken, _):
            format = link.brokenBySemp
                ? String(localized: "link.broken.project.semp", bundle: .module)
                : String(localized: "link.broken.project.user", bundle: .module)
        }
        return String(format: format, locale: .current, source)
    }
}
