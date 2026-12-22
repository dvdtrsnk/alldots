import CoreKit
import MacKit
import SwiftUI

/// The Trash as a page of a tab.
struct TrashPage: View {

    // MARK: - Dependencies
    let models: any ScreenModelFactory

    // MARK: - Body
    var body: some View {
        TrashList(models: models).macPage(title: MacDestination.trash.kindTitle)
    }
}

/// The things the person deleted, items or databases, kept for 30 days. A row is restored with its own button, and the
/// rows selected as in any list of the Mac together, with the button above the list, Return or ⌘⌫, Finder's keys for
/// putting something back.
struct TrashList: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<TrashState, TrashAction, TrashEffect>
    @State private var cursor = MacListCursor<String>()
    /// What shows while the list is read again after a restore, so that it does not blink.
    @State private var kept: TrashState?
    /// What the last restore came to, for a moment after it.
    @State private var notice: String?

    static let width: CGFloat = 820

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeTrash()))
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            bar
            content
        }
        .overlay(alignment: .bottom) { noticeView }
        .animation(MacMetrics.animation, value: notice)
        .observing(store) { effect in
            switch effect {
            case .restored(let restored, let refused, let databaseName):
                notice = Self.notice(restored: restored, refused: refused, databaseName: databaseName)
            }
        }
        .onChange(of: store.state, initial: true) { _, new in
            if new.phase == .content { kept = new }
        }
        .task(id: notice) {
            guard notice != nil, (try? await Task.sleep(for: .seconds(3))) != nil else { return }
            notice = nil
        }
        .settingsFailure("trash.failed", store.state.writeFailure) { store.send(.dismissFailure) }
        .macCommands([
            MacCommand(
                "trash.restore", title: String(localized: "trash.restore", bundle: .module), menu: .edit,
                shortcut: MacShortcut(MacShortcut.delete), isEnabled: !cursor.selected.isEmpty
            ) {
                restore(selection)
            }
        ])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.trash)
    }
}

// MARK: - Content
private extension TrashList {

    /// The state to show: the last list of the tab while it is read again.
    var state: TrashState {
        guard store.state.phase == .loading, let kept, kept.tab == store.state.tab else { return store.state }
        return kept
    }

    var rows: [TrashEntry] { TrashEntry.entries(of: state) }

    var selection: [String] { cursor.selection(in: rows.map(\.id)) }

    func restore(_ ids: [String]) {
        TrashRestore.actions(ids, in: store.currentState).forEach(store.send)
    }
}

// MARK: - Subviews
private extension TrashList {

    var bar: some View {
        HStack(spacing: 10) {
            Picker(selection: Binding(get: { store.state.tab }, set: { select($0) })) {
                Text("trash.tab.items", bundle: .module).tag(TrashTab.items)
                Text("trash.tab.databases", bundle: .module).tag(TrashTab.databases)
            } label: {
                Text("trash.title", bundle: .module)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
            .accessibilityIdentifier(MacSettingsIdentifiers.trashTab)
            Spacer(minLength: 0)
            if !selection.isEmpty {
                Text(verbatim: SettingsWords.text("trash.selected.count", selection.count))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                Button { restore(selection) } label: { Text("trash.restore", bundle: .module) }
                    .disabled(store.state.working)
                    .help("⌘⌫")
                    .accessibilityIdentifier(MacSettingsIdentifiers.trashRestoreSelected)
            }
        }
        .frame(height: 28)
        .frame(maxWidth: Self.width)
        .padding(.horizontal, 20)
        .padding(.bottom, 8)
    }

    func select(_ tab: TrashTab) {
        cursor.clear()
        store.send(.selectTab(tab))
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content where rows.isEmpty:
            MacStatusView(.empty(
                title: Text("trash.empty.title", bundle: .module),
                message: Text(state.tab == .items ? "trash.empty.items" : "trash.empty.databases", bundle: .module),
                symbol: "trash"
            ))
        case .content: list
        }
    }

    var list: some View {
        ScrollViewReader { scroll in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { entry in
                        TrashRow(entry: entry, isSelected: cursor.isSelected(entry.id)) { restore([entry.id]) }
                            .onTapGesture {
                                cursor.click(
                                    entry.id, in: rows.map(\.id), modifiers: NSApp.currentEvent?.modifierFlags ?? []
                                )
                            }
                            .contextMenu { menu(entry) }
                            .id(entry.id)
                    }
                    if state.hasMore {
                        ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(8)
                            .onAppear { store.send(.loadMore) }
                    }
                    SettingsFooter(state.tab == .items ? "trash.footer.items" : "trash.footer.databases")
                        .padding(.horizontal, 10)
                        .padding(.top, 14)
                }
                .disabled(store.state.working)
                .frame(maxWidth: Self.width)
                .padding(.horizontal, 10)
                .padding(.bottom, 60)
                .frame(maxWidth: .infinity)
            }
            .onChange(of: cursor.current) { _, current in if let current { scroll.scrollTo(current) } }
        }
        .macListKeys($cursor, ids: rows.map(\.id)) { _ in restore(selection) }
    }

    @ViewBuilder
    func menu(_ entry: TrashEntry) -> some View {
        let ids = cursor.isSelected(entry.id) ? selection : [entry.id]
        Button { restore(ids) } label: {
            if ids.count > 1 {
                Text(verbatim: SettingsWords.text("trash.restore.count", ids.count))
            } else {
                Text("trash.restore", bundle: .module)
            }
        }
    }

    @ViewBuilder var noticeView: some View {
        if let notice {
            Label { Text(verbatim: notice) } icon: {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
            }
            .font(MacTypography.bodyStrong)
            .padding(.horizontal, 14)
            .frame(height: 34)
            .background(MacColors.floating, in: .capsule)
            .overlay { Capsule().strokeBorder(MacColors.separator) }
            .shadow(color: .black.opacity(0.14), radius: 10, y: 3)
            .padding(.bottom, 20)
            .transition(.opacity)
            .accessibilityIdentifier(MacSettingsIdentifiers.trashNotice)
        }
    }
}

// MARK: - Words
extension TrashList {

    /// The words of a restore: where the one restored item went, how many were restored, and how many were refused.
    static func notice(restored: Int, refused: Int, databaseName: String?) -> String {
        if refused > 0 { return SettingsWords.text("trash.notice.partial", restored, refused) }
        if restored == 1, let databaseName { return SettingsWords.text("trash.notice.into", databaseName) }
        return SettingsWords.text("trash.notice.restored", restored)
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.trash = {
        ScriptedTrashScreenModel(state: TrashState(phase: .content, items: [
            TrashItemRow(
                id: "i1", title: "Vyměnit žárovku", databaseKey: "tasks", databaseName: "Úkoly",
                deletedAt: "2026-10-20T10:00:00Z", daysLeft: 29
            ),
            TrashItemRow(
                id: "i2", title: "", databaseKey: "people", databaseName: "Lidé",
                deletedAt: "2026-10-20T10:00:00Z", daysLeft: 2
            )
        ]))
    }
    return TrashList(models: models).frame(width: 600, height: 420)
}
