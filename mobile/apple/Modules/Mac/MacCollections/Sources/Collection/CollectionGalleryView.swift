import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The items as tiles under the headings of their sections: books and films as covers on a shelf, anything else as its
/// mark with its name.
struct CollectionGalleryView: View {

    // MARK: - Dependencies
    let state: CollectionState
    @Binding var cursor: TableCursor
    let page: CollectionPageActions
    @State private var width: CGFloat = 0

    // MARK: - Body
    var body: some View {
        let rows = state.sections.flatMap(\.flatRows)
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    ForEach(state.sections.filter { !$0.rows.isEmpty }) { section in
                        if section.hasHeading { CollectionSectionHeading(section: section).padding(.top, 8) }
                        LazyVGrid(columns: columns, alignment: .leading, spacing: isMedia ? 22 : 14) {
                            ForEach(section.flatRows) { row in tile(row, rows: rows).id(row.ref) }
                        }
                    }
                    if state.hasMore {
                        LoadMoreRow(count: state.loadedCount, isLoading: state.loadingMore) { page.send(.loadMore) }
                            .frame(maxWidth: .infinity, minHeight: 40)
                    }
                }
                .padding(.horizontal, CollectionMetrics.margin)
                .padding(.top, 6)
                .padding(.bottom, 60)
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            }
            .macEdgeOnceScrolled()
            .onChange(of: cursor.cell) { _, cell in if let cell { proxy.scrollTo(cell.row) } }
        }
        .onMacKeyDown { press in key(press, rows: rows) }
        .onChange(of: rows.map(\.ref)) { old, new in cursor.follow(from: old, to: new) }
        .accessibilityIdentifier(MacCollectionsIdentifiers.gallery)
    }
}

// MARK: - Subviews
private extension CollectionGalleryView {

    var isMedia: Bool { DatabaseKey.isMedia(state.header?.key) }

    var appearance: CollectionAppearance {
        CollectionAppearance(
            databaseKey: state.header?.key, color: state.header?.color, spaceId: page.spaceId,
            sharedRecords: state.table?.sharedRecords ?? [:]
        )
    }

    var isIllustrated: Bool {
        !isMedia && state.table?.pictures.isEmpty == false
    }

    var minimum: CGFloat { isMedia ? 132 : 150 }
    var spacing: CGFloat { isMedia ? 22 : 12 }

    var columns: [GridItem] {
        [GridItem(.adaptive(minimum: minimum, maximum: minimum * 1.4), spacing: spacing, alignment: .top)]
    }

    /// How many tiles stand in a row, which ↑ and ↓ jump over.
    var perRow: Int {
        max(Int((width - CollectionMetrics.margin * 2 + spacing) / (minimum + spacing)), 1)
    }

    func tile(_ row: TableRow, rows: [TableRow]) -> some View {
        GalleryTile(
            row: row.row,
            picture: HeldPicture(
                itemId: row.ref.id,
                spaceId: itemTenant(row.row.spaceId, databaseKey: state.header?.key, in: page.spaceId),
                picture: state.table?.pictures[row.ref.id]
            ),
            isIllustrated: isIllustrated,
            appearance: appearance,
            isMedia: isMedia,
            isCurrent: cursor.cell?.row == row.ref
        ) {
            cursor.place(at: TableCursor.Cell(row: row.ref, column: TableCursor.title))
            page.open(row.row, nil)
        }
        .contextMenu { CollectionRowMenu(row: row, ids: [row.ref.id], state: state, page: page, rename: nil) }
        .sempDraggable(appearance.sempTarget(of: row.row))
    }

    func key(_ press: MacKeyPress, rows: [TableRow]) -> Bool {
        let refs = rows.map(\.ref)
        let steps: Int
        switch press.key {
        case .leftArrow: steps = -1
        case .rightArrow: steps = 1
        case .upArrow: steps = cursor.cell == nil ? -1 : -perRow
        case .downArrow: steps = cursor.cell == nil ? 1 : perRow
        case .home: steps = -refs.count
        case .end: steps = refs.count
        case .return, .escape, .space, .tab, .delete, .pageUp, .pageDown, .character:
            guard let row = cursor.cell.flatMap({ cell in rows.first { $0.ref == cell.row } }) else { return false }
            switch press.key {
            case .return where press.isPlain: page.open(row.row, nil)
            case .space where press.isPlain: page.look(row.row)
            case .delete where press.isCommand: page.delete([row.ref.id], row.row.title)
            case .escape: cursor.place(at: nil)
            case .return, .space, .tab, .delete, .upArrow, .downArrow, .leftArrow, .rightArrow, .home, .end,
                 .pageUp, .pageDown, .character: return false
            }
            return true
        }
        guard press.isPlain else { return false }
        cursor.move(rows: steps, columns: 0, in: refs, columns: [TableCursor.title])
        return true
    }
}

/// One tile, which lifts a little under the pointer.
private struct GalleryTile: View {

    // MARK: - Dependencies
    let row: CollectionRow
    let picture: HeldPicture?
    /// Whether some item of the collection has a picture, so that every tile keeps the room of one.
    let isIllustrated: Bool
    let appearance: CollectionAppearance
    let isMedia: Bool
    let isCurrent: Bool
    let open: () -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        Button(action: open) { if isMedia { cover } else { card } }
            .buttonStyle(.plain)
            .onHover { isHovering = $0 }
            .help(row.title)
            .accessibilityIdentifier(MacCollectionsIdentifiers.rowPrefix + row.id)
    }
}

// MARK: - Subviews
private extension GalleryTile {

    /// A book or a film: its cover, its title and a line with its status and its stars, there even when it has neither,
    /// so that every cover of a row starts and ends at the same height.
    var cover: some View {
        VStack(alignment: .leading, spacing: 7) {
            ItemPictureView(picture: picture) { MediaCover(title: row.title, subtitle: subtitle) }
                .clipShape(.rect(cornerRadius: MacMetrics.Radius.row))
                .macCard(radius: MacMetrics.Radius.row)
                .keyboardRing(isShown: isCurrent, radius: MacMetrics.Radius.row)
                .offset(y: isHovering ? -2 : 0)
                .animation(MacMetrics.animation, value: isHovering)
            VStack(alignment: .leading, spacing: 2) {
                name(lineLimit: 1)
                HStack(spacing: 6) {
                    if let status = row.group {
                        Circle().fill(Color(macHex: status.color) ?? .secondary).frame(width: 6, height: 6)
                        Text(verbatim: status.label).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    if let rating = row.rating { RatingStars(rating: rating, size: 9) }
                }
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .frame(minHeight: 15)
            }
        }
        .contentShape(.rect)
    }

    var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isIllustrated {
                ItemPictureView(picture: picture) {
                    appearance.tint(of: row).opacity(0.1)
                        .overlay { if picture == nil { appearance.badge(of: row, size: 44) } }
                }
                .frame(height: 104)
            } else {
                appearance.badge(of: row, size: 38).padding([.top, .leading], 12)
                Spacer(minLength: 10)
            }
            VStack(alignment: .leading, spacing: 2) {
                name(lineLimit: 2)
                if let subtitle {
                    Text(verbatim: subtitle).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                if let rating = row.rating { RatingStars(rating: rating, size: 9) }
            }
            .frame(minHeight: isIllustrated ? 32 : 0, alignment: .topLeading)
            .padding(12)
        }
        .frame(maxWidth: .infinity, minHeight: 124, alignment: .topLeading)
        .clipShape(.rect(cornerRadius: MacMetrics.Radius.medium))
        .macRow(radius: MacMetrics.Radius.medium)
        .macCard()
        .keyboardRing(isShown: isCurrent, radius: MacMetrics.Radius.medium)
    }

    func name(lineLimit: Int) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(verbatim: row.title).font(MacTypography.bodyStrong).lineLimit(lineLimit)
            if row.isShared { SharedProjectMark().fixedSize() }
        }
    }

    var subtitle: String? {
        let text = appearance.subtitle(of: row)
        return text.isEmpty ? nil : text
    }
}

// MARK: - Rows
extension CollectionSection {

    /// The rows without their nesting, for the layouts that show none.
    var flatRows: [TableRow] {
        rows.map { TableRow(ref: RowRef(section: id, id: $0.id), row: $0, sectionKey: key) }
    }
}
