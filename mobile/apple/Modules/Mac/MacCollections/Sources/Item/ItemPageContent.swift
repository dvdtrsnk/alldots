import CoreKit
import DesignSystem
import MacKit
import MacNotes
import SwiftUI

/// What the page of an item shows from top to bottom.
struct ItemPageContent: View {

    // MARK: - Dependencies
    let state: ItemState
    let header: ItemHeader
    @ObservedObject var store: ItemStore
    let edits: ItemEditQueue
    let isNarrow: Bool
    let commit: (ItemAction.Edit) -> Void
    let openRelated: (RelatedView) -> Void
    let openAgent: () -> Void
    @Environment(\.screenModels)
    private var models

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if DatabaseKey.isMedia(header.databaseKey) {
                MediaHead(state: state, header: header, isNarrow: isNarrow, commit: commit)
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    if let photo {
                        ItemPictureView(picture: photo) { Color.primary.opacity(0.05) }
                            .frame(height: isNarrow ? 190 : 280)
                            .clipShape(.rect(cornerRadius: MacMetrics.Radius.medium))
                            .accessibilityIdentifier(MacCollectionsIdentifiers.itemPhoto)
                    } else {
                        mark
                    }
                    ItemTitleField(title: header.title, size: isNarrow ? 22 : 28, commit: commit)
                }
            }
            if header.databaseKey == DatabaseKey.files { FilePanel(store: store) }
            PropertyList(
                fields: PropertyLayout(state.fields, databaseKey: header.databaseKey),
                all: state.fields,
                store: store,
                edits: edits,
                isNarrow: isNarrow,
                commit: commit
            )
            if let project = state.project {
                SubprojectsSection(projectId: header.itemId, project: project) { store.send(.project($0)) }
            }
            if !related.isEmpty {
                RelatedCollections(
                    related: related,
                    uncounted: state.project == nil ? nil : DatabaseKey.tasks,
                    openAgent: state.project == nil ? nil : openAgent,
                    open: openRelated
                )
            }
            Divider()
            notes
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Subviews
private extension ItemPageContent {

    @ViewBuilder var mark: some View {
        if header.databaseKey == DatabaseKey.projects {
            MacPageIconView(.project(color: state.project?.color), size: isNarrow ? 34 : 44)
        } else {
            ItemBadge(
                title: header.title,
                tint: Color(macHex: header.color) ?? Theme.Colors.appAccent,
                isRound: DatabaseKey.isRound(header.databaseKey),
                label: fileType,
                size: isNarrow ? 36 : 46
            )
        }
    }

    /// The photo of an item that has one, such as a recipe, in place of its mark.
    var photo: ItemPicture? {
        guard header.databaseKey != DatabaseKey.files else { return nil }
        return ItemPicture(itemId: header.itemId) { key in
            state.fields.first { $0.propertyKey == key }?.content
        }
    }

    var fileType: String? {
        guard header.databaseKey == DatabaseKey.files else { return nil }
        let type = state.fields.first { $0.propertyKey == "type" }?.firstChoice?.label
        return ItemBadge.fileLabel(type: type, name: header.title)
    }

    /// The projects below a project have a section of their own. Its tasks come first; the server does not count them
    /// here.
    var related: [RelatedView] {
        guard state.project != nil else { return state.related }
        let others = state.related.filter { $0.databaseKey != DatabaseKey.projects }
        return others.filter { $0.databaseKey == DatabaseKey.tasks }
            + others.filter { $0.databaseKey != DatabaseKey.tasks }
    }

    /// A film keeps its notes in a property; every other item has a page of notes.
    @ViewBuilder var notes: some View {
        if let field = state.fields.first(where: { $0.propertyKey == PropertyLayout.notes }) {
            NotesField(field: field, commit: commit)
        } else if let models {
            MacNoteView(
                source: .page(itemId: header.itemId, titleEditable: false),
                models: models,
                title: header.title,
                minHeight: 220,
                showsHandles: !isNarrow
            )
        }
    }
}

/// The title of an item, written in place over as many lines as it takes. Return and leaving the field save it,
/// Escape puts the old one back; a title is never empty.
struct ItemTitleField: View {

    // MARK: - Dependencies
    let title: String
    let size: CGFloat
    let commit: (ItemAction.Edit) -> Void

    // MARK: - State
    @State private var draft = ""
    /// The text when the field took the focus. One the person did not touch is not saved over a newer one.
    @State private var original = ""
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        TextField(text: $draft, axis: .vertical) { Text("item.title.placeholder", bundle: .module) }
            .textFieldStyle(.plain)
            .font(.system(size: size, weight: .bold))
            .focused($isFocused)
            .singleLineTitle($draft) { isFocused = false }
            .onEscape(isEnabled: isFocused) {
                draft = title
                isFocused = false
            }
            .onChange(of: title, initial: true) { _, title in if !isFocused { draft = title } }
            .onChange(of: isFocused) { _, isFocused in if isFocused { original = draft } else { save() } }
            .accessibilityIdentifier(MacCollectionsIdentifiers.itemTitle)
    }

    private func save() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || draft == original { draft = title } else if trimmed != title { commit(.rename(trimmed)) }
    }
}

/// A long text property written in place, such as the notes of a film; it is saved when the person leaves the field.
struct NotesField: View {

    // MARK: - Dependencies
    let field: FieldView
    let commit: (ItemAction.Edit) -> Void
    @Environment(\.macTextScale)
    private var scale

    // MARK: - State
    @State private var draft = ""
    /// The text when the field took the focus. One the person did not touch is not saved over a newer one.
    @State private var original = ""
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        TextField(text: $draft, axis: .vertical) { Text("item.media.notes.placeholder", bundle: .module) }
            .textFieldStyle(.plain)
            .font(MacTypography.reading(scale: scale))
            .lineSpacing(4)
            .focused($isFocused)
            .disabled(!field.editable)
            .frame(maxWidth: .infinity, minHeight: 120, alignment: .topLeading)
            .contentShape(.rect)
            .onTapGesture { isFocused = true }
            .onChange(of: saved, initial: true) { _, saved in if !isFocused { draft = saved } }
            .onChange(of: isFocused) { _, isFocused in if isFocused { original = draft } else { save() } }
            .onDisappear { if isFocused { save() } }
            .accessibilityIdentifier(MacCollectionsIdentifiers.itemNotes)
    }

    private var saved: String { if case .text(let text) = field.content { text } else { "" } }

    private func save() {
        if draft == original {
            draft = saved
        } else if draft != saved {
            commit(.setText(propertyKey: field.propertyKey, text: draft))
        }
    }
}

/// The collections connected to an item, each with how many items it holds. One a project has nothing in is there
/// too, quieter, because it is where a first file or event is added.
struct RelatedCollections: View {

    // MARK: - Dependencies
    let related: [RelatedView]
    /// The database whose count is not known, so that none is shown for it.
    let uncounted: String?
    /// Opens Semp's own settings for a project; an item that has none passes nothing.
    let openAgent: (() -> Void)?
    let open: (RelatedView) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ItemSectionTitle(title: Text("item.related", bundle: .module))
            FlowLayout(spacing: 6) {
                ForEach(related) { collection in
                    let isCounted = collection.databaseKey != uncounted
                    RelatedButton(collection: collection, isCounted: isCounted) { open(collection) }
                }
                if let openAgent { AgentButton(action: openAgent) }
            }
        }
    }
}

private struct RelatedButton: View {

    // MARK: - Dependencies
    let collection: RelatedView
    let isCounted: Bool
    let action: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: symbol)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(isEmpty ? AnyShapeStyle(.tertiary) : AnyShapeStyle(tint))
                Text(verbatim: name)
                    .foregroundStyle(isEmpty ? .secondary : .primary)
                if isCounted, !isEmpty {
                    Text(verbatim: String(collection.count)).foregroundStyle(.secondary).monospacedDigit()
                }
            }
        }
        .buttonStyle(RelatedButtonStyle(isQuiet: isEmpty))
        .accessibilityValue(Text(verbatim: isCounted ? String(collection.count) : ""))
        .accessibilityIdentifier(MacCollectionsIdentifiers.relatedPrefix + (collection.databaseKey ?? collection.id))
    }

    private var isEmpty: Bool { isCounted && collection.count < 1 }

    /// The threads of an item are its mail to the person; the database's own name is the server's word for it.
    private var name: String {
        collection.databaseKey == DatabaseKey.threads
            ? String(localized: "item.related.mail", bundle: .module)
            : collection.name
    }

    private var tint: Color { Color(macHex: collection.color) ?? Theme.Colors.appAccent }

    private var symbol: String {
        DatabaseKey.symbol(icon: collection.icon, key: collection.databaseKey)
    }
}

/// What Semp may do in a project, next to what the project holds.
private struct AgentButton: View {

    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: "sparkles")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.Colors.appAccent)
                Text("project.agent", bundle: .module)
            }
        }
        .buttonStyle(RelatedButtonStyle(isQuiet: false))
        .accessibilityIdentifier(MacCollectionsIdentifiers.projectAgent)
    }
}

private struct RelatedButtonStyle: ButtonStyle {

    let isQuiet: Bool
    @State private var isHovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.body)
            .padding(.horizontal, 10)
            .frame(height: 30)
            .background(
                Color.primary.opacity(isHovering ? 0.08 : (isQuiet ? 0.02 : 0.045)),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .opacity(configuration.isPressed ? 0.7 : 1)
            .contentShape(.rect)
            .onHover { isHovering = $0 }
    }
}

/// The quiet name over a part of an item's page.
struct ItemSectionTitle: View {

    let title: Text

    var body: some View {
        title.font(MacTypography.groupHeader).foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
    }
}
