import CoreKit
import MacKit
import SwiftUI

/// The Trash as a page of a tab.
struct TrashPage: View {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    @State private var hasSelection = false

    // MARK: - Body
    var body: some View {
        TrashList(models: models, hasSelection: $hasSelection).macPage(title: MacDestination.trash.kindTitle)
    }
}

/// The things the person deleted, items or databases, kept for 30 days. A row is restored with its own button, and the
/// rows selected as in any list of the Mac together, with the button above the list, Return or ⌘⌫, Finder's keys for
/// putting something back. In the Settings window, where the arrows belong to the sidebar, → goes into the list and
/// ← or Escape back.
struct TrashList: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<TrashState, TrashAction, TrashEffect>
    /// Whether a row is selected, which takes the arrows from the sidebar of the Settings window.
    @Binding private var hasSelection: Bool
    @Environment(\.macPagePlacement)
    private var placement
    @State private var cursor = MacListCursor<String>()
    /// What shows while the list is read again after a restore, so that it does not blink.
    @State private var kept: TrashState?
    /// What the last restore came to, for a moment after it.
    @State private var notice: Notice?

    /// Every restore has a notice of its own, so that one with the same words shows as long again.
    private struct Notice: Equatable {

        let id = UUID()
        let words: String
    }

    static let width: CGFloat = 820

    // MARK: - Init
    init(models: any ScreenModelFactory, hasSelection: Binding<Bool>) {
        _hasSelection = hasSelection
        _store = StateObject(wrappedValue: ScreenStore(models.makeTrash()))
    }

    // MARK: - Body
    var body: some View {
        content
            .macPageBar { bar }
            .overlay(alignment: .bottom) { noticeView }
            .animation(MacMetrics.animation, value: notice)
            .observing(store) { effect in
                switch effect {
                case .restored(let restored, let refused, let databaseName):
                    notice = Notice(
                        words: Self.notice(restored: restored, refused: refused, databaseName: databaseName)
                    )
                }
            }
            .onChange(of: store.state, initial: true) { _, new in
                if new.phase == .content { kept = new }
            }
            .onChange(of: selection.isEmpty) { _, isEmpty in hasSelection = !isEmpty }
            .onDisappear { hasSelection = false }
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
        TrashRestore.actions(ids, in: store.currentState).forEach { store.send($0, keepingWhile: \.working) }
        // The list would select the row that takes their place, and a second Return would restore that too.
        if ids == selection { cursor.clear() }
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
            .macSegments()
            .accessibilityIdentifier(MacSettingsIdentifiers.trashTab)
            Spacer(minLength: 0)
            if !selection.isEmpty {
                Text(verbatim: SettingsWords.text("trash.selected.count", selection.count))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                Button { restore(selection) } label: { Text("trash.restore", bundle: .module) }
                    .macButton(.second())
                    .disabled(store.state.working)
                    .help("⌘⌫")
                    .accessibilityIdentifier(MacSettingsIdentifiers.trashRestoreSelected)
            }
        }
        .frame(height: 28)
        .frame(maxWidth: Self.width)
        .padding(.horizontal, 20)
        // The header of the Settings window has this room already.
        .padding(.top, placement == .window ? 0 : 8)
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
        case .content where rows.isEmpty && state.unavailableProjects.isEmpty:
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
                    if !state.unavailableProjects.isEmpty {
                        Text(
                            "trash.unavailableProjects \(state.unavailableProjects.formatted(.list(type: .and)))",
                            bundle: .module
                        )
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                        .padding(.top, 14)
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
            .macEdgeOnceScrolled()
            .onChange(of: cursor.current) { _, current in if let current { scroll.scrollTo(current) } }
        }
        .macListKeys(
            $cursor, ids: rows.map(\.id), isEnabled: placement != .window || !selection.isEmpty
        ) { _ in restore(selection) }
        .onMacKeyDown(isEnabled: placement == .window) { press in
            // The tabs above the list move with the arrows themselves while they have the keyboard.
            guard !(NSApp.keyWindow?.firstResponder is NSControl) else { return false }
            return Self.crosses(press, cursor: &cursor, ids: rows.map(\.id))
        }
        // The Settings window has no commands of its page in the menu bar.
        .onMacKeyDown { press in
            guard press.key == .delete, press.isCommand, !selection.isEmpty else { return false }
            restore(selection)
            return true
        }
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
            MacFloatingBar {
                Label { Text(verbatim: notice.words) } icon: {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                }
                .font(MacTypography.bodyStrong)
            }
            .padding(16)
            .transition(.opacity)
            .accessibilityIdentifier(MacSettingsIdentifiers.trashNotice)
        }
    }
}

// MARK: - Keyboard
extension TrashList {

    /// Goes from the sidebar into the list with →, to its first row, and back with ←, which leaves none selected.
    static func crosses(_ press: MacKeyPress, cursor: inout MacListCursor<String>, ids: [String]) -> Bool {
        guard press == MacKeyPress(press.key) else { return false }
        let isInside = !cursor.selection(in: ids).isEmpty
        if press.key == .rightArrow, !isInside, let first = ids.first {
            cursor.select(first)
        } else if press.key == .leftArrow, isInside {
            cursor.clear()
        } else {
            return false
        }
        return true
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
    return TrashList(models: models, hasSelection: .constant(false)).frame(width: 600, height: 420)
}
