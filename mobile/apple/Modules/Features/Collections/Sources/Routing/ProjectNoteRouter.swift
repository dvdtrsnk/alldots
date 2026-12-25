import NoteEditor

/// The subpages linked from the notes of a project as pages of notes of their own.
@MainActor
final class ProjectNoteRouter {

    // MARK: - Dependencies
    private let router: any CollectionsRouting

    // MARK: - Init
    init(router: any CollectionsRouting) {
        self.router = router
    }
}

// MARK: - Protocol conformance
extension ProjectNoteRouter: NoteEditorRouting {

    func showPage(pageId: String, title: String, trail: [String], focusTitle: Bool) {
        router.showPage(itemId: pageId, trail: trail, focusTitle: focusTitle)
    }
}
