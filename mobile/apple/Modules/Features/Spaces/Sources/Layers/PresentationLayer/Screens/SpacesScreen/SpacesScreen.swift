import CoreKit
import DesignSystem
import SwiftUI

/// The spaces the person belongs to, the invitations to answer and the creation of a space.
struct SpacesScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SpacesViewModel

    // MARK: - State
    @State private var isCreating = false
    @State private var newName = ""

    // MARK: - Init
    /// `viewModel` runs once per screen, when SwiftUI creates the state object.
    init(viewModel: @autoclosure @escaping () -> SpacesViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("spaces.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button { isCreating = true } label: {
                        Label { Text("spaces.create", bundle: .module) } icon: { Image(systemName: "plus") }
                    }
                    .disabled(viewModel.state.phase != .content || viewModel.state.working)
                    .accessibilityIdentifier(SpacesIdentifiers.spacesCreate)
                }
            }
            .alert(Text("spaces.create.title", bundle: .module), isPresented: $isCreating) {
                TextField(text: $newName) { Text("spaces.create.name", bundle: .module) }
                    .accessibilityIdentifier(SpacesIdentifiers.spacesCreateName)
                Button { create() } label: { Text("spaces.create.confirm", bundle: .module) }
                    .accessibilityIdentifier(SpacesIdentifiers.spacesCreateConfirm)
                Button(role: .cancel) { newName = "" } label: { Text("common.cancel", bundle: .module) }
            } message: {
                Text("spaces.create.message", bundle: .module)
            }
            .alert(
                Text("spaces.failed", bundle: .module),
                isPresented: Binding(
                    get: { viewModel.state.writeFailure != nil },
                    set: { _ in viewModel.dismissFailure() }
                )
            ) {
                Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
            } message: {
                Text(viewModel.state.writeFailure?.message ?? "")
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(SpacesIdentifiers.spacesScreen)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension SpacesScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(
                .failure(message: Text(FailureKind.message(for: viewModel.state.failure)), retry: { viewModel.retry() })
            )
        case .content:
            list
        }
    }

    var list: some View {
        List {
            if !viewModel.state.invitations.isEmpty {
                Section {
                    ForEach(viewModel.state.invitations) { invitation in
                        invitationRow(invitation)
                    }
                } header: {
                    Text("spaces.invitations", bundle: .module)
                }
            }
            Section {
                if viewModel.state.spaces.isEmpty {
                    Text("spaces.none", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                }
                ForEach(viewModel.state.spaces) { space in
                    spaceRow(space)
                }
            } header: {
                Text("spaces.yours", bundle: .module)
            }
        }
        .disabled(viewModel.state.working)
    }

    func spaceRow(_ space: SpaceRow) -> some View {
        Button { viewModel.open(space) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: space.name).font(.body)
                    Text(space.role.title).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
                }
                Spacer(minLength: Theme.Spacing.small)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .listRowButton()
        .foregroundStyle(.primary)
        .accessibilityIdentifier(SpacesIdentifiers.spacesRowPrefix + space.id)
    }

    func invitationRow(_ invitation: SpaceInvitationOfferRow) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            Text(verbatim: invitation.spaceName).font(.body)
            Text(Self.invitedBy(invitation)).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            HStack {
                Button { viewModel.accept(invitation) } label: { Text("spaces.accept", bundle: .module) }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier(SpacesIdentifiers.spacesAcceptPrefix + invitation.id)
                Button { viewModel.decline(invitation) } label: { Text("spaces.decline", bundle: .module) }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier(SpacesIdentifiers.spacesDeclinePrefix + invitation.id)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SpacesIdentifiers.spacesInvitationPrefix + invitation.id)
    }

    static func invitedBy(_ invitation: SpaceInvitationOfferRow) -> String {
        String(
            format: String(localized: "spaces.invitedBy", bundle: .module),
            locale: .current,
            invitation.inviterName,
            invitation.role.title
        )
    }

    func create() {
        viewModel.create(name: newName)
        newName = ""
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        SpacesScreen(
            viewModel: SpacesViewModel(
                model: ScriptedSpacesScreenModel(
                    state: SpacesState(
                        phase: .content,
                        spaces: [
                            SpaceRow(id: "s1", name: "Rodina", role: .owner),
                            SpaceRow(id: "s2", name: "Tým", role: .viewer)
                        ],
                        invitations: [
                            SpaceInvitationOfferRow(id: "o1", spaceName: "Klub", inviterName: "Jana", role: .editor)
                        ]
                    )
                ),
                router: PreviewSpacesRouter()
            )
        )
    }
}
