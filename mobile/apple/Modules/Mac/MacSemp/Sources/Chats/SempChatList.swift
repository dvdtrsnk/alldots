import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The history of chats and automatic tasks, with a search, a filter and the requests that wait for a decision: beside
/// a conversation, in a popover over it, or as a page of the panel.
struct SempChatList: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<SempChatsState, SempChatsAction, SempChatsEffect>
    /// The conversation shown beside the list.
    private let selected: String?
    /// Reads the list again whenever it changes.
    private let revision: Int
    /// Asks for the focus of the search field whenever it changes.
    private let searchFocus: Int
    private let open: @MainActor (SempChatRow) -> Void
    private let route: @MainActor (SempChatsEffect) -> Void
    @Environment(\.macPageIsActive)
    private var isActive
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Properties
    @State private var query = ""
    @State private var cursor = MacListCursor<String>()
    @FocusState private var isSearching: Bool

    // MARK: - Init
    /// `open` shows a chat; a click with a modifier key opens it elsewhere instead. `route` gets the other effects.
    init(
        makeModel: @escaping @MainActor () -> any SempChatsScreenModel,
        selected: String?,
        revision: Int = 0,
        searchFocus: Int = 0,
        open: @escaping @MainActor (SempChatRow) -> Void,
        route: @escaping @MainActor (SempChatsEffect) -> Void
    ) {
        _store = StateObject(wrappedValue: ScreenStore(makeModel()))
        self.selected = selected
        self.revision = revision
        self.searchFocus = searchFocus
        self.open = open
        self.route = route
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            controls
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .observing(store) { effect in
            if case .openThread(let row) = effect { follow(row) } else { route(effect) }
        }
        .onChange(of: query) { _, text in store.send(.setQuery(text)) }
        .onChange(of: revision) { store.send(.refresh) }
        .onChange(of: searchFocus) { isSearching = true }
        .onChange(of: isActive) { _, active in
            if active { store.send(.refresh) }
        }
        .onChange(of: selected, initial: true) { _, id in cursor.select(id) }
        .macListKeys($cursor, ids: state.rows.map(\.id), onOpen: { store.send(.openThread(threadId: $0)) })
        // The mark of the open chat leaves with its row and comes back with it, and goes to no other row.
        .onChange(of: state.rows.map(\.id)) { old, new in
            guard let selected, old.contains(selected) != new.contains(selected) else { return }
            cursor.select(new.contains(selected) ? selected : nil)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.chats)
    }
}

// MARK: - Subviews
private extension SempChatList {

    var state: SempChatsState { store.state }

    /// The titles and the rows in one list: a lazy stack goes on showing the old content of a row that moves from one
    /// nested list to another.
    var lines: [SempChatLine] {
        SempChatGroups.group(state.rows).flatMap { group in [.title(group)] + group.rows.map(SempChatLine.chat) }
    }

    /// A row opens where the click asks for, here without a modifier key.
    func follow(_ row: SempChatRow) {
        if let requested = MacDisposition.requested {
            navigator.open(.semp(.thread(id: row.id, title: row.title)), requested)
        } else {
            open(row)
        }
    }

    var controls: some View {
        HStack(spacing: 2) {
            HStack(spacing: 5) {
                Image(systemName: "magnifyingglass").font(.system(size: 11.5)).foregroundStyle(.secondary)
                TextField(text: $query) { Text("semp.chats.search", bundle: .module) }
                    .textFieldStyle(.plain)
                    .font(MacTypography.body)
                    .focused($isSearching)
                    .onExitCommand { if query.isEmpty { isSearching = false } else { query = "" } }
                    .accessibilityIdentifier(MacSempIdentifiers.chatsSearch)
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill").font(.system(size: 11)).foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                    .macHelp(Text("semp.chats.search.clear", bundle: .module))
                }
            }
            .padding(.horizontal, 7)
            .frame(height: 26)
            .background(Color.primary.opacity(0.05), in: .rect(cornerRadius: MacMetrics.Radius.small))
            filter
        }
        .padding(.leading, 10)
        .padding(.trailing, 6)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    var filter: some View {
        Menu {
            Picker(selection: filterBinding) {
                Text("semp.chats.filter.all", bundle: .module).tag(SempChatsFilter.all)
                Text("semp.chats.filter.chats", bundle: .module).tag(SempChatsFilter.chats)
                Text("semp.chats.filter.ticks", bundle: .module).tag(SempChatsFilter.ticks)
            } label: {
                Text("semp.chats.filter", bundle: .module)
            }
            .pickerStyle(.inline)
        } label: {
            Image(systemName: "line.3.horizontal.decrease")
                // The system's menu button gives any other symbol its own colour.
                .symbolRenderingMode(.palette)
                .foregroundStyle(state.filter == .all ? Color.secondary : Theme.Colors.appAccent)
        }
        .menuStyle(.button)
        .macButton(.icon)
        .menuIndicator(.hidden)
        .fixedSize()
        .macHelp(Text("semp.chats.filter", bundle: .module))
        .accessibilityIdentifier(MacSempIdentifiers.chatsFilter)
    }

    var filterBinding: Binding<SempChatsFilter> {
        Binding(get: { state.filter }, set: { store.send(.setFilter($0)) })
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            MacStatusView(.loading)
        case .failure(let failure):
            SempFailureView(failure: failure) { store.send(.retry) }
        case .ready:
            if state.rows.isEmpty, state.approvals.isEmpty || !state.query.isEmpty { empty } else { list }
        }
    }

    var empty: some View {
        MacStatusView(.empty(
            title: Text(state.query.isEmpty ? "semp.chats.none" : "semp.chats.empty", bundle: .module),
            message: Text(state.query.isEmpty ? "semp.chats.none.hint" : "semp.chats.empty.hint", bundle: .module),
            symbol: "bubble.left.and.bubble.right"
        ))
    }

    var list: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 1) {
                    if !state.approvals.isEmpty, state.query.isEmpty { approvals }
                    ForEach(lines) { line in
                        switch line {
                        case .title(let group): header(Text(verbatim: group.title.text))
                        case .chat(let row): rowButton(row)
                        }
                    }
                    if state.hasMore { more }
                }
                .padding(.horizontal, 6)
                .padding(.bottom, 12)
            }
            .onChange(of: cursor.current) { _, id in
                if let id, id != selected { proxy.scrollTo(id) }
            }
        }
    }

    func header(_ title: Text) -> some View {
        title
            .font(MacTypography.groupHeader)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 8)
            .padding(.top, 12)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    var more: some View {
        Button { store.send(.loadMore) } label: { Text("semp.chats.more", bundle: .module) }
            .macButton(.quiet)
            .frame(maxWidth: .infinity)
            .padding(.top, 6)
            // The next page is read as soon as the end of this one shows.
            .onAppear { store.send(.loadMore) }
            .accessibilityIdentifier(MacSempIdentifiers.chatsMore)
    }
}

// MARK: - Approvals
private extension SempChatList {

    @ViewBuilder var approvals: some View {
        HStack(spacing: 5) {
            header(Text("semp.chats.approvals", bundle: .module))
            Text(verbatim: String(state.approvalCount))
                .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                .foregroundStyle(Theme.Colors.sempWaiting)
                .padding(.horizontal, 5)
                .padding(.vertical, 1)
                .background(Theme.Colors.sempWaiting.opacity(0.14), in: .rect(cornerRadius: 4))
                .padding(.leading, -8)
                .padding(.top, 8)
            Spacer()
            Button { store.send(.openApprovals) } label: {
                Text("semp.chats.approvals.all", bundle: .module).font(MacTypography.caption)
            }
            .macButton(.quiet)
            .padding(.top, 8)
            .accessibilityIdentifier(MacSempIdentifiers.chatsApprovals)
        }
        ForEach(state.approvals) { item in
            SempApprovalRow(
                item: item,
                openAll: { store.send(.openApprovals) },
                decide: { decide(item.id, approve: $0) }
            )
        }
    }
}

// MARK: - Deciding
private extension SempChatList {

    func decide(_ id: String, approve: Bool) {
        store.write(.decide(approvalId: id, approve: approve)) { $0.approvals.isSendingDecision(on: id) }
    }
}

// MARK: - Rows
private extension SempChatList {

    func rowButton(_ row: SempChatRow) -> some View {
        Button { store.send(.openThread(threadId: row.id)) } label: {
            SempChatRowView(row: row).macRow(isSelected: cursor.current == row.id)
        }
        .buttonStyle(.plain)
        .help(row.shownTitle)
        .contextMenu {
            Button { open(row) } label: { Text("semp.menu.open", bundle: .module) }
            Button { navigator.open(.semp(.thread(id: row.id, title: row.title)), .newTab) } label: {
                Text("semp.menu.newTab", bundle: .module)
            }
            Button { navigator.open(.semp(.thread(id: row.id, title: row.title)), .newWindow) } label: {
                Text("semp.menu.newWindow", bundle: .module)
            }
            Divider()
            Button { navigator.showSemp(.thread(id: row.id, title: row.title)) } label: {
                Text("semp.menu.panel", bundle: .module)
            }
        }
        .accessibilityAddTraits(selected == row.id ? .isSelected : [])
        .accessibilityIdentifier(MacSempIdentifiers.chatRowPrefix + row.id)
    }
}

/// One line of the list: the title of a group, or a chat.
private enum SempChatLine: Identifiable {

    case title(SempChatGroups.Group)
    case chat(SempChatRow)

    var id: String {
        switch self {
        case .title(let group): "title-" + group.id
        case .chat(let row): row.id
        }
    }
}

/// One chat of the list: its name and when it last moved, and the last message under them.
struct SempChatRowView: View {

    // MARK: - Dependencies
    let row: SempChatRow

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                if row.type == .tick {
                    Image(systemName: "clock.arrow.circlepath")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(Theme.Colors.sempTick)
                        .accessibilityLabel(Text("semp.chats.tick", bundle: .module))
                } else if row.type == .item {
                    Image(systemName: SempTargetKind.inbox.symbol)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(SempTargetKind.inbox.color)
                        .accessibilityLabel(Text("semp.subject.kind", bundle: .module))
                }
                Text(verbatim: row.shownTitle).font(MacTypography.bodyStrong).lineLimit(1)
                if row.waiting {
                    Circle().fill(Theme.Colors.sempWaiting).frame(width: 6, height: 6)
                        .accessibilityLabel(Text("semp.chats.waiting", bundle: .module))
                }
                Spacer(minLength: 4)
                Text(verbatim: SempTime.listLabel(row.lastActivityAt) ?? "")
                    .font(MacTypography.caption.monospacedDigit())
                    .foregroundStyle(.tertiary)
                    .fixedSize()
            }
            if let preview = row.shownPreview {
                Text(verbatim: preview).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Copy
extension SempChatRow {

    /// The title, or what stands in for one the server has not written yet.
    var shownTitle: String {
        if let title, !title.isEmpty { return title }
        switch type {
        case .item: return String(localized: "semp.chats.untitled.item", bundle: .module)
        case .tick: return String(localized: "semp.chats.untitled.tick", bundle: .module)
        case .chat:
            return previewText.map { String($0.prefix(40)) }
                ?? String(localized: "semp.chats.untitled", bundle: .module)
        }
    }

    /// The last message on one line, without its Markdown.
    var shownPreview: String? {
        guard let previewText else { return SempSystemMessage.text(previewSystemKey) }
        return SempPlainText.line(of: previewText)
    }
}

/// A Markdown text as one line, for a preview.
enum SempPlainText {

    static func line(of markdown: String) -> String {
        let words = SempMarkdown.parse(markdown).map(text).filter { !$0.isEmpty }.joined(separator: " ")
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        let plain = (try? AttributedString(markdown: words, options: options)).map { String($0.characters) } ?? words
        return plain.replacing(/\s+/, with: " ")
    }

    private static func text(_ block: SempMarkdown) -> String {
        switch block {
        case .paragraph(let text), .heading(_, let text), .item(_, _, let text): text
        case .quote(let blocks): blocks.map(text).joined(separator: " ")
        case .code(let code): code
        case .table(let header, _, _): header.joined(separator: " · ")
        case .rule: ""
        }
    }
}

// MARK: - Group title
private extension SempChatGroups.Title {

    var text: String {
        switch self {
        case .today: String(localized: "semp.chats.today", bundle: .module)
        case .yesterday: String(localized: "semp.chats.yesterday", bundle: .module)
        case .previousWeek: String(localized: "semp.chats.week", bundle: .module)
        case .month(let date): date.formatted(.dateTime.month(.wide).year())
        }
    }
}
