import NotesFeature

/// Routes of the Notes feature, on the stack of the tab the notes screen was created for: a subpage is another page of
/// notes, in the shared space the page belongs to, if it does.
@MainActor
final class AppNotesRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab
    private let space: String?

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab, space: String? = nil) {
        self.context = context
        self.tab = tab
        self.space = space
    }
}

// MARK: - Protocol conformance
extension AppNotesRouter: NotesRouting {

    func showPage(itemId: String, trail: [String], focusTitle: Bool) {
        context.push(.notes(itemId: itemId, tab: tab, trail: trail, focusTitle: focusTitle, space: space), in: tab)
    }
}
