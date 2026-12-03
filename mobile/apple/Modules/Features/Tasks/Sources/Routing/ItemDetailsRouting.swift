import Foundation

/// What the Podrobnosti sheet asks of the app's navigation.
@MainActor
public protocol ItemDetailsRouting: AnyObject {

    /// Shows the People item `personId`, an attendee of the event.
    func showPerson(personId: String)
}

/// A router for previews: it goes nowhere.
@MainActor
final class PreviewItemDetailsRouter: ItemDetailsRouting {

    func showPerson(personId: String) {}
}
