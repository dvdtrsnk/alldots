import CoreKit
import DesignSystem
import SwiftUI

/// The sharing of one project, as a sheet that can be closed and opened at any step: the invitation of a project that
/// is not shared, what the others would see before anything is sent, the progress of the move, and the people of a
/// shared project with the end of the sharing.
struct SharingScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SharingViewModel
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Init
    /// `viewModel` runs once per screen, when SwiftUI creates the state object.
    init(viewModel: @autoclosure @escaping () -> SharingViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            content
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(SharingIdentifiers.screen)
                .navigationTitle(title)
                .inlineNavigationTitle()
                .toolbar { toolbar }
                .alert(
                    Text(viewModel.confirmation?.title() ?? ""),
                    isPresented: Binding(
                        get: { viewModel.confirmation != nil },
                        set: { if !$0 { viewModel.confirmation = nil } }
                    ),
                    presenting: viewModel.confirmation
                ) { confirmation in
                    Button(role: confirmation.isDestructive ? .destructive : nil) {
                        viewModel.perform(confirmation)
                    } label: {
                        Text(verbatim: confirmation.action())
                    }
                    .accessibilityIdentifier(SharingIdentifiers.confirmationAction)
                    Button(role: .cancel) {} label: { Text("common.cancel", bundle: .module) }
                        .accessibilityIdentifier(SharingIdentifiers.confirmationCancel)
                } message: { confirmation in
                    Text(verbatim: confirmation.message())
                }
        }
        .alert(
            Text("sharing.failed", bundle: .module),
            isPresented: Binding(
                get: { viewModel.state.writeFailure != nil },
                set: { if !$0 { viewModel.dismissFailure() } }
            )
        ) {
            Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
                .accessibilityIdentifier(SharingIdentifiers.failureDismiss)
        } message: {
            Text(viewModel.state.writeFailure?.message() ?? "")
        }
        .task { await viewModel.observe() }
        .onChange(of: viewModel.isFinished) { _, finished in
            if finished { dismiss() }
        }
    }
}

// MARK: - Subviews
private extension SharingScreen {

    var title: Text {
        switch viewModel.state.phase {
        case .none: Text("sharing.start.title", bundle: .module)
        case .preview: Text("sharing.preview.title", bundle: .module)
        case .loading, .error, .preparing, .shared, .ending: Text("sharing.title", bundle: .module)
        }
    }

    @ToolbarContentBuilder var toolbar: some ToolbarContent {
        if viewModel.state.phase == .preview {
            ToolbarItem(placement: .cancellationAction) {
                Button { viewModel.back() } label: { Text("common.back", bundle: .module) }
                    .accessibilityIdentifier(SharingIdentifiers.back)
            }
        }
        ToolbarItem(placement: .confirmationAction) {
            Button { dismiss() } label: { Text("common.done", bundle: .module) }
                .accessibilityIdentifier(SharingIdentifiers.done)
        }
    }

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(
                .failure(
                    message: Text(viewModel.state.failure?.message() ?? FailureKind.message(for: nil)),
                    retry: { viewModel.retry() }
                )
            )
        case .none:
            SharingStartForm(viewModel: viewModel)
        case .preview:
            SharingPreviewForm(viewModel: viewModel)
        case .preparing:
            SharingTransferView(
                title: "sharing.preparing.title",
                message: "sharing.preparing.message",
                progress: viewModel.state.progress,
                partOf: viewModel.state.isPartOfShared ? viewModel.state.projectName : nil
            )
        case .shared:
            SharingPeopleForm(viewModel: viewModel)
        case .ending:
            SharingTransferView(
                title: "sharing.ending.title",
                message: "sharing.ending.message",
                progress: viewModel.state.progress,
                partOf: viewModel.state.isPartOfShared ? viewModel.state.projectName : nil
            )
        }
    }
}

// MARK: - Preview
#Preview {
    SharingScreen(
        viewModel: SharingViewModel(
            model: ScriptedProjectSharingScreenModel(
                state: ProjectSharingState(
                    phase: .shared,
                    projectName: "Jarní oprava chalupy",
                    people: [
                        ProjectPersonRow(userId: "u1", name: "Jana", role: .owner),
                        ProjectPersonRow(userId: "u2", name: "petr@example.com", role: .editor)
                    ],
                    invitations: [
                        ProjectPendingInvitationRow(id: "i1", email: "a@example.com", role: .viewer)
                    ]
                )
            ),
            router: PreviewSharingRouter()
        )
    )
}
