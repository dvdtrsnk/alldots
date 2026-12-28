import CoreKit
import Foundation

/// What the Podrobnosti sheet asks of the app's navigation.
@MainActor
public protocol ItemDetailsRouting: AnyObject {

    /// Shows the People item `personId`, an attendee of the event.
    func showPerson(personId: String)

    /// Closes the sheet and shows the event `eventId` that the space `spaceId` now holds in place of the personal one,
    /// which moved there or was merged into it.
    func showSharedEvent(spaceId: String, eventId: String)

    /// The item of the sheet opened as `sheetId` is now `itemId` in the tenant `spaceId`, `nil` for the person's own.
    func itemMoved(kind: ItemKind, sheetId: String, itemId: String, spaceId: String?)
}
