import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The search of the app and its commands in one panel. Before anything is typed it offers the pages visited lately,
/// the recent searches and the commands; then the pages, the commands and everything the server finds, grouped by
/// kind. The arrows move, Return opens, ⌘Return opens in a new tab and Tab goes through the kinds.
struct MacPalette: View {

    // MARK: - Dependencies
    @StateObject private var model: MacPaletteModel

    // MARK: - State
    /// Where the pointer last was: rows that scroll under a resting pointer do not take the selection.
    @State private var pointer = CGPoint.zero
    @FocusState private var isFocused: Bool
    @Environment(\.colorSchemeContrast)
    private var contrast

    // MARK: - Init
    /// - Parameter query: The text the field starts with.
    init(window: MacWindowModel, shell: MacShellModel, query: String = "") {
        _model = StateObject(wrappedValue: {
            let model = MacPaletteModel(window: window, shell: shell)
            model.query = query
            return model
        }())
    }

    // MARK: - Body
    var body: some View {
        let sections = model.sections
        let rows = sections.flatMap(\.rows)
        VStack(spacing: 0) {
            field
            if !typed.isEmpty { scopes }
            list(sections, rows: rows)
        }
        .background { MacPanelKeys { key, modifiers in model.press(key, modifiers) } }
        .onChange(of: rows.count) { _, count in if model.cursor >= count { model.cursor = 0 } }
        .observing(model.store) { effect in
            model.open(MacDestination(effect, projectOfSpace: model.project(ofSpace:)))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.palette)
    }
}

// MARK: - Subviews
private extension MacPalette {

    var typed: MacPaletteQuery { model.typed }

    /// Whether the answer to what is typed is still to come, also before the search has begun.
    var isWaiting: Bool {
        switch model.store.state.phase {
        case .searching: true
        case .recents: !typed.isEmpty
        case .results, .empty, .failure: false
        }
    }

    var field: some View {
        HStack(spacing: MacPanelMetrics.rowPadding) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: MacPanelMetrics.iconSize)
                .accessibilityHidden(true)
            TextField(text: $model.query) { Text("search.prompt", bundle: .module) }
                .textFieldStyle(.plain)
                .font(MacTypography.paletteField)
                .focused($isFocused)
                .macInitialFocus($isFocused)
                .accessibilityIdentifier(MacShellIdentifiers.paletteField)
            if model.store.state.phase == .searching { ProgressView().controlSize(.small) }
            if !model.query.isEmpty {
                Button { model.query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary) }
                    .buttonStyle(.plain)
                    .macHelp(Text("search.clear", bundle: .module))
            }
        }
        .padding(.horizontal, MacPanelMetrics.margin)
        .frame(height: MacPanelMetrics.fieldHeight)
    }

    var scopes: some View {
        let selected = model.store.state.scope
        return ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack(spacing: 2) {
                    ForEach(MacPaletteModel.scopes, id: \.self) { scope in
                        Toggle(isOn: Binding(get: { selected == scope }, set: { _ in model.select(scope) })) {
                            Text(verbatim: scope?.title ?? String(localized: "search.scope.all", bundle: .module))
                        }
                        .accessibilityIdentifier(MacShellIdentifiers.scopePrefix + (scope.map { "\($0)" } ?? "all"))
                        .id(scope)
                    }
                }
                .toggleStyle(.button)
                .macButton(.quiet)
                // The names then line up with the icons and headings of the rows: 8 beside a name are its own, and the
                // shape reaches 4 further.
                .padding(.horizontal, MacPanelMetrics.rowInset + 4)
            }
            .onChange(of: selected) { _, scope in reader.scrollTo(scope) }
        }
        .scrollIndicators(.never)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, MacMetrics.Spacing.tiny)
    }

    func list(_ sections: [MacPaletteSection], rows: [MacPaletteRow]) -> some View {
        let selected = rows.indices.contains(model.cursor) ? rows[model.cursor].id : nil
        return ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(sections) { section in
                        heading(section)
                            .padding(.top, section.id == sections.first?.id ? 0 : MacMetrics.Spacing.medium)
                        ForEach(section.rows) { row in
                            line(row, isSelected: row.id == selected)
                                .id(row.id)
                                .onContinuousHover(coordinateSpace: .global) { hover(row, $0, rows: rows) }
                        }
                    }
                    status
                }
                .padding(.horizontal, MacPanelMetrics.rowInset)
            }
            .onChange(of: model.cursor) { _, cursor in
                if rows.indices.contains(cursor) { reader.scrollTo(cursor == 0 ? sections.first?.id : rows[cursor].id) }
            }
        }
        .macPanelList(maximum: 456, endRoom: 64, isWaiting: isWaiting)
        .overlay(alignment: .bottom) { actions(isEnabled: !rows.isEmpty) }
    }

    func heading(_ section: MacPaletteSection) -> some View {
        HStack {
            Text(verbatim: section.title)
            Spacer()
            if let count = section.count { Text(verbatim: count).fontWeight(.regular) }
        }
        .font(MacTypography.groupHeader)
        .foregroundStyle(.secondary)
        .padding(.horizontal, MacPanelMetrics.rowPadding)
        .padding(.vertical, 6)
        .id(section.id)
        .accessibilityAddTraits(.isHeader)
    }

    func line(_ row: MacPaletteRow, isSelected: Bool) -> some View {
        Button { model.choose(row, MacDisposition.requested) } label: {
            HStack(alignment: row.snippet == nil ? .center : .top, spacing: MacPanelMetrics.rowPadding) {
                MacPanelIcon(icon: row.icon)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: MacMetrics.Spacing.small) {
                        Text(typed.emphasised(row.title))
                            .font(MacTypography.paletteRow).lineLimit(1).layoutPriority(1)
                        if row.isShared { SharedProjectMark().fixedSize().layoutPriority(1) }
                        if let subtitle = row.subtitle {
                            Text(verbatim: subtitle)
                                .font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                    if let snippet = row.snippet {
                        Text(typed.emphasised(snippet))
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 0)
                if let hint = row.hint { Text(verbatim: hint).font(MacTypography.caption).foregroundStyle(.secondary) }
            }
            .padding(.horizontal, MacPanelMetrics.rowPadding)
            .padding(.vertical, 7)
            .frame(minHeight: MacMetrics.paletteRowHeight)
            .background(
                Color.primary.opacity(isSelected ? MacMetrics.Fill.selected : 0),
                in: .rect(cornerRadius: MacPanelMetrics.rowRadius)
            )
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacShellIdentifiers.paletteRowPrefix + row.id)
    }

    @ViewBuilder var status: some View {
        if !typed.isEmpty {
            switch model.store.state.phase {
            case .empty:
                MacStatusView(.empty(title: Text("search.empty", bundle: .module), symbol: "magnifyingglass"))
                    .frame(height: 220)
            case .failure(let failure):
                MacStatusView(.failure(failure) { model.store.send(.retry) }).frame(height: 220)
            case .recents, .searching, .results: EmptyView()
            }
            let unavailable = model.store.state.unavailableSpaces
            if !unavailable.isEmpty {
                Text("search.unavailable \(unavailable.formatted(.list(type: .and)))", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, MacPanelMetrics.rowPadding)
                    .padding(.vertical, 6)
                    .accessibilityIdentifier(MacShellIdentifiers.paletteUnavailable)
            }
        }
    }
}

// MARK: - Actions
private extension MacPalette {

    /// What the keys do, over the end of the list. Opening is also a button; the rest are hints.
    func actions(isEnabled: Bool) -> some View {
        HStack(spacing: MacMetrics.Spacing.medium) {
            Group {
                hint("↑↓", "search.hint.move")
                if !typed.isEmpty { hint("⇥", "search.hint.scope") }
                hint("esc", "search.hint.close")
            }
            .accessibilityHidden(true)
            Spacer()
            HStack(spacing: 2) {
                action("⏎", "search.hint.open", isMain: true)
                Rectangle().fill(Color.primary.opacity(0.12)).frame(width: 1, height: 16)
                action("⌘⏎", "search.hint.newTab", modifiers: .command)
            }
            .disabled(!isEnabled)
            .padding(.horizontal, MacMetrics.Spacing.tiny)
            .frame(height: 36)
            .background(MacColors.actionBar, in: .capsule)
            .overlay {
                Capsule()
                    .strokeBorder(Color.primary.opacity(contrast == .increased ? 0.4 : 0.12))
                    .allowsHitTesting(false)
            }
        }
        .padding(.leading, MacPanelMetrics.margin)
        .padding(.trailing, 10)
        .padding(.vertical, 10)
        // The rows go on beneath, where they cannot be seen, and must not take the clicks.
        .contentShape(.rect)
        .onTapGesture {}
    }

    func action(
        _ key: String,
        _ title: LocalizedStringKey,
        modifiers: NSEvent.ModifierFlags = [],
        isMain: Bool = false
    ) -> some View {
        Button { model.press(.submit, modifiers) } label: {
            HStack(spacing: 6) {
                Text(title, bundle: .module)
                    .font(isMain ? MacTypography.bodyStrong : MacTypography.body)
                    .foregroundStyle(isMain ? .primary : .secondary)
                MacKeyCap(key).accessibilityHidden(true)
            }
            .padding(.leading, 10)
            .padding(.trailing, 6)
            .frame(height: Self.actionHeight)
            .macRow(radius: Self.actionHeight / 2)
        }
        .buttonStyle(.plain)
        .focusable(false)
    }

    static var actionHeight: CGFloat { 28 }

    func hint(_ key: String, _ title: LocalizedStringKey) -> some View {
        HStack(spacing: 6) {
            MacKeyCap(key)
            Text(title, bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
        }
    }
}

// MARK: - Pointer
private extension MacPalette {

    func hover(_ row: MacPaletteRow, _ phase: HoverPhase, rows: [MacPaletteRow]) {
        guard case .active(let point) = phase, point != pointer else { return }
        let isFirst = pointer == .zero
        pointer = point
        if !isFirst, let index = rows.firstIndex(where: { $0.id == row.id }) { model.cursor = index }
    }
}

// MARK: - Preview
#Preview("Search with a shared project and one that could not be searched") {
    let models = ScriptedScreenModelFactory()
    models.search = {
        ScriptedSearchScreenModel(state: SearchState(
            phase: .results,
            groups: [SearchGroup(type: .project, total: 2, results: [
                SearchResult(
                    key: "c", itemId: "c", threadId: nil, databaseKey: "projects", title: "Cottage", subtitle: [],
                    snippet: nil, journalType: nil, journalPeriod: nil, spaceId: "s", spaceName: "Cottage",
                    isShared: true
                ),
                SearchResult(
                    key: "r", itemId: "r", threadId: nil, databaseKey: "projects", title: "Roof", subtitle: [],
                    snippet: nil, journalType: nil, journalPeriod: nil, spaceId: "s", spaceName: "Cottage"
                )
            ])],
            unavailableSpaces: ["Garden"]
        ))
    }
    let defaults = UserDefaults(suiteName: "MacPalettePreview") ?? .standard
    let shell = MacShellModel(
        pages: MacPageFactory(models: models, areas: []),
        preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
    )
    return MacPalette(window: MacWindowModel(shell: shell, destination: .inbox), shell: shell, query: "co")
        .frame(width: 640, height: 420)
}
