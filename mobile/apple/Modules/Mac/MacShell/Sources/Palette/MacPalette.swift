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

    // MARK: - Init
    init(window: MacWindowModel, shell: MacShellModel) {
        _model = StateObject(wrappedValue: MacPaletteModel(window: window, shell: shell))
    }

    // MARK: - Body
    var body: some View {
        let sections = model.sections
        let rows = sections.flatMap(\.rows)
        VStack(spacing: 0) {
            field
            Rectangle().fill(MacColors.separator).frame(height: 1)
            if !typed.isEmpty { scopes }
            list(sections, rows: rows)
            Rectangle().fill(MacColors.separator).frame(height: 1)
            footer
        }
        .background { MacPanelKeys { key, modifiers in model.press(key, modifiers) } }
        .onChange(of: rows.count) { _, count in if model.cursor >= count { model.cursor = 0 } }
        .observing(model.store) { effect in model.open(MacDestination(effect)) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.palette)
    }
}

// MARK: - Subviews
private extension MacPalette {

    var typed: MacPaletteQuery { model.typed }

    var field: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").font(.system(size: 16)).foregroundStyle(.secondary)
            TextField(text: $model.query) { Text("search.prompt", bundle: .module) }
                .textFieldStyle(.plain)
                .font(.system(size: 17))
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
        .padding(.horizontal, 16)
        .frame(height: 52)
    }

    var scopes: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 4) {
                ForEach(MacPaletteModel.scopes, id: \.self) { scope in
                    let isSelected = model.store.state.scope == scope
                    Button { model.select(scope) } label: {
                        Text(verbatim: scope?.title ?? String(localized: "search.scope.all", bundle: .module))
                            .font(MacTypography.caption.weight(isSelected ? .semibold : .regular))
                            .foregroundStyle(isSelected ? AnyShapeStyle(.white) : AnyShapeStyle(.secondary))
                            .padding(.horizontal, 9)
                            .frame(height: 22)
                            .background(isSelected ? Theme.Colors.appAccent : .primary.opacity(0.06), in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                    .accessibilityIdentifier(MacShellIdentifiers.scopePrefix + (scope.map { "\($0)" } ?? "all"))
                }
            }
            .padding(.horizontal, 14)
        }
        .scrollIndicators(.never)
        .frame(height: 38)
    }

    func list(_ sections: [MacPaletteSection], rows: [MacPaletteRow]) -> some View {
        let selected = rows.indices.contains(model.cursor) ? rows[model.cursor].id : nil
        return ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(sections) { section in
                        heading(section)
                        ForEach(section.rows) { row in
                            line(row, isSelected: row.id == selected)
                                .id(row.id)
                                .onContinuousHover(coordinateSpace: .global) { hover(row, $0, rows: rows) }
                        }
                    }
                    status
                }
                .padding(.horizontal, 8)
                .padding(.bottom, 8)
            }
            .onChange(of: model.cursor) { _, cursor in
                if rows.indices.contains(cursor) { reader.scrollTo(cursor == 0 ? sections.first?.id : rows[cursor].id) }
            }
        }
        .frame(height: 400)
    }

    func heading(_ section: MacPaletteSection) -> some View {
        HStack {
            Text(verbatim: section.title)
            Spacer()
            if let count = section.count { Text(verbatim: count).fontWeight(.regular) }
        }
        .font(MacTypography.groupHeader)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 8)
        .padding(.top, 12)
        .padding(.bottom, 4)
        .id(section.id)
        .accessibilityAddTraits(.isHeader)
    }

    func line(_ row: MacPaletteRow, isSelected: Bool) -> some View {
        Button { model.choose(row, MacDisposition.requested) } label: {
            HStack(alignment: row.snippet == nil ? .center : .top, spacing: 10) {
                MacPageIconView(row.icon, size: 22)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(typed.emphasised(row.title)).font(MacTypography.body).lineLimit(1).layoutPriority(1)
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
                if let hint = row.hint { Text(verbatim: hint).font(MacTypography.caption).foregroundStyle(.tertiary) }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(minHeight: 34)
            .background(
                Color.primary.opacity(isSelected ? MacMetrics.Fill.selected : 0),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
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
        }
    }

    var footer: some View {
        HStack(spacing: 14) {
            key("↑↓", "search.hint.move")
            key("⏎", "search.hint.open")
            key("⌘⏎", "search.hint.newTab")
            if !typed.isEmpty { key("⇥", "search.hint.scope") }
            Spacer()
            key("esc", "search.hint.close")
        }
        .padding(.horizontal, 16)
        .frame(height: 32)
        .accessibilityHidden(true)
    }

    func key(_ keys: String, _ title: LocalizedStringKey) -> some View {
        HStack(spacing: 5) {
            Text(verbatim: keys).foregroundStyle(.secondary)
            Text(title, bundle: .module).foregroundStyle(.tertiary)
        }
        .font(MacTypography.caption)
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
