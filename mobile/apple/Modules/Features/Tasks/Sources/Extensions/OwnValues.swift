import CoreKit
import Foundation

/// What the member's own alert and travel time of an event of a space can be set to, and how they read.
enum OwnValues {

    /// The minutes before an event's start an alert is offered at, shortest first.
    static let alertChoices = [0, 5, 10, 15, 30, 60, 120, 1_440, 2_880]

    /// The minutes of travel offered, shortest first.
    static let travelChoices = [5, 10, 15, 30, 45, 60, 90, 120]

    /// `choices` with the value the member holds now, when it is none of them, so the picker can still show it.
    static func choices(_ choices: [Int], including current: Int?) -> [Int] {
        guard let current, !choices.contains(current) else { return choices }
        return (choices + [current]).sorted()
    }

    /// A length of time as the person reads it: "15 minutes", "2 hours", "1 day".
    static func duration(_ minutes: Int) -> String {
        Duration.seconds(minutes * 60).formatted(.units(allowed: [.days, .hours, .minutes], width: .wide))
    }

    /// The catalog key of the name of an answer.
    static func titleKey(_ response: EventResponse?) -> String {
        switch response {
        case nil: "details.own.response.none"
        case .accepted: "details.own.response.accepted"
        case .tentative: "details.own.response.tentative"
        case .declined: "details.own.response.declined"
        }
    }
}
