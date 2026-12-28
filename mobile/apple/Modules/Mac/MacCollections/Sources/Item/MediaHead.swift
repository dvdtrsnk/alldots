import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The head of a book or a film: its cover beside the title, what Semp found about it, its status and the person's
/// stars.
struct MediaHead: View {

    // MARK: - Dependencies
    let state: ItemState
    let header: ItemHeader
    var spaceId: String? = nil
    let isNarrow: Bool
    let commit: (ItemAction.Edit) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: isNarrow ? 16 : 24) {
            ItemPictureView(
                picture: HeldPicture(itemId: header.itemId, spaceId: spaceId, picture: state.picture)
            ) {
                MediaCover(title: header.title, subtitle: meta.first, width: isNarrow ? 104 : 148)
            }
            .clipShape(.rect(cornerRadius: MacMetrics.Radius.row))
            .macCard(radius: MacMetrics.Radius.row)
            VStack(alignment: .leading, spacing: 10) {
                ItemTitle(
                    header: header, isNarrow: isNarrow, saysReadOnly: state.sharedRecord == nil, commit: commit
                )
                if !meta.isEmpty {
                    Text(verbatim: meta.joined(separator: " · ")).font(MacTypography.body).foregroundStyle(.secondary)
                }
                sourceRating
                if let status = field("status") { statusPicker(status) }
                if let rating = field("rating") { stars(rating) }
            }
            .padding(.top, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.bottom, 4)
    }
}

// MARK: - Subviews
private extension MediaHead {

    func field(_ key: String) -> FieldView? { state.fields.first { $0.propertyKey == key } }

    func allows(_ field: FieldView) -> Bool {
        mayEdit(field.propertyKey, readOnly: header.readOnly, isShared: header.isShared)
    }

    /// The states as segments, or a menu where they do not fit beside the cover.
    func statusPicker(_ status: FieldView) -> some View {
        ViewThatFits(in: .horizontal) {
            if !isNarrow { statuses(status).macSegments() }
            statuses(status).macSegments(.regular)
            statuses(status).macSegments(.small)
            statuses(status).pickerStyle(.menu).labelsHidden().fixedSize()
        }
        .disabled(!status.editable || !allows(status))
        .accessibilityIdentifier(MacCollectionsIdentifiers.mediaStatus)
    }

    func statuses(_ status: FieldView) -> some View {
        Picker(selection: Binding(
            get: { status.firstChoice?.key },
            set: { (key: String?) in
                commit(.setChoices(propertyKey: status.propertyKey, keys: key.map { [$0] } ?? []))
            }
        )) {
            ForEach(status.options, id: \.key) { Text(verbatim: $0.label).tag(String?.some($0.key)) }
        } label: { Text(verbatim: status.name) }
    }

    func stars(_ rating: FieldView) -> some View {
        var value = 0
        if case .number(let number) = rating.content { value = RatingStars.rating(of: number) ?? 0 }
        return HStack(spacing: 10) {
            Text("item.media.rating", bundle: .module).font(MacTypography.body).foregroundStyle(.secondary)
            RatingStars(rating: value, size: 15) { rated in
                commit(.setNumber(propertyKey: rating.propertyKey, number: rated.map(Double.init)))
            }
            .accessibilityIdentifier(MacCollectionsIdentifiers.mediaRating)
        }
        .disabled(!rating.editable || !allows(rating))
    }

    /// The author and the year of a book, the year and the kind of a film.
    var meta: [String] {
        (header.databaseKey == DatabaseKey.books ? ["author", "year"] : ["year", "type"]).compactMap { key in
            switch field(key)?.content {
            case .text(let text): text.isEmpty ? nil : text
            case .number(let number): Int(exactly: number.rounded()).map(String.init)
            case .choices(let options): options.first?.label
            case .empty, .flag, .day, .clock, .link, .targets, .members, .blob, nil: nil
            }
        }
    }

    /// The rating of the source Semp took a film's details from, with its site.
    @ViewBuilder var sourceRating: some View {
        if case .number(let number)? = field("secondaryRating")?.content, let whole = Int(exactly: number.rounded()) {
            let text = String(
                format: String(localized: "item.media.sourceRating", bundle: .module),
                locale: .current,
                whole
            )
            if case .link(let link)? = field("sourceUrl")?.content, let url = URL(string: link), url.isOpenable,
                let host = url.host() {
                Link(destination: url) {
                    Text(verbatim: text + " · " + host.replacingOccurrences(of: "www.", with: ""))
                }
                .font(MacTypography.caption)
                .foregroundStyle(Theme.Colors.appAccent)
            } else {
                Text(verbatim: text).font(MacTypography.caption).foregroundStyle(.secondary)
            }
        }
    }
}
