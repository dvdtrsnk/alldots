import SwiftUI

/// The words and the picker of the people of a new task of a shared project. The app gives them: they are the Tasks
/// feature's, which this feature does not import.
public struct NewItemPeople {

    // MARK: - Properties
    /// The label of the row.
    let title: String
    /// What the row says for the people picked, `nil` for a task left alone.
    let summary: @MainActor ([String]?) -> String
    /// The member picker of the tenant `spaceId` with `chosen` picked; `confirmed` gets whom the person ended with.
    let picker: @MainActor (
        _ spaceId: String, _ chosen: [String], _ confirmed: @escaping @MainActor ([String]) -> Void
    ) -> AnyView

    // MARK: - Init
    public init(
        title: String,
        summary: @escaping @MainActor ([String]?) -> String,
        picker: @escaping @MainActor (
            _ spaceId: String, _ chosen: [String], _ confirmed: @escaping @MainActor ([String]) -> Void
        ) -> AnyView
    ) {
        self.title = title
        self.summary = summary
        self.picker = picker
    }
}
