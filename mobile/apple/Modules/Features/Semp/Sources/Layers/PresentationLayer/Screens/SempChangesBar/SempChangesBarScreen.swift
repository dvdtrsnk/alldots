import CoreKit
import DesignSystem
import SwiftUI

/// The bar over a page that shows what a reply changed in it: the changed properties, and the buttons that take the
/// reply back or take the marks off. It takes no room while no page shows changes.
struct SempChangesBarScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SempChangesBarViewModel

    /// The item whose page is in front.
    private let itemId: String?

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> SempChangesBarViewModel, itemId: String?) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.itemId = itemId
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            if viewModel.isOver(itemId) { bar }
        }
        .animation(.snappy(duration: 0.25), value: state.phase)
        .onChange(of: itemId) { before, _ in viewModel.left(before) }
        .task { await viewModel.observe() }
    }
}

// MARK: - Properties listed
extension SempChangesBarScreen {

    static let shownFields = 4

    /// The line under the list that says how many of `count` changed properties it leaves out; nil when it shows all.
    static func moreFields(_ count: Int, bundle: Bundle) -> String? {
        guard count > shownFields else { return nil }
        return String(
            format: String(localized: "semp.review.more", bundle: bundle), locale: .current, count - shownFields
        )
    }
}

// MARK: - Subviews
private extension SempChangesBarScreen {

    var state: SempReviewState {
        viewModel.state
    }

    var bar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Label {
                    Text("semp.review.banner", bundle: .module)
                } icon: {
                    Image(systemName: "sparkles")
                }
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                Spacer(minLength: 0)
                leading
                Button { viewModel.send(.done) } label: { Text("semp.review.done", bundle: .module) }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier(SempIdentifiers.reviewDone)
            }
            fields
            if state.conflicts > 0 {
                note(String(
                    format: String(localized: "semp.undo.conflicts", bundle: .module),
                    locale: .current,
                    state.conflicts
                ))
            }
            if state.revertFailed {
                note(String(localized: "semp.review.revertFailed", bundle: .module))
            }
        }
        .padding(12)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 22))
        .padding(.horizontal, Theme.Spacing.medium)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SempIdentifiers.review)
    }

    /// Undo, what stands for it while it runs, or the way out of a failed read.
    @ViewBuilder var leading: some View {
        if state.phase == .loading || state.isReverting {
            ProgressView()
        } else if case .failure = state.phase {
            Button { viewModel.send(.retry) } label: { Image(systemName: "arrow.clockwise") }
                .buttonStyle(.bordered)
                .accessibilityLabel(Text("semp.review.retry", bundle: .module))
        } else if state.isReverted {
            Text("semp.change.reverted", bundle: .module).font(.subheadline).foregroundStyle(.secondary)
        } else if state.canRevert {
            Button { viewModel.send(.revert) } label: { Text("semp.review.undo", bundle: .module) }
                .buttonStyle(.bordered)
                .fixedSize()
                .accessibilityIdentifier(SempIdentifiers.reviewUndo)
        }
    }

    /// The properties have no place in the page's text, so the bar lists them.
    @ViewBuilder var fields: some View {
        ForEach(state.fields.prefix(Self.shownFields)) { field in
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(field.label).foregroundStyle(.secondary)
                value(field.before, color: Color.red.opacity(0.14), struck: true)
                Image(systemName: "arrow.right").imageScale(.small).foregroundStyle(.tertiary)
                value(field.after, color: Color.blue.opacity(0.18), struck: false)
            }
            .font(.footnote)
            .lineLimit(1)
            .accessibilityElement(children: .combine)
        }
        if let more = Self.moreFields(state.fields.count, bundle: .module) {
            Text(verbatim: more).font(.footnote).foregroundStyle(.secondary)
        }
    }

    func value(_ text: String?, color: Color, struck: Bool) -> some View {
        Text(text ?? String(localized: "semp.review.empty", bundle: .module))
            .strikethrough(struck && text != nil)
            .padding(.horizontal, 5)
            .background(color, in: RoundedRectangle(cornerRadius: 5))
    }

    func note(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(Theme.Colors.sempWaiting)
    }
}

// MARK: - Preview
#Preview {
    SempChangesBarScreen(
        viewModel: SempChangesBarViewModel(
            model: ScriptedSempReviewScreenModel(
                state: SempReviewState(
                    phase: .ready,
                    itemId: "item",
                    fields: [SempReviewField(key: "status", label: "Status", before: "Todo", after: "Done")],
                    canRevert: true
                )
            )
        ),
        itemId: "item"
    )
}
