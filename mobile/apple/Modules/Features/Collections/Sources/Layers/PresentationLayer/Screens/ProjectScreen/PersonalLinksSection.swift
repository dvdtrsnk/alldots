import CoreKit
import DesignSystem
import SwiftUI

/// What of the person's own is tied to a shared project, by kind and number, which the others do not see. Its groups
/// are closed at first.
struct PersonalLinksSection: View {

    // MARK: - Dependencies
    let groups: [PersonalLinkGroup]
    /// The collections connected to the project, whose names the groups take.
    let related: [RelatedView]
    @Binding var isOpen: Bool
    let send: (ItemAction) -> Void

    // MARK: - State
    @State private var openGroups: Set<String> = []

    // MARK: - Body
    var body: some View {
        ProjectSection(
            title: "project.personalLinks",
            isOpen: $isOpen,
            identifier: CollectionsIdentifiers.projectPersonalLinks
        ) {
            VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
                ForEach(groups) { group in section(of: group) }
                Text("project.personalLinks.footer", bundle: .module)
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.secondaryText)
            }
        }
    }
}

// MARK: - Subviews
private extension PersonalLinksSection {

    func section(of group: PersonalLinkGroup) -> some View {
        ProjectSection(
            heading: ProjectHeading(verbatim: name(of: group), count: group.count, level: .two),
            isOpen: Binding(
                get: { openGroups.contains(group.id) },
                set: { if $0 { openGroups.insert(group.id) } else { openGroups.remove(group.id) } }
            ),
            identifier: CollectionsIdentifiers.personalLinkGroupPrefix + group.id
        ) {
            VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
                ForEach(group.items) { item in
                    Button {
                        send(.navigate(.openPersonalLink(itemId: item.id, databaseKey: group.databaseKey)))
                    } label: {
                        Text(verbatim: item.title)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier(CollectionsIdentifiers.personalLinkPrefix + item.id)
                }
                if group.count > group.items.count {
                    Text("project.links.more \(group.count - group.items.count)", bundle: .module)
                        .font(.footnote)
                        .foregroundStyle(Theme.Colors.secondaryText)
                }
            }
        }
    }

    func name(of group: PersonalLinkGroup) -> String {
        switch group.heading(among: related) {
        case .name(let name): name
        case .word(let key): String(localized: String.LocalizationValue(key), bundle: .module)
        }
    }
}

// MARK: - Heading
extension PersonalLinkGroup {

    /// What a group of personal links is called: a name, or the catalog key of a word.
    enum Heading: Equatable {
        case name(String)
        case word(key: String)
    }

    /// The name of the related collection of the same database, else the database's own, else a word for its kind.
    func heading(among related: [RelatedView]) -> Heading {
        let collection = related.first { $0.databaseKey != nil && $0.databaseKey == databaseKey }
        if let name = collection?.name ?? databaseName { return .name(name) }
        let kinds = [
            DatabaseKey.journal: "journal", DatabaseKey.threads: "threads",
            DatabaseKey.healthRecords: "healthRecords", DatabaseKey.books: "books",
            DatabaseKey.movies: "movies", DatabaseKey.recipes: "recipes"
        ]
        return .word(key: "project.links." + (databaseKey.flatMap { kinds[$0] } ?? "other"))
    }
}

// MARK: - Preview
#Preview {
    ScrollView {
        PersonalLinksSection(
            groups: [
                PersonalLinkGroup(
                    databaseId: "journal",
                    databaseKey: "journal",
                    databaseName: nil,
                    count: 3,
                    items: [PersonalLinkItem(id: "j1", title: "Friday")]
                )
            ],
            related: [],
            isOpen: .constant(true),
            send: { _ in }
        )
        .padding()
    }
}
