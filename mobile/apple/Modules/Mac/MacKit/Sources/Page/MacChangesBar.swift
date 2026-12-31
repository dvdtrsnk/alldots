import CoreKit
import DesignSystem
import SwiftUI

/// The bar over a page that shows what a reply of Semp changed in it: the changed properties, and the buttons that take
/// the reply back or take the marks off, which Escape does too. It takes no room while no page shows changes.
public struct MacChangesBar: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<SempReviewState, SempReviewAction, Never>

    private let shownItems: Set<String>
    private let isShownElsewhere: @MainActor (String) -> Bool

    // MARK: - Init
    /// `shownItems` are the items whose pages the window shows; the bar stands only over the marked one. The window
    /// keeps a page's screen alive after it is left, so the bar ends the marks of an item that drops out of them,
    /// unless `isShownElsewhere` says another window still shows it.
    public init(
        shownItems: Set<String>,
        isShownElsewhere: @escaping @MainActor (String) -> Bool = { _ in false },
        model: @escaping @MainActor () -> any SempReviewScreenModel
    ) {
        self.shownItems = shownItems
        self.isShownElsewhere = isShownElsewhere
        _store = StateObject(wrappedValue: ScreenStore(model()))
    }

    // MARK: - Body
    public var body: some View {
        VStack(spacing: 0) {
            if isOverMarkedPage { bar }
        }
        .animation(.snappy(duration: 0.25), value: state.phase)
        .onChange(of: shownItems) { before, after in
            for itemId in before.subtracting(after) where !isShownElsewhere(itemId) {
                store.send(.left(itemId: itemId))
            }
        }
        .observing(store, onEffect: { _ in })
    }
}

// MARK: - Properties listed
extension MacChangesBar {

    static let shownFields = 6

    /// The line under the list that says how many of `count` changed properties it leaves out; nil when it shows all.
    static func moreFields(_ count: Int, bundle: Bundle) -> String? {
        guard count > shownFields else { return nil }
        return String(
            format: String(localized: "changes.more", bundle: bundle), locale: .current, count - shownFields
        )
    }
}

// MARK: - Subviews
private extension MacChangesBar {

    var state: SempReviewState { store.state }

    var isOverMarkedPage: Bool {
        state.phase != .hidden && state.itemId.map(shownItems.contains) == true
    }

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
            // Closing the window does not call back a revert that is on its way.
            Button { store.send(.revert, keepingWhile: \.isReverting, isRefused: \.revertFailed) } label: {
                Text("changes.undo", bundle: .module)
            }
                .macButton(.second())
                .accessibilityIdentifier(MacChangesIdentifiers.undo)
        }
    }

    /// The properties have no place in the page's text, so the bar lists them.
    @ViewBuilder var fields: some View {
        if !state.fields.isEmpty {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 4) {
                ForEach(state.fields.prefix(Self.shownFields)) { field in
                    GridRow {
                        Text(verbatim: field.label)
                            .foregroundStyle(.secondary)
                        value(field)
                    }
                }
            }
            .font(MacTypography.body)
        }
        if let more = Self.moreFields(state.fields.count, bundle: .module) {
            Text(verbatim: more).font(MacTypography.body).foregroundStyle(.secondary)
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
