import NoteEditor

/// The subpages linked from the notes of a project as pages of notes of their own.
@MainActor
final class ProjectNoteRouter {

    // MARK: - Dependencies
    private let router: any CollectionsRouting
    private let projectTitle: @MainActor () -> String?

    // MARK: - Init
    /// `projectTitle` is asked at each subpage, so one opened after a rename is under the new title.
    init(router: any CollectionsRouting, projectTitle: @escaping @MainActor () -> String?) {
        self.router = router
        self.projectTitle = projectTitle
    }
}

// MARK: - Protocol conformance
extension ProjectNoteRouter: NoteEditorRouting {

    /// The server titles the notes of every item alike, so the trail starts with the project's own title instead.
    func showPage(pageId: String, title: String, trail: [String], focusTitle: Bool) {
        let named = projectTitle().map { [$0] + trail.dropFirst() } ?? trail
        router.showPage(itemId: pageId, trail: named, focusTitle: focusTitle)
    }
}
