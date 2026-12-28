import CoreKit
import MacKit
import SwiftUI

/// "Only for you": what the person alone has tied to a shared project, a button for each kind of thing.
struct PersonalLinksSection: View {

    // MARK: - Dependencies
    let groups: [PersonalLinkGroup]
    let open: (_ itemId: String, _ databaseKey: String?) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ItemSectionTitle(title: Text("item.personal", bundle: .module))
            Text("item.personal.footer", bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
            FlowLayout(spacing: 6) {
                ForEach(Self.kinds(of: groups)) { PersonalLinkButton(kind: $0, open: open) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.personal)
    }
}

// MARK: - Kinds
extension PersonalLinksSection {

    /// The groups of one name, as one button.
    struct Kind: Identifiable, Equatable {

        struct Item: Identifiable, Equatable {

            let id: String
            let title: String
            /// The key of the database of its own group.
            let databaseKey: String?
        }

        let name: String
        /// The key, or without one the id, of the database of the first group of the name.
        let id: String
        let databaseKey: String?
        var count: Int
        var items: [Item]

        /// How many there are beyond those listed.
        var more: Int { count - items.count }
        /// The one item a click opens; nil where a menu lists them.
        var single: Item? { count == 1 ? items.first : nil }
    }

    static func kinds(of groups: [PersonalLinkGroup]) -> [Kind] {
        groups.reduce(into: []) { kinds, group in
            let name = name(of: group)
            let items = group.items.map {
                Kind.Item(id: $0.id, title: $0.title, databaseKey: group.databaseKey)
            }
            if let index = kinds.firstIndex(where: { $0.name == name }) {
                kinds[index].count += group.count
                kinds[index].items += items
            } else {
                kinds.append(Kind(
                    name: name, id: group.databaseKey ?? group.databaseId, databaseKey: group.databaseKey,
                    count: group.count, items: items
                ))
            }
        }
    }

    private static func name(of group: PersonalLinkGroup) -> String {
        switch group.databaseKey {
        case "journal": String(localized: "item.personal.journal", bundle: .module)
        case "healthRecords": String(localized: "item.personal.health", bundle: .module)
        default: group.databaseName ?? String(localized: "item.personal.other", bundle: .module)
        }
    }
}

private struct PersonalLinkButton: View {

    // MARK: - Dependencies
    let kind: PersonalLinksSection.Kind
    let open: (_ itemId: String, _ databaseKey: String?) -> Void

    // MARK: - Body
    var body: some View {
        control
            .macButton(.second())
            .accessibilityLabel(Text(verbatim: kind.name))
            .accessibilityValue(Text(verbatim: String(kind.count)))
            .accessibilityHint(Text("item.personal.footer", bundle: .module))
            .accessibilityIdentifier(MacCollectionsIdentifiers.personalPrefix + kind.id)
    }

    @ViewBuilder private var control: some View {
        if let item = kind.single {
            Button { open(item.id, item.databaseKey) } label: { label }
        } else {
            Menu {
                ForEach(kind.items) { item in
                    Button { open(item.id, item.databaseKey) } label: {
                        if item.title.isEmpty {
                            Text("item.untitled", bundle: .module)
                        } else {
                            Text(verbatim: item.title)
                        }
                    }
                }
                if kind.more > 0 {
                    Button {} label: { Text("item.personal.more \(kind.more)", bundle: .module) }.disabled(true)
                }
            } label: { label }
                .menuStyle(.button)
                .menuIndicator(.hidden)
                .fixedSize()
        }
    }

    private var label: some View {
        HStack(spacing: 7) {
            Image(systemName: DatabaseKey.symbol(icon: nil, key: kind.databaseKey))
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
            Text(verbatim: kind.name)
            Text(verbatim: String(kind.count)).foregroundStyle(.secondary).monospacedDigit()
        }
    }
}

// MARK: - Preview
#Preview("Only for you") {
    let groups = [
        PersonalLinkGroup(
            databaseId: "j", databaseKey: "journal", databaseName: "Journal", count: 1,
            items: [PersonalLinkItem(id: "d", title: "Monday")]
        ),
        PersonalLinkGroup(
            databaseId: "h", databaseKey: "healthRecords", databaseName: "Health", count: 2,
            items: [PersonalLinkItem(id: "h1", title: "Check-up"), PersonalLinkItem(id: "h2", title: "")]
        ),
        PersonalLinkGroup(
            databaseId: "m", databaseKey: nil, databaseName: nil, count: 60,
            items: (1...50).map { PersonalLinkItem(id: "o\($0)", title: "Note \($0)") }
        )
    ]
    PersonalLinksSection(groups: groups) { _, _ in }.padding().frame(width: 500)
}
