import CoreKit
import DesignSystem
import SwiftUI

/// The bar over a page that shows what a reply of Semp changed in it: the changed properties, and the buttons that take
/// the reply back or take the marks off, which Escape does too. It takes no room while no page shows changes.
public struct MacChangesBar: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<SempReviewState, SempReviewAction, Never>

    // MARK: - Init
    public init(model: @escaping @MainActor () -> any SempReviewScreenModel) {
        _store = StateObject(wrappedValue: ScreenStore(model()))
    }

    // MARK: - Body
    public var body: some View {
        VStack(spacing: 0) {
            if state.phase != .hidden { bar }
        }
        .animation(.snappy(duration: 0.25), value: state.phase)
        .observing(store, onEffect: { _ in })
    }
}

// MARK: - Subviews
private extension MacChangesBar {

    var state: SempReviewState { store.state }

    var bar: some View {
        VStack(alignment: .leading, spacing: 6) {
            if state.revertFailed {
                problem(String(localized: "changes.failed", bundle: .module))
            }
            if state.conflicts > 0 {
                problem(String(
                    format: String(localized: "changes.kept", bundle: .module), locale: .current, state.conflicts
                ))
            }
            fields
            HStack(spacing: 10) {
                Image(systemName: "sparkles").foregroundStyle(Theme.Colors.appAccent)
                Text("changes.title", bundle: .module).font(MacTypography.bodyStrong)
                Spacer(minLength: 12)
                leading
                Button { store.send(.done) } label: { Text("changes.done", bundle: .module) }
                    .macButton(.primary)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier(MacChangesIdentifiers.done)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .macGlass(.bar, in: .rect(cornerRadius: MacMetrics.Radius.large))
        .frame(maxWidth: 520)
        .padding(.horizontal, 16)
        .padding(.bottom, 14)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacChangesIdentifiers.bar)
    }

    @ViewBuilder var leading: some View {
        if state.isReverting {
            Text("changes.undoing", bundle: .module).font(MacTypography.body).foregroundStyle(.secondary)
        } else if case .failure = state.phase {
            Button { store.send(.retry) } label: { Text("changes.retry", bundle: .module) }
                .macButton(.second())
        } else if state.isReverted {
            Text("changes.undone", bundle: .module).font(MacTypography.body).foregroundStyle(.secondary)
        } else if state.canRevert {
            Button { store.send(.revert) } label: { Text("changes.undo", bundle: .module) }
                .macButton(.second())
                .accessibilityIdentifier(MacChangesIdentifiers.undo)
        }
    }

    /// The properties have no place in the page's text, so the bar lists them.
    @ViewBuilder var fields: some View {
        if !state.fields.isEmpty {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 4) {
                ForEach(state.fields.prefix(6)) { field in
                    GridRow {
                        Text(verbatim: MacChangeWords.name(of: field, in: state.databaseKey))
                            .foregroundStyle(.secondary)
                        value(field)
                    }
                }
            }
            .font(MacTypography.body)
        }
    }

    func value(_ field: SempReviewField) -> some View {
        HStack(spacing: 6) {
            if let before = field.before {
                Text(verbatim: before)
                    .strikethrough()
                    .padding(.horizontal, 5)
                    .background(Color.red.opacity(0.16), in: .rect(cornerRadius: 4))
                Image(systemName: "arrow.right").imageScale(.small).foregroundStyle(.secondary)
            }
            Text(verbatim: field.after ?? String(localized: "changes.empty", bundle: .module))
                .padding(.horizontal, 5)
                .background(Color.blue.opacity(0.2), in: .rect(cornerRadius: 4))
        }
        .lineLimit(1)
    }

    func problem(_ text: String) -> some View {
        Label(text, systemImage: "exclamationmark.triangle")
            .font(MacTypography.body)
            .foregroundStyle(Theme.Colors.sempWaiting)
    }
}

enum MacChangesIdentifiers {

    static let bar = "semp.review"
    static let undo = "semp.review.undo"
    static let done = "semp.review.done"
}

/// The words for the properties of a change. A property without a name of its own arrives as its key.
private enum MacChangeWords {

    @MainActor
    static func name(of field: SempReviewField, in databaseKey: String?) -> String {
        guard field.label == field.key else { return field.label }
        // A project calls its date and tags otherwise.
        let projectKeys = ["date": "deadline", "tags": "areas"]
        let key = databaseKey == "projects" ? projectKeys[field.key] ?? field.key : field.key
        return names[key] ?? field.label
    }

    @MainActor private static let names: [String: String] = [
        "name": String(localized: "changes.property.name", bundle: .module),
        "status": String(localized: "changes.property.status", bundle: .module),
        "date": String(localized: "changes.property.date", bundle: .module),
        "deadline": String(localized: "changes.property.deadline", bundle: .module),
        "endDate": String(localized: "changes.property.endDate", bundle: .module),
        "time": String(localized: "changes.property.time", bundle: .module),
        "timeFrom": String(localized: "changes.property.timeFrom", bundle: .module),
        "timeTo": String(localized: "changes.property.timeTo", bundle: .module),
        "description": String(localized: "changes.property.description", bundle: .module),
        "privateNote": String(localized: "changes.property.privateNote", bundle: .module),
        "type": String(localized: "changes.property.type", bundle: .module),
        "place": String(localized: "changes.property.place", bundle: .module),
        "url": String(localized: "changes.property.url", bundle: .module),
        "link": String(localized: "changes.property.link", bundle: .module),
        "web": String(localized: "changes.property.web", bundle: .module),
        "color": String(localized: "changes.property.color", bundle: .module),
        "tags": String(localized: "changes.property.tags", bundle: .module),
        "areas": String(localized: "changes.property.areas", bundle: .module),
        "flagged": String(localized: "changes.property.flagged", bundle: .module),
        "pinned": String(localized: "changes.property.pinned", bundle: .module),
        "project": String(localized: "changes.property.project", bundle: .module),
        "parent": String(localized: "changes.property.parent", bundle: .module),
        "people": String(localized: "changes.property.people", bundle: .module),
        "files": String(localized: "changes.property.files", bundle: .module),
        "company": String(localized: "changes.property.company", bundle: .module),
        "assignees": String(localized: "changes.property.assignees", bundle: .module),
        "contact": String(localized: "changes.property.contact", bundle: .module),
        "phones": String(localized: "changes.property.phones", bundle: .module),
        "birthday": String(localized: "changes.property.birthday", bundle: .module),
        "relationship": String(localized: "changes.property.relationship", bundle: .module),
        "recurrence": String(localized: "changes.property.recurrence", bundle: .module)
    ]
}
