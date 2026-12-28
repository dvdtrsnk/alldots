import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The items as a board: a column for each status, type or relationship. A card dragged to another column takes that
/// column's value.
struct CollectionBoardView: View {

    // MARK: - Dependencies
    let state: CollectionState
    @ObservedObject var dragState: CollectionDragState
    let page: CollectionPageActions
    @State private var targeted: String?

    // MARK: - Body
    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 12) {
                ForEach(state.sections) { section in column(section) }
            }
            .padding(.horizontal, CollectionMetrics.margin)
            .padding(.top, MacMetrics.Spacing.medium)
            .padding(.bottom, 16)
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .accessibilityIdentifier(MacCollectionsIdentifiers.board)
    }
}

// MARK: - Subviews
private extension CollectionBoardView {

    var appearance: CollectionAppearance {
        CollectionAppearance(
            databaseKey: state.header?.key, color: state.header?.color, spaceId: page.spaceId,
            sharedRecords: state.table?.sharedRecords ?? [:]
        )
    }

    var groupKey: String? { state.sectionPropertyKey }

    func column(_ section: CollectionSection) -> some View {
        let tint = Color(macHex: section.color) ?? .secondary
        return VStack(alignment: .leading, spacing: 8) {
            CollectionSectionHeading(section: section).padding(.horizontal, 4)
            ScrollView {
                LazyVStack(spacing: 7) {
                    ForEach(section.flatRows) { row in card(row) }
                    if state.hasMore {
                        LoadMoreRow(count: state.loadedCount, isLoading: state.loadingMore) { page.send(.loadMore) }
                    }
                }
                .padding(.bottom, 8)
            }
            .scrollIndicators(.never)
        }
        .padding(8)
        .frame(width: 272, alignment: .top)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(tint.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.large))
        .overlay { if targeted == section.id { DropMark(radius: MacMetrics.Radius.large) } }
        .dropDestination(for: CollectionItemDrag.self) { drags, _ in drop(drags, on: section) } isTargeted: { isOver in
            if isOver, !movable(dragState.drag.map { [$0] } ?? [], to: section).isEmpty {
                targeted = section.id
            } else if targeted == section.id {
                targeted = nil
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.boardColumnPrefix + section.key)
    }

    func card(_ row: TableRow) -> some View {
        BoardCard(row: row.row, appearance: appearance) { page.open(row.row, nil) }
            .contextMenu { CollectionRowMenu(row: row, ids: [row.ref.id], state: state, page: page, rename: nil) }
            .draggable(dragState.lift(CollectionItemDrag(
                items: [.init(id: row.ref.id, section: row.sectionKey, hasParent: false)],
                target: appearance.sempTarget(of: row.row)
            ))) { DragPreview(title: row.row.title, isShared: row.row.isShared) }
            .onDragSessionUpdated(dragState.follow)
    }

    /// The dragged cards a drop on the column would change.
    func movable(_ drags: [CollectionItemDrag], to section: CollectionSection) -> [String] {
        guard let groupKey else { return [] }
        let ids = drags.flatMap(\.items).filter { $0.section != section.key }.map(\.id)
        return state.editable(ids, groupKey)
    }

    func drop(_ drags: [CollectionItemDrag], on section: CollectionSection) -> Bool {
        targeted = nil
        dragState.end()
        let ids = movable(drags, to: section)
        guard let groupKey, !ids.isEmpty else { return false }
        page.edit(.setChoices(propertyKey: groupKey, keys: section.key.isEmpty ? [] : [section.key]), of: ids)
        return true
    }
}

private struct BoardCard: View {

    // MARK: - Dependencies
    let row: CollectionRow
    let appearance: CollectionAppearance
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(verbatim: row.title)
                        .font(MacTypography.bodyStrong)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                    if row.isShared { SharedProjectMark().fixedSize() }
                }
                let subtitle = appearance.subtitle(of: row)
                if !subtitle.isEmpty {
                    Text(verbatim: subtitle).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(2)
                }
                if row.date != nil || row.rating != nil {
                    HStack(spacing: 6) {
                        if let date = row.date { Text(verbatim: FieldFormat().day(date)).monospacedDigit() }
                        if let rating = row.rating { RatingStars(rating: rating, size: 9) }
                    }
                    .font(MacTypography.caption)
                    .foregroundStyle(.tertiary)
                    .padding(.top, 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10)
            .macRow(radius: MacMetrics.Radius.medium)
            .macCard()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.rowPrefix + row.id)
    }
}
