import CoreKit
import Foundation

// MARK: - Items of any database
extension NavigationContext {

    /// Opens the item `itemId` of the database `databaseKey` from the stack of `tab`: a task in its Podrobnosti sheet,
    /// an event in its sheet on its page, a Threads item of one's own in its item sheet, and every other item pushed
    /// onto the stack. A subpage is its page of notes, pushed after the items above it, and so is an item of a database
    /// the caller does not know that turns out to be one. `space` is the shared space the item belongs to, nil for the
    /// person's own. `leavingSheets` closes the sheets over the tab, so that the item is not left under them; a page
    /// whose way has to be read closes them only once it can open.
    func showItem(
        itemId: String, databaseKey: String?, from tab: AppTab, space: String? = nil, leavingSheets: Bool = false
    ) {
        waitingPages.removeValue(forKey: tab)?.cancel()
        if databaseKey == nil || databaseKey == "pages" {
            let asked = AskedPage(
                itemId: itemId, databaseKey: databaseKey, tab: tab, space: space, leavingSheets: leavingSheets,
                inFront: shownTab
            )
            waitingPages[tab] = Task { await showPage(asked) }
            return
        }
        if leavingSheets { leaveSheets(in: tab) }
        switch databaseKey {
        case "tasks":
            showDetails(kind: .task, id: itemId, from: tab, space: space)
        case "events":
            showDetails(kind: .event, id: itemId, from: tab, opening: .page, space: space)
        case "threads":
            showThread(itemId: itemId, from: tab, space: space)
        default:
            push(.collectionItem(itemId: itemId, databaseKey: databaseKey, tab: tab, space: space), in: tab)
        }
    }

    /// Pushes the pages that lead to the item, itself last, leaving out those already in front. Nothing is pushed when
    /// the way cannot be read, or once the person has gone elsewhere meanwhile: to another tab, to another screen of
    /// the stack, or to a sheet over it.
    private func showPage(_ page: AskedPage) async {
        let (itemId, databaseKey, tab, space) = (page.itemId, page.databaseKey, page.tab, page.space)
        let asked = stack(for: tab)
        let top = asked?.top
        let presented = asked?.presented
        guard let path = await pagePath(itemId, space), !Task.isCancelled else { return }
        let current = stack(for: tab)
        // A sheet that was closing when the item was asked for has gone meanwhile.
        guard shownTab == page.inFront,
              current === asked, current?.top == top, current?.presented == nil || current?.presented == presented
        else { return }
        if page.leavingSheets { leaveSheets(in: tab) }
        let above = Array(path.dropLast())
        let isSubpage = databaseKey == "pages" || path.last?.databaseKey == "pages"
        var steps = [(itemId, isSubpage ? "pages" : databaseKey)]
        if isSubpage { steps.insert(contentsOf: above.map { ($0.itemId, $0.databaseKey) }, at: 0) }
        let pages: [AppDestination] = steps.enumerated().map { index, step in
            // A page of the diary is a page of notes too: its item has no screen of its own.
            step.1 == "pages" || step.1 == "journal" && index < steps.count - 1
                ? .notes(itemId: step.0, tab: tab, trail: above.prefix(index).map(\.title), space: space)
                : .collectionItem(itemId: step.0, databaseKey: step.1, tab: tab, space: space)
        }
        let front = stack(for: tab)?.top.flatMap { top in pages.lastIndex { $0.showsPage(of: top) } }
        for page in pages.dropFirst(front.map { $0 + 1 } ?? 0) { push(page, in: tab) }
    }

    /// A conversation of a shared project opens as one; a Threads item of one's own opens in its item sheet.
    private func showThread(itemId: String, from tab: AppTab, space: String?) {
        if let space {
            push(.projectMailThread(threadId: itemId, tab: tab, space: space), in: tab)
        } else {
            presentSheet(.itemSheet(itemId: itemId, databaseKey: "threads", tab: tab), from: tab)
        }
    }
}

/// A page whose way is being read, and the tab that was in front when it was asked for.
private struct AskedPage {

    let itemId: String
    let databaseKey: String?
    let tab: AppTab
    let space: String?
    let leavingSheets: Bool
    let inFront: AppTab
}

// MARK: - Pages
private extension AppDestination {

    /// Whether both are the screen of one page, whatever trail led to it and whether its title is to be edited.
    func showsPage(of other: AppDestination) -> Bool {
        switch self {
        case .notes(let itemId, _, _, _, let space):
            if case .notes(let otherId, _, _, _, let otherSpace) = other {
                itemId == otherId && space == otherSpace
            } else {
                false
            }
        case .collectionItem(let itemId, _, _, let space):
            if case .collectionItem(let otherId, _, _, let otherSpace) = other {
                itemId == otherId && space == otherSpace
            } else {
                false
            }
        case .pending, .profile, .tasks, .details, .collection, .itemSheet, .sleepPlan, .sleepNight, .calendars,
             .invitations, .projectSharing, .newItem, .inbox, .mailList, .mailThread, .mailFolders, .projectMail,
             .projectMailThread, .mailCompose, .projectMailSignals, .sempProjectAgent, .sempSpaceRun, .sempStatus,
             .appBlockingSettings, .habits, .recordings, .transcript, .calendarAgenda:
            false
        }
    }
}
