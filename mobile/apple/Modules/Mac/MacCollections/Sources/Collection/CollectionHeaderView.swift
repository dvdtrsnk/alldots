import CoreKit
import DesignSystem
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
            if !state.unavailableProjects.isEmpty {
                let names = state.unavailableProjects.formatted(.list(type: .and))
                Text("collection.unavailable \(names)", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier(MacCollectionsIdentifiers.unavailable)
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

    /// The quick filters as tabs; where they do not fit, one menu holds them all.
    @ViewBuilder var quickFilters: some View {
        if state.quickFilters.count > 1 {
            ViewThatFits(in: .horizontal) {
                quickFilterPicker.macSegments()
                quickFilterPicker.macSegments(.regular)
                Menu { quickFilterPicker.pickerStyle(.inline) } label: {
                    Text(verbatim: state.quickFilters.first { $0.key == state.selectedQuickFilter }?.label ?? "…")
                }
                .menuStyle(.button)
                .macButton(.second())
                .fixedSize()
            }
            .disabled(!state.search.isEmpty)
        }
    }

    var quickFilterPicker: some View {
        Picker(selection: Binding(
            get: { state.selectedQuickFilter },
            set: { key in
                if let key, key != state.selectedQuickFilter { page.send(.selectQuickFilter(key)) }
            }
        )) {
            ForEach(state.quickFilters) { chip in
                Text(verbatim: chip.label)
                    .accessibilityIdentifier(MacCollectionsIdentifiers.quickFilterPrefix + chip.key)
                    .tag(String?.some(chip.key))
            }
        } label: { Text("filter.quick", bundle: .module) }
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
            MacSearchField(text: $query, prompt: searchPrompt, onSubmit: leaveSearch)
                .focused($isSearchFocused)
                .holdsScreen(isSearchFocused)
                .macInitialFocus($isSearchFocused)
                .onEscape(isEnabled: isSearchFocused, endSearch)
                .onKeyPress(.downArrow) {
                    leaveSearch()
                    return .handled
                }
                .accessibilityIdentifier(MacCollectionsIdentifiers.searchField)
                .frame(width: 220)
                .padding(.trailing, 4)
        } else {
            Button { isSearching = true } label: { Image(systemName: "magnifyingglass") }
                .macHelp(Text("picker.search", bundle: .module))
                .accessibilityIdentifier(MacCollectionsIdentifiers.search)
        }
    }

    var searchPrompt: String {
        state.header?.searchPlaceholder ?? String(localized: "picker.search", bundle: .module)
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
            .macPopover(isPresented: $isChoosingColumns, width: 250) {
                ColumnsPanel(
                    columns: preferences.ordered(state.table?.columns ?? [], databaseKey: state.header?.key),
                    databaseKey: state.header?.key,
                    preferences: $preferences
                )
            }
    }

    @ViewBuilder var addButton: some View {
        if state.offersCreation(in: page.spaceId) || state.canUpload {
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
            .macPopover(isPresented: $isNaming, width: NewItemPanel.width) {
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
