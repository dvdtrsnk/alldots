import CoreKit
import DesignSystem
import ItemMoves
import SwiftUI
import UniformTypeIdentifiers

/// One collection of any database: a list, gallery or board of its items with search, quick filters, order and a
/// filter sheet. A heading of the list collapses its rows when tapped, and where the list is sectioned by its
/// database's section property (a project's tags) a row is moved to another section by dragging it there. The whole of
/// Projects keeps those sections and nests its projects inside them, where a project is put under another by dragging
/// it there or by "Move under...". Projects, People, Companies, Events and Files are this screen over different
/// targets.
struct CollectionScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: CollectionViewModel
    private let target: CollectionTarget

    // MARK: - State
    @State var query = ""
    @State var isSearching = false
    @State var isClosingSearch = false
    @State var isKeyboardVisible = false
    @State private var keyboardLift: CGFloat = 0
    @FocusState var searchFocused: Bool
    /// Whether the search field held the keyboard when a result was opened, and takes it back on return.
    @State var returnsToSearchField = false
    @Environment(\.accessibilityReduceMotion)
    var reduceMotion
    @State private var isNaming = false
    @State private var isImporting = false
    /// A picked file whose bytes could not be read.
    @State private var isUnreadable = false
    @State private var hasAppeared = false
    /// The ids of the list's sections whose rows are hidden.
    @State private var collapsed: Set<String> = []
    /// The area whose sheet is open.
    @State private var editedArea: CollectionSection?

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> CollectionViewModel, target: CollectionTarget) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.target = target
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(title)
            .navigationSubtitle(subtitle)
            .environment(\.spaceControls, controls)
            // The bar belongs to the screen, not to its loaded content, so the title and the buttons are there from
            // the first frame of the push and the bar of the screen it comes from turns into them.
            .collectionSearchNavigationHidden(isSearching)
            .trailingBarItems(barItems(viewModel.state))
            .onChange(of: viewModel.state.header) { _, header in rememberTitle(header) }
            // Only the table says whose a shared health record is, so the list asks for it.
            .onChange(of: viewModel.state.header?.key, initial: true) { _, key in
                if key == DatabaseKey.healthRecords && viewModel.state.table == nil { viewModel.send(.table(.show)) }
            }
            .onChange(of: selectedQuickFilterLabel) { _, _ in rememberTitle(viewModel.state.header) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(CollectionsIdentifiers.collectionScreen)
            .observing(leavingWhen: viewModel.isClosing) { await viewModel.observe() }
            .onAppear(perform: refreshWhenReturning)
    }
}

// MARK: - Subviews
private extension CollectionScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading where !isSearching:
            StatusView(.loading)
        case .error:
            StatusView(.failure(
                message: Text(FailureKind.message(for: viewModel.state.failure)),
                retry: { viewModel.send(.retry) }
            ))
        case .loading, .content, .empty:
            loaded
        }
    }

    var loaded: some View {
        let state = viewModel.state
        let isDimmed = isSearching && query.isEmpty && !isClosingSearch
        return items(state)
            .readOnlyNotice(controls)
            .overlay {
                if isSearching && !query.isEmpty && state.phase == .empty {
                    ContentUnavailableView.search(text: query)
                }
            }
            .overlay {
                Color.black
                    .opacity(isDimmed ? Theme.Opacity.selectedFill : 0)
                    .ignoresSafeArea()
                    .allowsHitTesting(isDimmed)
                    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: isDimmed)
            }
            .safeAreaInset(edge: .bottom) {
                if isSearching {
                    CollectionSearchBar(
                        query: $query,
                        focus: $searchFocused,
                        isClosing: isClosingSearch,
                        placeholder: state.header?.searchPlaceholder ?? "",
                        submit: { viewModel.send(.search(query)) },
                        close: closeSearch
                    )
                    .padding(.bottom, keyboardLift)
                    .transition(.opacity)
                } else if (state.canCreate || state.canUpload) && controls.canEdit {
                    HStack {
                        Spacer()
                        addButton(state)
                    }
                    .padding(Theme.Spacing.medium)
                }
            }
            .ignoresSafeArea(.keyboard, edges: .bottom)
            .onCollectionKeyboardLift { lift, duration in
                withAnimation(reduceMotion ? nil : .timingCurve(0.17, 0.84, 0.44, 1, duration: duration)) {
                    keyboardLift = lift
                }
            }
            .onCollectionKeyboardVisibilityChange { visible in
                isKeyboardVisible = visible
                if !visible && isClosingSearch { finishClosingSearch() }
            }
            .onChange(of: query) { _, text in
                viewModel.send(.search(text))
            }
            .refreshesInBackground(every: nil) { viewModel.send(.refresh) }
            .sheet(isPresented: filterSheetBinding) {
                if let sheet = state.filterSheet {
                    FilterSheetView(sheet: sheet, hasActiveFilters: state.activeFilterCount > 0, send: viewModel.send)
                        .presentationDetents([.medium, .large])
                }
            }
            .sheet(item: $editedArea) { section in
                AreaEditSheet(section: section, send: viewModel.send)
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
            }
            .sheet(isPresented: $isNaming) {
                NewItemSheet(
                    databaseKey: state.header?.key,
                    databaseName: state.header?.name ?? "",
                    initialName: viewModel.refusedName
                ) { title in
                    viewModel.send(.write(.create(title: title)))
                }
            }
            .fileImporter(isPresented: $isImporting, allowedContentTypes: [.item], onCompletion: upload)
            .alert(
                Text("collection.writeFailed", bundle: .module),
                isPresented: writeFailureBinding,
                presenting: state.writeFailure ?? state.uploadFailure
            ) { _ in
                Button { viewModel.send(.dismissWriteFailure) } label: {
                    Text("collection.writeFailed.ok", bundle: .module)
                }
            } message: { failure in
                Text(FailureKind.message(for: failure.kind))
            }
            .projectTreeDialogs(state.tree, send: viewModel.send)
            .holdsScreen(isNaming || editedArea != nil || state.filterSheet != nil || searchFocused)
            .itemMoveQuestion(
                state.move,
                isReady: !isShowingSheet,
                confirm: { viewModel.send(.confirmMove) },
                dismiss: { viewModel.send(.dismissMove) }
            )
            .bringQuestion(
                state.bring,
                isReady: !isShowingSheet && state.writeFailure == nil && state.uploadFailure == nil,
                confirm: { viewModel.send(.confirmBring) },
                onlyMe: { viewModel.send(.linkOnlyForMe) },
                cancel: { viewModel.send(.dismissBring) }
            )
            .alert(Text("collection.writeFailed", bundle: .module), isPresented: $isUnreadable) {
                Button(role: .cancel) {} label: { Text("collection.writeFailed.ok", bundle: .module) }
            } message: {
                Text(FailureKind.message(for: nil))
            }
    }

    @ViewBuilder
    func items(_ state: CollectionState) -> some View {
        let appearance = appearance(state)
        if state.phase == .empty && state.sections.allSatisfy({ $0.rows.isEmpty }) && state.layout != .board
            && state.unavailableProjects.isEmpty && !isSearching {
            StatusView(.empty(message: Text("collection.empty", bundle: .module), systemImage: "tray"))
        } else {
            switch state.layout {
            case .list: list(state, appearance)
            case .gallery:
                CollectionGalleryView(
                    sections: state.sections,
                    appearance: appearance,
                    hasMore: state.hasMore,
                    unavailableProjects: state.unavailableProjects,
                    open: open,
                    send: viewModel.send
                )
            case .board:
                CollectionBoardView(
                    sections: state.sections,
                    appearance: appearance,
                    hasMore: state.hasMore,
                    unavailableProjects: state.unavailableProjects,
                    open: open,
                    send: viewModel.send
                )
            }
        }
    }

    @ViewBuilder
    func list(_ state: CollectionState, _ appearance: CollectionAppearance) -> some View {
        if state.sectionsMovable {
            CollectionSectionedListView(
                sections: state.sections,
                appearance: appearance,
                hasMore: state.hasMore,
                unavailableProjects: state.unavailableProjects,
                collapsed: $collapsed,
                open: open,
                edit: { editedArea = $0 },
                send: viewModel.send
            )
        } else {
            systemList(state, appearance)
        }
    }

    func systemList(_ state: CollectionState, _ appearance: CollectionAppearance) -> some View {
        List {
            ForEach(state.sections) { section in
                if section.kind == .none {
                    Section { rows(of: section, state, appearance) }
                } else {
                    Section(isExpanded: expansion(of: section)) {
                        rows(of: section, state, appearance)
                    } header: {
                        header(of: section, appearance)
                    }
                }
            }
            if state.hasMore {
                Color.clear.frame(height: 1)
                    .frame(maxWidth: .infinity)
                    .onAppear { viewModel.send(.loadMore) }
                    .accessibilityIdentifier(CollectionsIdentifiers.loadMore)
            }
            if !state.unavailableProjects.isEmpty {
                Section { UnavailableProjectsRow(names: state.unavailableProjects) }
            }
        }
    }

    /// The rows of `section`; a row shows its status unless the sections are the statuses themselves.
    func rows(
        of section: CollectionSection,
        _ state: CollectionState,
        _ appearance: CollectionAppearance
    ) -> some View {
        ForEach(section.rows) { row in
            CollectionRowView(row: row, appearance: appearance, showsStatus: state.selectedSort != .group) { open(row) }
        }
    }

    /// The heading of `section`, which shows or hides its rows when tapped.
    func header(of section: CollectionSection, _ appearance: CollectionAppearance) -> some View {
        CollectionSectionHeading(
            section: section,
            format: appearance.format,
            isExpanded: !collapsed.contains(section.id)
        ) { toggle(section) }
    }

    func barItems(_ state: CollectionState) -> [BarItem] {
        var items: [BarItem] = []
        if state.phase != .error {
            items.append(CollectionFilterMenu.item(state: state, send: viewModel.send))
        }
        items.append(.menu(
            id: CollectionsIdentifiers.layoutMenu,
            label: String(localized: "collection.options", bundle: .module),
            systemImage: layoutSymbol(state.layout),
            entries: optionEntries(state, send: viewModel.send)
        ))
        items.append(.button(
            id: CollectionsIdentifiers.searchButton,
            label: String(localized: "picker.search", bundle: .module),
            systemImage: "magnifyingglass"
        ) { openSearch() })
        return items
    }

    @ViewBuilder
    func addButton(_ state: CollectionState) -> some View {
        Button {
            if state.canUpload { isImporting = true } else { isNaming = true }
        } label: {
            Image(systemName: "plus")
                .font(.title.weight(.light))
                .foregroundStyle(.white)
                .frame(width: Theme.Layout.buttonHeight, height: Theme.Layout.buttonHeight)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.tint(Theme.Colors.appAccent).interactive(), in: .circle)
        .disabled(state.creating)
        .accessibilityLabel(Text(state.canUpload ? "collection.upload" : "collection.new", bundle: .module))
        .accessibilityIdentifier(CollectionsIdentifiers.addButton)
    }
}

// MARK: - Actions
private extension CollectionScreen {

    var controls: SpaceControls { SpaceControls(viewModel.state) }

    /// Whether a sheet of the screen is shown.
    var isShowingSheet: Bool {
        let state = viewModel.state
        return isNaming || isImporting || editedArea != nil || state.filterSheet != nil || state.tree?.picker != nil
    }

    func expansion(of section: CollectionSection) -> Binding<Bool> {
        Binding(
            get: { !collapsed.contains(section.id) },
            set: { isExpanded in
                if isExpanded { collapsed.remove(section.id) } else { collapsed.insert(section.id) }
            }
        )
    }

    func toggle(_ section: CollectionSection) {
        withAnimation {
            if collapsed.contains(section.id) { collapsed.remove(section.id) } else { collapsed.insert(section.id) }
        }
    }

    func appearance(_ state: CollectionState) -> CollectionAppearance {
        CollectionAppearance(
            databaseKey: state.header?.key,
            color: state.header?.color,
            sharedRecords: state.table?.sharedRecords ?? [:]
        )
    }

    func open(_ row: CollectionRow) {
        CollectionTitleHints.rememberItem(id: row.id, title: row.title)
        returnsToSearchField = searchFocused
        viewModel.send(.openItem(id: row.id))
    }

    /// The screen shows the collection as it is now when it comes back from an item, which may have changed it.
    func refreshWhenReturning() {
        viewModel.takeCurrentState()
        if hasAppeared { viewModel.send(.refresh) } else { hasAppeared = true }
        returnToSearchField()
    }

    func upload(_ result: Result<URL, Error>) {
        guard case .success(let url) = result else { return }
        Task {
            do {
                let picked = try await Task.detached { try UploadFile.read(url) }.value
                viewModel.send(
                    .write(.upload(filename: picked.filename, mimeType: picked.mimeType, base64: picked.base64))
                )
            } catch {
                isUnreadable = true
            }
        }
    }

    /// The quick filter the collection is narrowed by, shown under the title.
    var selectedQuickFilterLabel: String {
        viewModel.state.quickFilters.first { $0.key == viewModel.state.selectedQuickFilter }?.label ?? ""
    }

    /// The name of the collection, or the one it had when it was last seen while its first read is still out.
    var title: String {
        viewModel.state.header?.name ?? CollectionTitleHints.title(for: target) ?? ""
    }

    var subtitle: String {
        viewModel.state.header == nil ? CollectionTitleHints.subtitle(for: target) ?? "" : selectedQuickFilterLabel
    }

    func rememberTitle(_ header: CollectionHeader?) {
        guard let header else { return }
        CollectionTitleHints.remember(
            title: header.name,
            subtitle: selectedQuickFilterLabel,
            keys: [header.key, header.databaseId]
        )
    }

    var filterSheetBinding: Binding<Bool> {
        Binding(
            get: { viewModel.state.filterSheet != nil },
            set: { if !$0 { viewModel.send(.filter(.close)) } }
        )
    }

    var writeFailureBinding: Binding<Bool> {
        Binding(
            get: { (viewModel.state.writeFailure ?? viewModel.state.uploadFailure) != nil },
            set: { if !$0 { viewModel.send(.dismissWriteFailure) } }
        )
    }
}
