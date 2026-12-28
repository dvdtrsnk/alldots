import CoreKit
import SwiftUI

/// Owns the invitations around a list that may show none of them: a section without a row is not on screen, so the
/// observer and the alert are on the list around it.
struct ProjectInvitationsHost<Content: View>: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: ProjectInvitationsViewModel
    private let style: ProjectInvitationsStyle
    private let content: @MainActor (AnyView) -> Content

    // MARK: - Init
    init(
        viewModel: @autoclosure @escaping () -> ProjectInvitationsViewModel,
        style: ProjectInvitationsStyle,
        content: @escaping @MainActor (AnyView) -> Content
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.style = style
        self.content = content
    }

    // MARK: - Body
    var body: some View {
        content(AnyView(ProjectInvitationsSection(viewModel: viewModel, style: style)))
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
            // The card shows everything only until the person leaves the screen.
            .onDisappear { viewModel.collapse() }
    }
}
