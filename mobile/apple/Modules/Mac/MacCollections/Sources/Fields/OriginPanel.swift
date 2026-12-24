import CoreKit
import MacKit
import SwiftUI

/// The mark of a value that is not the item's own: a chain for a value that follows another item, a struck one for a
/// value that no longer does, an arrow for one that is always computed.
struct OriginMark: View {

    // MARK: - Dependencies
    let origin: ValueOrigin

    // MARK: - Body
    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(origin.kind == .inherited ? AnyShapeStyle(.blue) : AnyShapeStyle(.tertiary))
            .accessibilityLabel(origin.meaning)
    }

    private var symbol: String {
        switch origin.kind {
        case .inherited: "link"
        case .inheritedBroken: "link.badge.plus"
        case .derived: "arrow.turn.down.right"
        }
    }
}

// MARK: - Meaning
extension ValueOrigin {

    /// What the mark of the value says in words.
    var meaning: Text {
        switch kind {
        case .inherited: Text("origin.accessibility.inherited", bundle: .module)
        case .inheritedBroken: Text("origin.accessibility.broken", bundle: .module)
        case .derived: Text("origin.accessibility.derived", bundle: .module)
        }
    }
}

/// What a value of another item is, where it comes from, when the link ends, and how to end it or take it over again.
struct OriginPanel: View {

    // MARK: - Dependencies
    let field: FieldView
    let origin: ValueOrigin
    let sourceName: String
    let edit: (ItemAction.Edit) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                OriginMark(origin: origin).accessibilityHidden(true)
                Text(verbatim: title).font(MacTypography.bodyStrong)
            }
            Text(verbatim: explanation)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            switch origin.kind {
            case .inheritedBroken:
                Button { edit(.relink(propertyKey: field.propertyKey)) } label: {
                    Text("origin.action.retake", bundle: .module)
                }
                .accessibilityIdentifier(MacCollectionsIdentifiers.originRetake)
            case .inherited:
                Button { edit(.unlink(propertyKey: field.propertyKey)) } label: {
                    Text("origin.action.unlink", bundle: .module)
                }
                .accessibilityIdentifier(MacCollectionsIdentifiers.originUnlink)
            case .derived: EmptyView()
            }
        }
        .macButton(.second())
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Words
private extension OriginPanel {

    var title: String {
        switch origin.kind {
        case .inherited: worded("origin.inherited.title", field.name)
        case .inheritedBroken: worded("origin.broken.title", field.name)
        case .derived: worded("origin.derived.title", field.name)
        }
    }

    var explanation: String {
        switch origin.kind {
        case .inherited: worded("origin.inherited.text", sourceName)
        case .inheritedBroken:
            worded(origin.brokenBy == .agent ? "origin.broken.byAgent" : "origin.broken.byUser", sourceName)
        case .derived: worded("origin.derived.text", sourceName)
        }
    }

    func worded(_ key: String.LocalizationValue, _ argument: String) -> String {
        String(format: String(localized: key, bundle: .module), locale: .current, argument)
    }
}

// MARK: - Source name
extension FieldView {

    /// The source of the value by name ("task Send invoice"): the database of the source gives the noun. A derived
    /// value names the project the item gets it through, found among the item's own relations when the server did not
    /// name it.
    func sourceName(among fields: [FieldView]) -> String {
        let unknown = String(localized: "origin.source.unknown", bundle: .module)
        guard let source = origin?.sources.first else { return unknown }
        let title = source.title.isEmpty ? Self.title(of: source, among: fields) : source.title
        guard let title else { return unknown }
        let other = String(localized: "origin.source.other", bundle: .module)
        let format = source.databaseKey.map {
            Bundle.module.localizedString(forKey: "origin.source.\($0)", value: other, table: nil)
        }
        return String(format: format ?? other, locale: .current, title)
    }

    private static func title(of source: OriginSource, among fields: [FieldView]) -> String? {
        for field in fields {
            guard case .targets(let targets) = field.content else { continue }
            if let match = targets.first(where: { $0.id == source.itemId }) { return match.title }
        }
        return nil
    }
}
