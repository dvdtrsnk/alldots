import CoreKit
import DesignSystem
import SwiftUI

/// The sheet that moves a personal event into a space: the space, optionally one of its projects, and whether the
/// space keeps the description and the link private. Sharing asks first, because the event leaves the personal
/// calendar in Alldots. The shared ViewModel reads the projects of the picked space and answers a refusal with its
/// reason; the screen that hosts the sheet closes it when the event moved.
struct ShareToSpaceSheet: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - State
    @State private var spaceId: String
    @State private var projectId: String?
    @State private var privateDetails = false
    @State private var confirming = false

    // MARK: - Init
    init(state: ItemDetailsState, send: @escaping (ItemDetailsAction) -> Void) {
        self.state = state
        self.send = send
        _spaceId = State(initialValue: state.sharing.spaces.first?.id ?? "")
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                spaceSection
                projectSection
                privateSection
                submitSection
            }
            .navigationTitle(Text("share.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                PlainToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(Text("details.close", bundle: .module))
                        .accessibilityIdentifier(TasksIdentifiers.shareClose)
                }
            }
            .task(id: spaceId) {
                projectId = nil
                send(.loadShareProjects(spaceId: spaceId))
            }
            .alert(
                Text("share.refusal.title", bundle: .module),
                isPresented: Binding(
                    get: { state.sharing.refusal != nil },
                    set: { if !$0 { send(.dismissShareRefusal) } }
                ),
                actions: {
                    Button(role: .cancel) { send(.dismissShareRefusal) } label: {
                        Text("tasks.notice.ok", bundle: .module)
                    }
                },
                message: { Text(state.sharing.refusal?.message ?? "") }
            )
        }
        .disabled(state.sharing.saving)
        .interactiveDismissDisabled(state.sharing.saving)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.shareSheet)
    }
}

// MARK: - Subviews
private extension ShareToSpaceSheet {

    var spaceSection: some View {
        Section {
            Picker(selection: $spaceId) {
                ForEach(state.sharing.spaces) { space in
                    Text(space.name).tag(space.id)
                }
            } label: {
                Text("share.space", bundle: .module)
            }
            .accessibilityIdentifier(TasksIdentifiers.shareSpace)
        }
    }

    @ViewBuilder var projectSection: some View {
        Section {
            switch projectsPhase {
            case .idle, .loading:
                ProgressView().frame(maxWidth: .infinity)
            case .failed:
                Text("share.projects.failed", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            case .ready:
                Picker(selection: $projectId) {
                    Text("share.noProject", bundle: .module).tag(String?.none)
                    ForEach(state.sharing.projects) { project in
                        Text(ProjectPath.text(project.path)).tag(String?.some(project.id))
                    }
                } label: {
                    Text("share.project", bundle: .module)
                }
                .accessibilityIdentifier(TasksIdentifiers.shareProject)
            }
        }
    }

    var privateSection: some View {
        Section {
            Toggle(isOn: $privateDetails) {
                Text("share.private", bundle: .module)
            }
            .accessibilityIdentifier(TasksIdentifiers.sharePrivate)
        } footer: {
            Text("share.private.hint", bundle: .module)
        }
    }

    var submitSection: some View {
        Section {
            Button { confirming = true } label: {
                Text("share.submit", bundle: .module).frame(maxWidth: .infinity)
            }
            .accessibilityIdentifier(TasksIdentifiers.shareSubmit)
            .confirmationDialog(
                Text("share.confirm.title", bundle: .module),
                isPresented: $confirming,
                titleVisibility: .visible
            ) {
                Button { share() } label: {
                    Text("share.confirm.action", bundle: .module)
                }
            } message: {
                Text("share.confirm.message", bundle: .module)
            }
        } footer: {
            if state.sharing.saving { ProgressView() }
        }
    }

    func share() {
        send(.shareToSpace(spaceId: spaceId, projectId: projectId, privateDetails: privateDetails))
    }

    /// The projects of the picked space; none are shown while the shared ViewModel still holds another space's.
    var projectsPhase: ChoicesPhase {
        state.sharing.projectsSpaceId == spaceId ? state.sharing.projectsPhase : .loading
    }
}

// MARK: - Refusal
extension EventShareRefusal {

    /// What the person is told when the server refused to move the event.
    var message: String {
        switch self {
        case .notFound: String(localized: "share.refusal.notFound", bundle: .module)
        case .spaceReadOnly: String(localized: "share.refusal.spaceReadOnly", bundle: .module)
        case .notAccountCalendar: String(localized: "share.refusal.notAccountCalendar", bundle: .module)
        case .readOnlyCalendar: String(localized: "share.refusal.readOnlyCalendar", bundle: .module)
        case .invitation: String(localized: "share.refusal.invitation", bundle: .module)
        case .linkedContent: String(localized: "share.refusal.linkedContent", bundle: .module)
        case .projectNotInSpace: String(localized: "share.refusal.projectNotInSpace", bundle: .module)
        }
    }
}

// MARK: - Preview
#Preview("Share to a space") {
    var state = ItemDetailsState.previewEvent
    state.sharing = EventSharingState(
        canShare: true,
        spaces: [ShareSpace(id: "s1", name: "Family"), ShareSpace(id: "s2", name: "Club")],
        projectsSpaceId: "s1",
        projects: [ProjectRef(id: "p1", title: "House", color: "#34C759")],
        projectsPhase: .ready
    )
    return ShareToSpaceSheet(state: state, send: { _ in })
}
