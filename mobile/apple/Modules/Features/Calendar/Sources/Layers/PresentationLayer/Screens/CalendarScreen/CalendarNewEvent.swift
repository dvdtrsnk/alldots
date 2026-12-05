import Foundation

/// A new event held on the timeline before its sheet is filled in: an hour from `startMinutes` on `day`, as the system
/// Calendar draws it under the finger. `opened` once the finger let go and its sheet opened.
struct CalendarNewEvent: Equatable {

    // MARK: - Constants
    /// How long the new event is drawn, the hour its sheet starts with.
    static let length = 60
    /// The latest start the sheet keeps on the same day.
    static let latestStart = 22 * 60
    /// The id the new event's block is drawn under; no stored item has it.
    static let itemId = "calendar.newEvent"

    // MARK: - Properties
    let day: String
    let startMinutes: Int
    var opened: Bool
}
