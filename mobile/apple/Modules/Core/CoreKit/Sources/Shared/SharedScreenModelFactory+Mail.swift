@preconcurrency internal import SharedSDK

// MARK: - Mail
extension SharedScreenModelFactory {

    public func makeMailThreads(start: MailListStart) -> any MailThreadsScreenModel {
        SharedMailThreadsScreenModel(sdk.mail.threadsViewModel(start: start.shared))
    }

    public func makeMailThread(threadId: String) -> any MailThreadScreenModel {
        SharedMailThreadScreenModel(sdk.mail.threadViewModel(
            threadId: threadId, showsHtml: Self.isMac, followsChanges: Self.isMac
        ))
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

    /// The iPhone shows the text of a message only, so nothing reads the HTML there, and it reads a thread when its
    /// screen opens; on the Mac a thread stays open beside other pages.
    private static var isMac: Bool {
        #if os(macOS)
        true
        #else
        false
        #endif
    }
}
