@preconcurrency internal import SharedSDK

// MARK: - Mail
extension SharedScreenModelFactory {

    public func makeMailThreads(start: MailListStart) -> any MailThreadsScreenModel {
        SharedMailThreadsScreenModel(sdk.mail.threadsViewModel(start: start.shared))
    }

    public func makeMailThread(threadId: String) -> any MailThreadScreenModel {
        SharedMailThreadScreenModel(sdk.mail.threadViewModel(threadId: threadId, showsHtml: Self.showsMailHTML))
    }

    public func makeMailCompose(start: MailComposeStart) -> any MailComposeScreenModel {
        SharedMailComposeScreenModel(sdk.mail.composeViewModel(start: start.shared))
    }

    public func makeMailDrafts() -> any MailDraftsScreenModel {
        SharedMailDraftsScreenModel(sdk.mail.draftsViewModel())
    }

    public func makeMailFolders() -> any MailFoldersScreenModel {
        SharedMailFoldersScreenModel(sdk.mail.foldersViewModel())
    }

    /// The iPhone shows the text of a message only, so nothing reads the HTML there.
    private static var showsMailHTML: Bool {
        #if os(macOS)
        true
        #else
        false
        #endif
    }
}
