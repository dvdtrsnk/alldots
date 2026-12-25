import CoreKit
import DesignSystem
import SwiftUI

/// The items as a board: one column per status, each with its cards.
struct CollectionBoardView: View {

    // MARK: - Dependencies
    let sections: [CollectionSection]
    let appearance: CollectionAppearance
    let hasMore: Bool
    let unavailableProjects: [String]
    let open: (CollectionRow) -> Void
    let send: (CollectionAction) -> Void

    // MARK: - Body
    var body: some View {
        ScrollView(.horizontal) {
            LazyHStack(alignment: .top, spacing: Theme.Spacing.medium) {
                ForEach(sections) { section in
                    column(section)
                }
            }
            .padding(Theme.Spacing.medium)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !unavailableProjects.isEmpty {
                UnavailableProjectsRow(names: unavailableProjects)
                    .padding(.horizontal, Theme.Spacing.medium)
                    .padding(.vertical, Theme.Spacing.small)
            }
        }
    }
}

// MARK: - Subviews
private extension CollectionBoardView {

    func column(_ section: CollectionSection) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            HStack {
                CollectionSectionHeader(section: section, format: appearance.format)
                Spacer()
                Text("\(section.rows.count)").font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            }
            ScrollView {
                LazyVStack(spacing: Theme.Spacing.small) {
                    ForEach(section.rows) { row in
                        card(row)
                    }
                    if hasMore {
                        // Every column asks, so a board whose columns all fit the screen still loads the next page.
                        Color.clear.frame(height: 1)
                            .frame(maxWidth: .infinity)
                            .id(sections.reduce(0) { $0 + $1.rows.count })
                            .onAppear { send(.loadMore) }
                            .accessibilityIdentifier(CollectionsIdentifiers.loadMore)
                    }
                }
            }
        }
        .padding(Theme.Spacing.small)
        .frame(width: 270, alignment: .top)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Theme.Colors.groupedBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    func card(_ row: CollectionRow) -> some View {
        Button { open(row) } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(row.title).font(.subheadline.weight(.semibold)).multilineTextAlignment(.leading)
                    if row.isShared { SharedProjectMark() }
                }
                let subtitle = appearance.format.subtitle(row.subtitle)
                if !subtitle.isEmpty {
                    Text(subtitle).font(.footnote).foregroundStyle(Theme.Colors.secondaryText).lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.small + 4)
            .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(CollectionsIdentifiers.rowPrefix + row.id)
        .sempDropTarget(of: row, appearance)
    }
}
