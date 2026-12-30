import CoreKit
import DesignSystem
import NoteEditor
import SwiftUI

/// What one reply did to one item, drawn as the item's page with the changed blocks and properties tinted, and the
/// buttons that take it back or end the review.
struct SempReviewScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SempReviewViewModel

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> SempReviewViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("semp.review.title", bundle: .module))
            .inlineNavigationTitle()
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(SempIdentifiers.review)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension SempReviewScreen {

    var state: SempReviewState {
        viewModel.state
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(.failure(
                message: Text(FailureKind.sempMessage(for: failure)), retry: { viewModel.send(.retry) }
            ))
        case .ready:
            page
        }
    }

    var page: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                Text(state.title ?? String(localized: "semp.chip.gone", bundle: .module))
                    .font(.title.bold())
                    .strikethrough(state.change == .deleted)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(titleTint, in: RoundedRectangle(cornerRadius: 6))
                    .padding(.bottom, 8)
                if !state.fields.isEmpty { fields.padding(.bottom, 12) }
                ForEach(state.blocks) { block in blockRow(block) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { bar }
    }

    var titleTint: Color {
        switch state.change {
        case .created: SempReviewTint.color(.added)
        case .deleted: SempReviewTint.color(.removed)
        case .updated, .restored, .revised, .none: .clear
        }
    }

    var fields: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(state.fields) { field in
                VStack(alignment: .leading, spacing: 2) {
                    Text(field.label).font(.caption).foregroundStyle(.secondary)
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        value(field.before, mark: .removed)
                        Image(systemName: "arrow.right").imageScale(.small).foregroundStyle(.tertiary)
                        value(field.after, mark: .added)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.horizontal, 6)
    }

    func value(_ text: String?, mark: SempReviewBlockMark) -> some View {
        Text(text ?? String(localized: "semp.review.empty", bundle: .module))
            .font(.subheadline)
            .strikethrough(mark == .removed && text != nil)
            .foregroundStyle(text == nil ? Color.secondary : Color.primary)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(SempReviewTint.color(mark), in: RoundedRectangle(cornerRadius: 6))
    }

    func blockRow(_ block: SempReviewBlock) -> some View {
        NoteReviewBlockView(block: block.block, struck: block.mark == .removed)
            .padding(.horizontal, 6)
            .background(SempReviewTint.color(block.mark), in: RoundedRectangle(cornerRadius: 6))
            .accessibilityElement(children: .combine)
            .accessibilityValue(SempReviewTint.name(block.mark))
            .accessibilityIdentifier(SempIdentifiers.reviewBlockPrefix + block.id)
    }

    var bar: some View {
        VStack(spacing: 8) {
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
            Label {
                Text("semp.review.banner", bundle: .module)
            } icon: {
                Image(systemName: "sparkles")
            }
            .font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 10) {
                Spacer(minLength: 0)
                undo
                Button { viewModel.send(.done) } label: { Text("semp.review.done", bundle: .module) }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier(SempIdentifiers.reviewDone)
            }
        }
        .padding(12)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 22))
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.bottom, Theme.Spacing.small)
    }

    func note(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(Theme.Colors.sempWaiting)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder var undo: some View {
        if state.isReverting {
            ProgressView().accessibilityLabel(Text("semp.undo.undoing", bundle: .module))
        } else if state.isReverted {
            Text("semp.change.reverted", bundle: .module).font(.subheadline).foregroundStyle(.secondary)
        } else if state.canRevert {
            Button { viewModel.send(.revert) } label: { Text("semp.undo.action", bundle: .module) }
                .buttonStyle(.bordered)
                .accessibilityIdentifier(SempIdentifiers.reviewUndo)
        }
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        SempReviewScreen(
            viewModel: SempReviewViewModel(
                model: ScriptedSempReviewScreenModel(state: SempReviewState.preview),
                router: PreviewSempRouter()
            )
        )
    }
}

// MARK: - Preview data
extension SempReviewState {

    /// A review with a block of every mark, for previews.
    static var preview: SempReviewState {
        SempReviewState(
            phase: .ready,
            title: "Release plan",
            change: .updated,
            fields: [SempReviewField(key: "status", label: "Status", before: "Todo", after: "Done")],
            blocks: [
                SempReviewBlock(mark: .same, block: NoteEditorBlock(id: "1", type: .heading2,
                                                                    runs: [NoteEditorRun("Steps")])),
                SempReviewBlock(mark: .added, block: NoteEditorBlock(id: "2", type: .todo,
                                                                     runs: [NoteEditorRun("Write release notes")])),
                SempReviewBlock(mark: .changed, block: NoteEditorBlock(id: "3", type: .text,
                                                                       runs: [NoteEditorRun("Ship on Friday.")])),
                SempReviewBlock(mark: .removed, block: NoteEditorBlock(id: "4", type: .text,
                                                                       runs: [NoteEditorRun("Ship on Monday.")]))
            ],
            canRevert: true
        )
    }
}
