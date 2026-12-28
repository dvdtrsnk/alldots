import CoreKit
import Foundation

/// What the alert before something of the person's own is brought into a shared project says, and what the list of the
/// person's own entries of a picker is headed by.
public struct BringText: Equatable {

    public let title: String
    public let message: String

    public init(_ question: BringQuestion) {
        switch question.kind {
        case .person, .company:
            title = String(localized: "people.bring.title \(question.name)", bundle: .module)
            var lines = [String(localized: "people.bring.message", bundle: .module)]
            if question.companies > 0 {
                lines.append(String(localized: "people.bring.message.companies \(question.companies)", bundle: .module))
            }
            message = lines.joined(separator: " ")
        case .healthRecord:
            title = String(localized: "record.bring.title \(question.name)", bundle: .module)
            message = String(localized: "record.bring.message", bundle: .module)
        }
    }

    /// The heading above the entries of a picker that only the person sees.
    public static var ownHeading: String { String(localized: "people.own", bundle: .module) }
}
