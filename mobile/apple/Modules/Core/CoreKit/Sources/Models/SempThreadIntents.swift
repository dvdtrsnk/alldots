import Foundation

public enum SempThreadAction: Equatable, Sendable {

    case retry
    case refresh
    case send(String, mentions: [SempDraftMention] = [])
    /// The text being written changed, or the cursor in it; `caret` is in UTF-16 units.
    case compose(text: String, caret: Int, mentions: [SempDraftMention])
    case closeMentions
    case attachFile(name: String, mimeType: String, data: Data)
    case retryFile(id: String)
    /// Takes back what the reply changed.
    case revert(messageId: String)
    /// Sends a message that did not reach the server again, or drops it.
    case resolveUnsent(id: String, retry: Bool)
    /// Asks the server for the reply again: a failed reply is retried, an answer is written again.
    case askAgain(messageId: String, regenerate: Bool)
    case toggleRun(messageId: String)
    case decide(approvalId: String, approve: Bool)
    case loadOlder
    case runAgain
    case dismiss(SempThreadDismissal)
    case open(SempThreadOpening)
}

/// What the person puts away: the notice of a problem, a failure that was shown, or an object staged for the message.
public enum SempThreadDismissal: Equatable, Sendable {

    case notice
    case failure
    case attachment(key: String)
    case file(id: String)
}

/// What the person opens from the conversation; the answer is an effect that the app carries out.
public enum SempThreadOpening: Equatable, Sendable {

    case run(runId: String, messageId: String?)
    /// The run of the hand-off the message `messageId` ends, in its space.
    case handoffRun(messageId: String)
    case change(itemId: String, databaseKey: String?)
    /// The item, with the changes the reply made marked in its page.
    case review(messageId: String, itemId: String, databaseKey: String?, spaceId: String?)
    case approvals
    case status
    case history
    case newChat
}

public enum SempThreadEffect: Equatable, Sendable {

    /// A run of the space `spaceId`, or one of the person's own.
    case openRun(runId: String, messageId: String?, spaceId: String?)
    case openItem(itemId: String, databaseKey: String?, spaceId: String? = nil)
    /// The item's own page, where the changes a reply made to it are marked; `above` leads to a subpage from its
    /// outermost item.
    case showChanges(
        itemId: String, databaseKey: String?, spaceId: String? = nil, above: [NoteEditorPathStep] = []
    )
    case openApprovals
    case openStatus
    case openHistory
    case openNewChat
}
