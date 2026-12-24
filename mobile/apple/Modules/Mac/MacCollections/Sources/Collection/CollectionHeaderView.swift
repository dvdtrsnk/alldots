import CoreKit
import MacKit
import SwiftUI

/// The head of a collection: its icon and name, then its quick filters as the views of a Notion database, and at the
/// trailing edge how it is laid out, ordered, narrowed and searched, and the button that adds to it.
struct CollectionHeaderView: View {

    // MARK: - Dependencies
    let state: CollectionState
    let title: String
    let icon: MacPageIcon?
    @Binding var preferences: TableColumnPreferences
    @Binding var isSearching: Bool
    @Binding var isNaming: Bool
    @Binding var isImporting: Bool
    @ObservedObject var uploads: UploadQueue
    let page: CollectionPageActions
    /// Puts the keyboard on the first item, where ↓ and Return lead from the search field.
    let enterItems: () -> Void

    // MARK: - State
    @State private var query = ""
    @State private var isChoosingColumns = false
    @FocusState private var isSearchFocused: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                if let icon { MacPageIconView(icon, size: 28) }
                Text(verbatim: title).font(MacTypography.pageTitle).lineLimit(1).accessibilityAddTraits(.isHeader)
                if state.refreshing { ProgressView().controlSize(.mini).padding(.leading, 4) }
            }
            HStack(spacing: 4) {
                quickFilters
                Spacer(minLength: 12)
                uploadProgress
                controls
            }
        }
        .padding(.horizontal, CollectionMetrics.margin)
        .padding(.top, 14)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onAppear { query = state.search }
        .onChange(of: isSearching) { _, isSearching in if isSearching { isSearchFocused = true } }
        // The search is over for ⌘F once the field has lost the keyboard; what was found stays.
        .onChange(of: isSearchFocused) { _, isFocused in if !isFocused { isSearching = false } }
        .task(id: query) {
            guard query.trimmingCharacters(in: .whitespaces) != state.search else { return }
            guard (try? await Task.sleep(for: .milliseconds(180))) != nil else { return }
            page.send(.search(query))
        }
    }
}

// MARK: - Subviews
private extension CollectionHeaderView {

    /// The quick filters as tabs; those that do not fit go into a menu.
    @ViewBuilder var quickFilters: some View {
        if state.quickFilters.count > 1 {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 2) { ForEach(state.quickFilters) { quickFilter($0) } }.fixedSize()
                Menu {
                    ForEach(state.quickFilters) { chip in
                        Button { page.send(.selectQuickFilter(chip.key)) } label: {
                            if chip.key == state.selectedQuickFilter {
                                Label { Text(verbatim: chip.label) } icon: { Image(systemName: "checkmark") }
                            } else {
                                Text(verbatim: chip.label)
                            }
                        }
                    }
                } label: {
                    // The system's menu button puts an image before the text, so the arrow is part of the text.
                    let name = state.quickFilters.first { $0.key == state.selectedQuickFilter }?.label ?? "…"
                    let arrow = Text(Image(systemName: "chevron.down")).font(.system(size: 9, weight: .bold))
                    Text(verbatim: name + " ").foregroundStyle(.primary) + arrow
                }
                .menuStyle(.button)
                .macButton(.quiet)
                .menuIndicator(.hidden)
                .fixedSize()
            }
            .opacity(state.search.isEmpty ? 1 : 0.4)
            .disabled(!state.search.isEmpty)
        }
    }

    func quickFilter(_ chip: QuickFilterChip) -> some View {
        let isSelected = chip.key == state.selectedQuickFilter
        return Button { if !isSelected { page.send(.selectQuickFilter(chip.key)) } } label: {
            Text(verbatim: chip.label)
                .font(isSelected ? MacTypography.bodyStrong : MacTypography.body)
                .foregroundStyle(isSelected ? .primary : .secondary)
                .padding(.horizontal, 9)
                .frame(height: 26)
                .macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacCollectionsIdentifiers.quickFilterPrefix + chip.key)
    }

    @ViewBuilder var uploadProgress: some View {
        if let progress = uploads.progress {
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text(verbatim: String(
                    format: String(localized: "collection.uploading", bundle: .module),
                    locale: .current,
                    max(progress.current, 1),
                    progress.total
                ))
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
            }
            .padding(.trailing, 8)
        }
    }

    var controls: some View {
        HStack(spacing: 1) {
            search
            if state.layouts.count > 1 { layoutMenu }
            CollectionFilterButton(state: state, send: page.send)
            if !state.sorts.isEmpty { sortMenu }
            if state.layout == .list, state.table != nil { columnsButton }
            addButton
        }
        .macButton(.icon)
    }

    @ViewBuilder var search: some View {
        if isSearching || !query.isEmpty || !state.search.isEmpty {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                TextField(text: $query, prompt: searchPrompt) { searchPrompt }
                    .textFieldStyle(.plain)
                    .font(MacTypography.body)
                    .focused($isSearchFocused)
                    .macInitialFocus($isSearchFocused)
                    .onEscape(isEnabled: isSearchFocused, endSearch)
                    .onSubmit(leaveSearch)
                    .onKeyPress(.downArrow) {
                        leaveSearch()
                        return .handled
                    }
                    .accessibilityIdentifier(MacCollectionsIdentifiers.searchField)
                Button(action: endSearch) {
                    Image(systemName: "xmark.circle.fill").font(.system(size: 11.5)).foregroundStyle(.tertiary)
                }
                .buttonStyle(.plain)
                .macHelp(Text("search.close", bundle: .module))
            }
            .padding(.horizontal, 8)
            .frame(width: 220, height: 26)
            .background(Color.primary.opacity(0.05), in: .rect(cornerRadius: MacMetrics.Radius.small))
            .padding(.trailing, 4)
        } else {
            Button { isSearching = true } label: { Image(systemName: "magnifyingglass") }
                .macHelp(Text("picker.search", bundle: .module))
                .accessibilityIdentifier(MacCollectionsIdentifiers.search)
        }
    }

    var searchPrompt: Text {
        state.header?.searchPlaceholder.map { Text(verbatim: $0) } ?? Text("picker.search", bundle: .module)
    }

    func leaveSearch() {
        isSearchFocused = false
        enterItems()
    }

    func endSearch() {
        query = ""
        isSearchFocused = false
        isSearching = false
        if !state.search.isEmpty { page.send(.search("")) }
    }

    var layoutMenu: some View {
        Menu {
            Picker(selection: Binding(get: { state.layout }, set: { page.send(.selectLayout($0)) })) {
                ForEach(state.layouts, id: \.self) { layout in
                    Label { Text(verbatim: layout.name) } icon: { Image(systemName: layout.symbol) }.tag(layout)
                }
            } label: { Text("collection.layout", bundle: .module) }
                .pickerStyle(.inline)
        } label: { Image(systemName: state.layout.symbol) }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .fixedSize()
            .macHelp(Text("collection.layout", bundle: .module))
            .accessibilityIdentifier(MacCollectionsIdentifiers.layoutMenu)
    }

    /// The collection's own orders, which also group the rows. Choosing the active one turns it around.
    var sortMenu: some View {
        Menu {
            Section {
                ForEach(state.sorts) { sort in
                    Button { page.send(.selectSort(sort.axis)) } label: {
                        if state.selectedSort == sort.axis {
                            Label { Text(verbatim: sort.name) } icon: {
                                Image(systemName: state.descending ? "arrow.down" : "arrow.up")
                            }
                        } else {
                            Text(verbatim: sort.name)
                        }
                    }
                }
            } header: { Text("collection.sort", bundle: .module) }
        } label: { Image(systemName: "arrow.up.arrow.down") }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .fixedSize()
            .macHelp(Text("collection.sort", bundle: .module))
            .accessibilityIdentifier(MacCollectionsIdentifiers.sortMenu)
    }

    var columnsButton: some View {
        Button { isChoosingColumns = true } label: { Image(systemName: "slider.horizontal.3") }
            .macHelp(Text("table.columns", bundle: .module))
            .accessibilityIdentifier(MacCollectionsIdentifiers.columnsButton)
            .popover(isPresented: $isChoosingColumns, arrowEdge: .bottom) {
                ColumnsPanel(
                    columns: preferences.ordered(state.table?.columns ?? [], databaseKey: state.header?.key),
                    databaseKey: state.header?.key,
                    preferences: $preferences
                )
            }
    }

    @ViewBuilder var addButton: some View {
        if state.canCreate || state.canUpload {
            Button { if state.canUpload { isImporting = true } else { isNaming = true } } label: {
                Label {
                    Text(state.canUpload ? "collection.upload.short" : "collection.new.short", bundle: .module)
                } icon: { Image(systemName: "plus").font(.system(size: 11, weight: .bold)) }
                    .labelStyle(.titleAndIcon)
            }
            .macButton(.primary)
            .fixedSize()
            .padding(.leading, 8)
            .accessibilityIdentifier(MacCollectionsIdentifiers.add)
            .popover(isPresented: $isNaming, arrowEdge: .bottom) {
                NewItemPanel(
                    name: page.refusedTitle(.page),
                    databaseKey: state.header?.key,
                    databaseName: title,
                    isCreating: state.creating
                ) { name in
                    isNaming = false
                    page.create(name, .page)
                }
            }
        }
    }
}

/// Which columns the table shows, in their order, each with a switch.
private struct ColumnsPanel: View {

    // MARK: - Dependencies
    let columns: [CollectionColumn]
    let databaseKey: String?
    @Binding var preferences: TableColumnPreferences

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("table.columns", bundle: .module)
                .font(MacTypography.groupHeader)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 12)
                .padding(.top, 10)
                .padding(.bottom, 4)
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(columns) { column in
                        HStack(spacing: 8) {
                            Image(systemName: column.kind.symbol).foregroundStyle(.tertiary).frame(width: 16)
                            Text(verbatim: column.name).lineLimit(1)
                            Spacer(minLength: 8)
                            Toggle(isOn: isShown(column)) { Text(verbatim: column.name) }
                                .labelsHidden()
                                .toggleStyle(.switch)
                                .controlSize(.mini)
                                .accessibilityIdentifier(MacCollectionsIdentifiers.columnTogglePrefix + column.id)
                        }
                        .padding(.horizontal, 12)
                        .frame(height: 28)
                    }
                }
            }
            .frame(maxHeight: 360)
            .fixedSize(horizontal: false, vertical: true)
            Divider().padding(.top, 4)
            Button { preferences = TableColumnPreferences() } label: { Text("table.columns.reset", bundle: .module) }
                .macButton(.quiet)
                .padding(6)
        }
        .font(MacTypography.body)
        .frame(width: 250)
        .popoverContent()
    }

    private func isShown(_ column: CollectionColumn) -> Binding<Bool> {
        Binding(
            get: { preferences.isShown(column, databaseKey: databaseKey) },
            set: { preferences.shown[column.propertyKey] = $0 }
        )
    }
}

// MARK: - Layouts
extension CollectionLayout {

    var name: String {
        switch self {
        case .list: String(localized: "collection.layout.table", bundle: .module)
        case .gallery: String(localized: "collection.layout.gallery", bundle: .module)
        case .board: String(localized: "collection.layout.board", bundle: .module)
        }
    }

    var symbol: String {
        switch self {
        case .list: "tablecells"
        case .gallery: "square.grid.2x2"
        case .board: "rectangle.split.3x1"
        }
    }
}
