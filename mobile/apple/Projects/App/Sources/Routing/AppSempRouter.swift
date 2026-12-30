import CoreKit
import SempFeature

/// Routes of the Semp feature. The router of a screen inside the chat pushes onto the chat's stack; the router of a
/// screen in a tab (the agent page of a project) opens the chat on the page it asks for. Pages of the app that the chat
/// reaches (an item a reply changed, a project) open in the tab the person came from, behind the closing chat. The
/// router of a screen of a shared space opens a run on the tab's stack in that space, and never the chat. The chat
/// holds the person's own threads and runs, the requests of every tenant they approve in, and the run of a space that
/// such a request or a hand-off leads to.
@MainActor
final class AppSempRouter {

    // MARK: - Dependencies
    private let presenter: SempChatPresenter
    private let context: NavigationContext
    private let tab: () -> AppTab
    private let insideChat: Bool
    private let space: String?

    // MARK: - Init
    init(
        presenter: SempChatPresenter,
        context: NavigationContext,
        tab: @escaping () -> AppTab,
        insideChat: Bool,
        space: String? = nil
    ) {
        self.presenter = presenter
        self.context = context
        self.tab = tab
        self.insideChat = insideChat
        self.space = space
    }
}

// MARK: - Protocol conformance
extension AppSempRouter: SempRouting {

    func showHistory() {
        show(.chats)
    }

    func showNewChat() {
        show(.new)
    }

    func showThread(threadId: String, title: String?) {
        show(.thread(start: .existing, threadId: threadId, inboxItemId: nil, title: title, meta: nil))
    }

    func showChat(threadId: String, messageId: String) {
        show(.thread(start: .existing, threadId: threadId, inboxItemId: nil, title: nil, meta: nil))
    }

    func showRun(runId: String, messageId: String?, spaceId: String?) {
        if let space {
            let tab = tab()
            context.push(.sempSpaceRun(runId: runId, messageId: messageId, tab: tab, space: space), in: tab)
        } else {
            show(.run(runId: runId, messageId: messageId, space: spaceId))
        }
    }

    func showApprovals() {
        show(.approvals)
    }

    func showStatus() {
        show(.status)
    }

    func showItem(itemId: String, databaseKey: String?, spaceId: String?) {
        afterClosing { [context, tab] in
            switch databaseKey {
            case "tasks": context.showDetails(kind: .task, id: itemId, from: tab(), space: spaceId)
            case "events": context.showDetails(kind: .event, id: itemId, from: tab(), space: spaceId)
            default: context.showItem(itemId: itemId, databaseKey: databaseKey, from: tab(), space: spaceId)
            }
        }
    }

    /// The page is pushed onto the tab's stack, also for an item that otherwise opens in a sheet, a subpage after the
    /// pages above it, so that going back leads to them. A task and an event have their page in their sheet.
    func showChanges(itemId: String, databaseKey: String?, spaceId: String?, above: [NoteEditorPathStep]) {
        afterClosing { [context, tab] in
            let tab = tab()
            switch databaseKey {
            case "tasks": context.showDetails(kind: .task, id: itemId, from: tab, space: spaceId)
            case "events": context.showDetails(kind: .event, id: itemId, from: tab, opening: .page, space: spaceId)
            case "threads": context.showItem(itemId: itemId, databaseKey: databaseKey, from: tab, space: spaceId)
            default:
                context.leaveSheets(in: tab)
                let steps = above.map { ($0.itemId, $0.databaseKey) } + [(itemId, databaseKey)]
                let pages: [AppDestination] = steps.enumerated().map { index, step in
                    step.1 == "pages"
                        ? .notes(
                            itemId: step.0, tab: tab, trail: above.prefix(index).map(\.title), space: spaceId
                        )
                        : .collectionItem(itemId: step.0, databaseKey: step.1, tab: tab, space: spaceId)
                }
                // Already in front, the page is not pushed again over the pages above it.
                guard context.stack(for: tab)?.top != pages.last else { return }
                for page in pages { context.push(page, in: tab) }
            }
        }
    }

    func showProject(projectId: String, spaceId: String?) {
        afterClosing { [context, tab] in
            context.showItem(itemId: projectId, databaseKey: "projects", from: tab(), space: spaceId)
        }
    }

    func showMailbox(mailboxId: String) {
        afterClosing { [context, tab] in
            context.presentSheet(
                .profile(opening: [.page(.internetAccounts), .internetAccount(accountId: mailboxId)]),
                from: tab()
            )
        }
    }

    func showItemThread(inboxItemId: String, title: String, meta: String?) {
        guard space == nil else { return }
        presenter.present(.thread(start: .item, threadId: nil, inboxItemId: inboxItemId, title: title, meta: meta))
    }
}

// MARK: - Private
private extension AppSempRouter {

    /// Closes the chat and, once its cover is gone, runs `open`: a screen of a tab cannot be shown under a cover
    /// that is still going away.
    func afterClosing(_ open: @escaping @MainActor () -> Void) {
        presenter.dismiss()
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(450))
            open()
        }
    }

    func show(_ route: SempRoute) {
        guard space == nil else { return }
        if insideChat {
            presenter.push(route)
        } else {
            presenter.present(route)
        }
    }
}
