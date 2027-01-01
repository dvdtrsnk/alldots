import CoreKit
import DesignSystem
import ItemMoves
import NoteEditor
import SwiftUI

/// The detail of one item of any database: its title, its properties with the origin of every value that comes from
/// another item, its page and the collections connected to it. A project has a layout of its own over the same data.
struct ItemScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: ItemViewModel
    private let memberPicker: MemberPickerBuilder
    /// Makes the model of the notes a project shows on its page.
    private let makeNote: @MainActor (NoteEditorSource) -> any NoteEditorScreenModel
    /// The database of the item when the opener knows it, so the bar can be drawn before the item is read.
    private let databaseKey: String?

    // MARK: - State
    @State private var hasAppeared = false
    /// Whether a project's settings are open. The screen owns it because the settings button is in its bar.
    @State private var isShowingSettings = false
    /// Whether the editor of the item's page is open.
    @State private var isEditingPage: Bool
    @State private var isShowingRowSheet = false
    /// Stays `true` until the sheet of the relation picker is gone: an alert shown over a closing sheet is dropped.
    @State private var isPickerOnScreen = false
    /// Set while a project's notes are edited or their blocks are selected: the bar then offers the check that ends it.
    @StateObject private var noteFocus = NoteEditorFocus()

    // MARK: - Init
    /// `isEditingPage` opens the screen with the editor of its page. Tests use it: on iOS they find no SwiftUI button
    /// to press.
    init(
        viewModel: @autoclosure @escaping () -> ItemViewModel,
        databaseKey: String? = nil,
        isEditingPage: Bool = false,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        memberPicker: @escaping MemberPickerBuilder = { _, _ in AnyView(EmptyView()) }
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.makeNote = makeNote
        self.memberPicker = memberPicker
        self.databaseKey = databaseKey
        _isEditingPage = State(initialValue: isEditingPage)
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(title)
            .inlineNavigationTitle()
            .trailingBarItems(barItems)
            .onChange(of: viewModel.state.header?.title) { _, title in
                if let title { CollectionTitleHints.rememberItem(id: viewModel.itemId, title: title) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(CollectionsIdentifiers.itemScreen)
            .environment(\.spaceControls, SpaceControls(viewModel.state))
            .environment(\.memberPicker, memberPicker)
            .observing(leavingWhen: viewModel.state.deleted) { await viewModel.observe() }
            .onAppear {
                viewModel.takeCurrentState()
                if hasAppeared { viewModel.send(.refresh) } else { hasAppeared = true }
            }
    }
}

// MARK: - Subviews
private extension ItemScreen {

    /// The title of the item, or the one it had in a list while its first read is still out.
    var title: String {
        viewModel.state.header?.title ?? CollectionTitleHints.itemTitle(id: viewModel.itemId) ?? ""
    }

    /// A project's bar is there from the first frame of the push, with the sharing and the settings buttons, which do
    /// nothing until the project is read; other items have none.
    var barItems: [BarItem] {
        let isProject = viewModel.state.header?.databaseKey == DatabaseKey.projects
            || (viewModel.state.phase == .loading && databaseKey == DatabaseKey.projects)
        guard isProject else { return [] }
        if noteFocus.isActive {
            return [noteFocus.doneBarItem()]
        }
        return [.button(
            id: CollectionsIdentifiers.projectShare,
            label: String(localized: "project.share", bundle: .module),
            systemImage: "person.2"
        ) {
            if viewModel.state.header != nil { viewModel.showProject(.sharing) }
        }, .button(
            id: CollectionsIdentifiers.projectSettings,
            label: String(localized: "project.settings", bundle: .module),
            systemImage: "slider.horizontal.3"
        ) { if viewModel.state.header != nil { isShowingSettings = true } }]
    }

    @ViewBuilder var content: some View {
        let state = viewModel.state
        switch state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(.failure(
                message: Text(FailureKind.message(for: state.failure)),
                retry: { viewModel.send(.retry) }
            ))
        case .content:
            if let header = state.header {
                loaded(state, header)
            }
        }
    }

    func markedPage(_ header: ItemHeader) -> MarkedPage {
        MarkedPage { [makeNote, noteRouter = viewModel.noteRouter] in
            AnyView(NoteEditorFactory.editor(
                variant: .light,
                makeModel: { makeNote(.page(itemId: header.itemId, titleEditable: false)) },
                router: noteRouter
            ).id(header.itemId))
        }
    }

    func loaded(_ state: ItemState, _ header: ItemHeader) -> some View {
        // A container that stays, not a `Group`, which passes its modifiers to the branch: the sheets hang on it.
        ZStack {
            if header.databaseKey == DatabaseKey.projects {
                ProjectContent(
                    state: state,
                    header: header,
                    send: viewModel.send,
                    show: viewModel.showProject,
                    makeNote: makeNote,
                    noteRouter: viewModel.noteRouter,
                    noteFocus: noteFocus,
                    isShowingSettings: $isShowingSettings
                )
            } else if DatabaseKey.isMedia(header.databaseKey) {
                MediaItemContent(state: state, header: header, isEditingPage: $isEditingPage, send: viewModel.send)
            } else {
                ItemContent(state: state, header: header, isEditingPage: $isEditingPage, send: viewModel.send)
            }
        }
        .environment(\.markedPage, state.changesMarked ? markedPage(header) : nil)
        // The bar with the changes lies over the bottom of the page.
        .safeAreaPadding(.bottom, state.changesMarked ? 90 : 0)
        .safeAreaInset(edge: .top, spacing: 0) {
            if let record = state.sharedRecord, !record.mine {
                SharedRecordLine(record: record)
            } else if SpaceControls(state).readOnly {
                ReadOnlyNotice()
            }
        }
        .refreshesInBackground { viewModel.send(.refresh) }
        .onPreferenceChange(RowSheetShownKey.self) { isShowingRowSheet = $0 }
        .holdsScreen(isShowingSheet)
        .tellsScreenWrites { [viewModel] in viewModel.isWriting }
        .itemMoveQuestion(
            state.move,
            isReady: !isShowingSheet,
            confirm: { viewModel.send(.confirmMove) },
            dismiss: { viewModel.send(.dismissMove) }
        )
        .sheet(isPresented: pickerBinding, onDismiss: { isPickerOnScreen = false }) {
            if let picker = state.picker { RelationPickerSheet(picker: picker, send: viewModel.send) }
        }
        // Not on the page's own row, which leaves the screen with its sheet when the marks come.
        .sheet(isPresented: $isEditingPage) {
            PageEditorSheet(page: state.page) { viewModel.send(.page($0)) }
        }
        .onChange(of: state.picker != nil) { _, isOpen in
            if isOpen { isPickerOnScreen = true }
        }
        .bringQuestion(
            state.bring,
            isReady: !isShowingSheet && !isPickerOnScreen && state.writeFailure == nil,
            confirm: { viewModel.send(.confirmBring) },
            onlyMe: { viewModel.send(.linkOnlyForMe) },
            cancel: { viewModel.send(.dismissBring) }
        )
        .recordTakeOutAlert(state.question, send: viewModel.send)
        .modifier(
            SharedRecordPreview(preview: state.preview, isShared: state.sharedRecord != nil) {
                viewModel.send(.preview(.close))
            }
        )
        .sheet(isPresented: previewBinding) {
            if let preview = state.preview {
                FilePreviewSheet(preview: preview, fields: state.fields, format: FieldFormat(), send: viewModel.send)
            }
        }
        .deletionAlert(state.deletion, title: header.title, names: relatedNames(state), send: viewModel.send)
        .alert(
            Text("item.writeFailed", bundle: .module),
            isPresented: Binding(
                get: { state.writeFailure != nil },
                set: { if !$0 { viewModel.send(.dismissWriteFailure) } }
            ),
            presenting: state.writeFailure
        ) { _ in
            Button { viewModel.send(.dismissWriteFailure) } label: { Text("item.writeFailed.ok", bundle: .module) }
        } message: { failure in
            Text(FailureKind.message(for: failure.kind))
        }
    }

    /// Whether a sheet of the screen is shown.
    var isShowingSheet: Bool {
        isShowingSettings || viewModel.state.picker != nil || viewModel.state.preview != nil || isEditingPage
            || isShowingRowSheet
    }

    var pickerBinding: Binding<Bool> {
        Binding(get: { viewModel.state.picker != nil }, set: { if !$0 { viewModel.send(.picker(.close)) } })
    }

    var previewBinding: Binding<Bool> {
        Binding(
            get: { Self.showsPreviewSheet(viewModel.state) },
            set: { if !$0 { viewModel.send(.preview(.close)) } }
        )
    }

    /// The names of the collections connected to the item by their canonical key, to word a deletion's impact.
    func relatedNames(_ state: ItemState) -> [String: String] {
        let named = state.related.compactMap { related in related.databaseKey.map { ($0, related.name) } }
        return Dictionary(named) { first, _ in first }
    }
}

// MARK: - Sheets
extension ItemScreen {

    /// The app's own preview sheet, which a shared health record uses only to say that the file could not be read.
    static func showsPreviewSheet(_ state: ItemState) -> Bool {
        guard let preview = state.preview else { return false }
        return state.sharedRecord == nil || preview.status == .error
    }
}

// MARK: - Content
/// The layout of every item that is not a project.
struct ItemContent: View {

    // MARK: - Dependencies
    let state: ItemState
    let header: ItemHeader
    @Binding var isEditingPage: Bool
    let send: (ItemAction) -> Void

    // MARK: - State
    @State private var titleDraft = ""
    @FocusState private var isEditingTitle: Bool
    @Environment(\.spaceControls)
    private var controls

    // MARK: - Body
    var body: some View {
        List {
            Section { titleRow }
            Section(header: Text("item.properties", bundle: .module)) {
                ForEach(state.fields) { field in
                    FieldRowView(field: field, fields: state.fields, format: FieldFormat(), send: send)
                }
            }
            AttributionSection(state: state)
            Section(header: Text("item.page", bundle: .module)) {
                PagePanel(
                    page: state.page,
                    placeholder: "item.page.placeholder",
                    isEditing: $isEditingPage,
                    send: send
                )
            }
            RelatedSection(related: state.related, send: send)
            ReturnedPagesSection(pages: state.returnedPages, send: send)
            RecordTakeOutSection(state: state, send: send)
            if controls.canEdit {
                Section {
                    Button(role: .destructive) { send(.deletion(.request)) } label: {
                        Text("item.delete", bundle: .module)
                    }
                    .listRowButton()
                    .foregroundStyle(Theme.Colors.destructive)
                    .accessibilityIdentifier(CollectionsIdentifiers.deleteButton)
                }
            }
        }
        .onAppear { titleDraft = header.title }
        .onChange(of: header.title) { _, title in titleDraft = title }
    }
}

// MARK: - Subviews
private extension ItemContent {

    var titleRow: some View {
        HStack(spacing: Theme.Spacing.medium) {
            CollectionBadge(
                title: header.title,
                tint: Color(hex: header.color) ?? Theme.Colors.accent,
                isRound: header.databaseKey == DatabaseKey.people,
                size: 52
            )
            VStack(alignment: .leading, spacing: 2) {
                TextField(text: $titleDraft) { Text("item.title.placeholder", bundle: .module) }
                    .font(.title2.weight(.semibold))
                    .focused($isEditingTitle)
                    .disabled(!controls.canEdit)
                    .onSubmit { isEditingTitle = false }
                    .sendsTitle($titleDraft, saved: header.title, isEditing: isEditingTitle) {
                        send(.edit(.rename($0)))
                    }
                    .accessibilityIdentifier(CollectionsIdentifiers.itemTitle)
                Text(header.databaseName).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            }
        }
    }
}

/// The collections connected to an item, each as a row with its number of items.
struct RelatedSection: View {

    // MARK: - Dependencies
    let related: [RelatedView]
    let send: (ItemAction) -> Void

    // MARK: - Body
    var body: some View {
        if !related.isEmpty {
            Section(header: Text("item.related", bundle: .module)) {
                ForEach(related) { collection in
                    Button {
                        let projectId = collection.projectMail?.projectId
                        send(.navigate(.openRelated(databaseId: collection.databaseId, projectId: projectId)))
                    } label: {
                        HStack {
                            Image(systemName: CollectionIcon.symbol(for: collection.icon))
                                .foregroundStyle(Color(hex: collection.color) ?? Theme.Colors.accent)
                                .frame(width: 26)
                            Text(verbatim: ProjectContent.title(of: collection))
                            Spacer()
                            Text("\(collection.count)").foregroundStyle(Theme.Colors.secondaryText).monospacedDigit()
                            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .listRowButton()
                    .foregroundStyle(.primary)
                    .accessibilityIdentifier(CollectionsIdentifiers.relatedPrefix + collection.databaseId)
                }
            }
        }
    }
}
