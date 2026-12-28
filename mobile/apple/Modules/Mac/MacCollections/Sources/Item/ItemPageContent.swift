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
    /// The tenant of the page, `nil` for the person's own.
    let spaceId: String?
    @ObservedObject var store: ItemStore
    let isNarrow: Bool
    let commit: (ItemAction.Edit) -> Void
    let openRelated: (RelatedView) -> Void
    let openAgent: () -> Void
    let openReturned: (ReturnedPage) -> Void
    @Environment(\.contentModels)
    private var models

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if DatabaseKey.isMedia(header.databaseKey) {
                MediaHead(state: state, header: header, spaceId: spaceId, isNarrow: isNarrow, commit: commit)
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    if let photo {
                        ItemPictureView(picture: photo) { Color.primary.opacity(MacMetrics.Fill.hover) }
                            .frame(height: isNarrow ? 190 : 280)
                            .clipShape(.rect(cornerRadius: MacMetrics.Radius.medium))
                            .accessibilityIdentifier(MacCollectionsIdentifiers.itemPhoto)
                    } else {
                        mark
                    }
                    ItemTitle(
                        header: header, isNarrow: isNarrow, saysReadOnly: state.sharedRecord == nil, commit: commit
                    )
                }
            }
            if let record = state.sharedRecord, !record.mine { SharedRecordLine(record: record) }
            if header.databaseKey == DatabaseKey.files { FilePanel(store: store) }
            PropertyList(
                fields: PropertyLayout(state.fields, databaseKey: header.databaseKey),
                all: state.fields,
                store: store,
                isNarrow: isNarrow,
                spaceId: spaceId,
                readOnly: header.readOnly,
                isShared: header.isShared,
                commit: commit
            )
            if let project = state.project {
                SubprojectsSection(
                    projectId: header.itemId, spaceId: spaceId, readOnly: header.readOnly, project: project
                ) { store.write(.project($0)) }
            }
            if !related.isEmpty {
                RelatedCollections(
                    related: related,
                    uncounted: state.project == nil ? nil : DatabaseKey.tasks,
                    openAgent: state.project == nil ? nil : openAgent,
                    open: openRelated
                )
            }
            if !state.personalLinks.isEmpty {
                PersonalLinksSection(groups: state.personalLinks) { id, databaseKey in
                    store.send(.navigate(.openPersonalLink(itemId: id, databaseKey: databaseKey)))
                }
            }
            Divider()
            notes
            if !state.returnedPages.isEmpty {
                ReturnedPagesSection(pages: state.returnedPages, open: openReturned)
            }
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
    var photo: HeldPicture? {
        guard header.databaseKey != DatabaseKey.files else { return nil }
        return HeldPicture(itemId: header.itemId, spaceId: spaceId, picture: state.picture)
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
            NotesField(
                field: field,
                mayEdit: mayEdit(field.propertyKey, readOnly: header.readOnly, isShared: header.isShared),
                commit: commit
            )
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

/// The quiet name over a part of an item's page.
struct ItemSectionTitle: View {

    let title: Text

    var body: some View {
        title.font(MacTypography.groupHeader).foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
    }
}
