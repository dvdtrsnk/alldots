import CoreKit
import MacKit
import SwiftUI

/// A conversation on a page of its own: a tab, a window or the peek.
struct MailThreadPage: View {

    // MARK: - Dependencies
    let threadId: String
    @StateObject private var store: MailThreadStore
    @StateObject private var drafts: MailDraftsStore
    @ObservedObject private var editors = MailComposeWindows.shared
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - Init
    init(threadId: String, models: any ScreenModelFactory) {
        self.threadId = threadId
        _drafts = StateObject(wrappedValue: ScreenStore(models.makeMailDrafts()))
        _store = StateObject(wrappedValue: ScreenStore(models.makeMailThread(threadId: threadId)))
    }

    // MARK: - Body
    var body: some View {
        MailConversationView(store: store, drafts: drafts.state.drafts.filter { $0.threadId == threadId }) {
            navigator.leave()
        }
            .observing(drafts)
            .macPage(title: isShown ? store.state.subject : nil, breadcrumb: breadcrumb, actions: {
                MailToolbar(face: face) { perform($0) }
            }, menu: { menu })
            .macCommands(MailCommand.menuCommands(face) { perform($0) })
            .macSempSubject(subject)
            .onMacKeyDown { press in
                if press.key == .delete { perform(.trash); return true }
                guard let command = MailKeys.command(press, face: face), command.isEnabled(face) else { return false }
                perform(command)
                return true
            }
            .onChange(of: isActive) { _, active in if active { store.send(.refresh) } }
            .onChange(of: editors.changes) { _, _ in drafts.send(.refresh) }
    }
}

// MARK: - Header
private extension MailThreadPage {

    var isShown: Bool { store.state.phase == .content }

    var face: MailFace { MailFace(thread: store.state) }

    var breadcrumb: [MacCrumb] { [MacCrumb(mailText("mail.title"), destination: .mail())] }

    var subject: SempTarget? {
        guard isShown else { return nil }
        return SempTarget(
            kind: .mail, title: store.state.subject, meta: store.state.senderName, mailThreadId: threadId
        )
    }

    @ViewBuilder var menu: some View {
        ForEach([MailCommand.addTask, .askSemp, .openWindow], id: \.self) { command in
            Button { perform(command) } label: {
                Label { Text(verbatim: command.title(face)) } icon: { Image(systemName: command.symbol(face)) }
            }
            .disabled(!command.isEnabled(face))
        }
        Divider()
        Button { store.send(.refresh) } label: {
            Label { Text("mail.refresh", bundle: .module) } icon: { Image(systemName: "arrow.clockwise") }
        }
    }

    func perform(_ command: MailCommand) {
        switch command {
        case .reply: store.send(.open(.reply(.reply)))
        case .replyAll: store.send(.open(.reply(.replyAll)))
        case .forward: store.send(.open(.reply(.forward)))
        case .archive: store.send(.move(.archive))
        case .restore: store.send(.move(.restore))
        case .trash: store.send(.move(.trash))
        case .toggleFlag: store.send(.toggleFlag)
        // Reading the page is what marks the conversation read, so it can only be marked unread here.
        case .toggleRead: store.send(.markUnread)
        case .addTask: store.send(.addTask)
        case .askSemp: navigator.showSemp(about: [subject].compactMap(\.self))
        case .openPage: navigator.open(.mailThread(id: threadId), .current)
        case .openTab: navigator.open(.mailThread(id: threadId), .newTab)
        case .openWindow: navigator.open(.mailThread(id: threadId), .newWindow)
        }
    }
}
