import Foundation

/// What the Podrobnosti sheet asks of the app's navigation.
@MainActor
public protocol ItemDetailsRouting: AnyObject {

    /// Shows the People item `personId`, an attendee of the event.
    func showPerson(personId: String)

    /// Closes the sheet and shows the event `eventId` that the space `spaceId` now holds in place of the personal one,
    /// which moved there or was merged into it.
    func showSharedEvent(spaceId: String, eventId: String)
}
