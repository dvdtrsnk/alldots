import CoreKit
import DesignSystem
import MacKit
import SwiftUI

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
