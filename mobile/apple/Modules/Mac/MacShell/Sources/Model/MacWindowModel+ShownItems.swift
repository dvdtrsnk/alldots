import CoreKit
import MacKit

// MARK: - Shown items
extension MacWindowModel {

    /// The items whose pages the window shows: the page of the front tab of each pane and the peek over it.
    var shownItems: Set<String> {
        Set(panes.flatMap { [$0.activeTab.pages.current, $0.activeTab.peek?.current] }.compactMap {
            $0?.destination.itemId
        })
    }

    /// Whether another window of the person shows the page of `itemId`.
    func isShownInAnotherWindow(_ itemId: String) -> Bool {
        // The pages of a window that closed are not in front any more, though its model may not be gone yet.
        shell?.openWindows.contains {
            $0 !== self && $0.current.context.isActive && $0.shownItems.contains(itemId)
        } == true
    }

    /// The window's bar of the changes of a reply.
    func changesBar(model: @escaping @MainActor () -> any SempReviewScreenModel) -> MacChangesBar {
        MacChangesBar(shownItems: shownItems, isShownElsewhere: isShownInAnotherWindow, model: model)
    }
}
