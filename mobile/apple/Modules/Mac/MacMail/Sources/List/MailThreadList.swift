import CoreKit
import MacKit
import SwiftUI

/// The list of threads: a click selects one, ⌘ and ⇧ select several, the arrows move, Return opens the conversation as
/// a page. Everything a thread can go through is in the menu of its row.
struct MailThreadList: View {

    // MARK: - Dependencies
    @ObservedObject var workspace: MailWorkspace
    /// The stored purpose of the folder the list is of, if it is one.
    let folderPurpose: String?
    /// The unsent drafts that belong over the threads.
    let drafts: MailDraftRows?
    /// Opens the accounts; nil where there is one already.
    let addAccount: (@MainActor () -> Void)?
    let perform: (MailCommand, [String]) -> Void

    private var store: MailThreadsStore { workspace.threads }

    // MARK: - Body
    var body: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .content where workspace.rows.isEmpty && drafts?.drafts.isEmpty != false:
            MacStatusView(.empty(
                title: Text(addAccount == nil ? "mail.empty" : "mail.noAccount", bundle: .module),
                symbol: "tray",
                action: addAccount.map { .init(Text("mail.noAccount.add", bundle: .module), run: $0) }
            ))
        case .content: list
        }
    }
}

// MARK: - Subviews
private extension MailThreadList {

    var list: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 1) {
                    drafts
                    ForEach(workspace.rows) { thread in row(thread) }
                    if store.state.hasMore {
                        ProgressView().controlSize(.small).frame(height: 36)
                            .onAppear { store.send(.loadMore) }
                            // A page that ends above the edge of the window asks for the next one by itself.
                            .id(store.state.threads.count)
                    }
                }
                .padding(.horizontal, 6)
                .padding(.bottom, MacMetrics.Spacing.medium)
            }
            .macEdgeOnceScrolled()
            .onChange(of: workspace.cursor.current) { _, current in
                if let current { proxy.scrollTo(current) }
            }
        }
    }

    func row(_ thread: MailThreadItem) -> some View {
        MailThreadRow(thread: thread, isSelected: workspace.cursor.isSelected(thread.id))
            .overlay { mouse(thread) }
            .contextMenu { menu(for: thread) }
            .accessibilityAction { workspace.click(thread.id, modifiers: []) }
            .accessibilityIdentifier(MacMailIdentifiers.rowPrefix + thread.id)
            .id(thread.id)
    }

    func mouse(_ thread: MailThreadItem) -> some View {
        let isInSelection = workspace.cursor.selected.count > 1 && workspace.cursor.isSelected(thread.id)
        return MailRowMouse(
            isInSelection: isInSelection,
            tooltip: [
                thread.subject, "\(thread.senderName) <\(thread.senderAddress)>",
                MailFormatting.fullTime(thread.lastMessageAt)
            ].joined(separator: "\n"),
            onClick: { workspace.click(thread.id, modifiers: $0) },
            onDoubleClick: { perform(.openPage, [thread.id]) },
            dragged: {
                let ids = isInSelection ? workspace.targets : [thread.id]
                return workspace.rows.filter { ids.contains($0.id) }.map(\.sempTarget)
            }
        )
    }

    /// The menu is for the selection when the row is in it, else for the row alone.
    @ViewBuilder
    func menu(for thread: MailThreadItem) -> some View {
        let ids = workspace.cursor.isSelected(thread.id) ? workspace.targets : [thread.id]
        let face = MailFace(rows: workspace.rows.filter { ids.contains($0.id) }, folderPurpose: folderPurpose)
        if ids.count == 1 {
            item(.openPage, ids, face)
            item(.openTab, ids, face)
            item(.openWindow, ids, face)
            Divider()
        }
        item(.toggleRead, ids, face)
        item(.toggleFlag, ids, face)
        Divider()
        item(face.isPutAway ? .restore : .archive, ids, face)
        if !face.isTrash { item(.trash, ids, face) }
        Divider()
        item(.askSemp, ids, face)
    }

    func item(_ command: MailCommand, _ ids: [String], _ face: MailFace) -> some View {
        Button { perform(command, ids) } label: {
            Label { Text(verbatim: command.title(face)) } icon: { Image(systemName: command.symbol(face)) }
        }
    }
}
