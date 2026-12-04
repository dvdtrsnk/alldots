import Foundation

/// What the Podrobnosti sheet asks of the app's navigation.
@MainActor
public protocol ItemDetailsRouting: AnyObject {

    /// Shows the People item `personId`, an attendee of the event.
    func showPerson(personId: String)
}
