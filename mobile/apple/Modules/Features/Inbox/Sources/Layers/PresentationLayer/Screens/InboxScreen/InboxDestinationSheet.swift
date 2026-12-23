import CoreKit
import DesignSystem
import SwiftUI

/// The sheet that chooses where a card goes: the personal tenant, or a space the person owns and then one of its open
/// projects, each shown by its path. Personal and a tap on a project end the choice; the shared ViewModel closes the
/// sheet.
struct InboxDestinationSheet: View {

    // MARK: - Dependencies
    let picker: InboxDestinationPicker
    /// Where the card goes now.
    let target: InboxSpaceTarget?
    let send: (InboxAction) -> Void

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                spaceSection
                projectSection
            }
            .formStyle(.grouped)
            .navigationTitle(Text("inbox.destination.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                PlainToolbarItem(placement: .cancellationAction) {
                    Button { send(.closeDestinations) } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(Text("inbox.destination.close", bundle: .module))
                        .accessibilityIdentifier(InboxIdentifiers.destinationClose)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(InboxIdentifiers.destinationSheet)
    }
}

// MARK: - Subviews
private extension InboxDestinationSheet {

    var spaceSection: some View {
        Section {
            row(title: Text("inbox.destination.personal", bundle: .module), isPicked: target == nil) {
                send(.pickSpace(nil))
            }
            .accessibilityIdentifier(InboxIdentifiers.destinationPersonal)
            ForEach(picker.spaces) { space in
                row(title: Text(verbatim: space.name), isPicked: target?.spaceId == space.id) {
                    send(.pickSpace(space.id))
                }
                .accessibilityIdentifier(InboxIdentifiers.destinationSpacePrefix + space.id)
            }
        } footer: {
            Text("inbox.destination.footer", bundle: .module)
        }
    }

    @ViewBuilder var projectSection: some View {
        if let spaceId = picker.spaceId {
            Section {
                switch picker.projectsPhase {
                case .idle, .loading:
                    ProgressView().frame(maxWidth: .infinity)
                case .failed:
                    Text("inbox.destination.failed", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                    Button { send(.pickSpace(spaceId)) } label: {
                        Text("inbox.destination.retry", bundle: .module)
                    }
                    .listRowButton()
                    .accessibilityIdentifier(InboxIdentifiers.destinationRetry)
                case .ready where picker.projects.isEmpty:
                    Text("inbox.destination.empty", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                case .ready:
                    ForEach(picker.projects) { project in
                        row(
                            title: Text(verbatim: ProjectPath.text(project.path)),
                            isPicked: target?.spaceId == spaceId && target?.project.id == project.id
                        ) {
                            send(.pickProject(project.id))
                        }
                        .accessibilityLabel(Text(verbatim: project.path.joined(separator: ", ")))
                        .accessibilityIdentifier(InboxIdentifiers.destinationProjectPrefix + project.id)
                    }
                }
            } header: {
                Text(projectsTitle(spaceId))
            }
        }
    }

    /// Names the space whose projects are listed, which need not be the one the card goes into.
    func projectsTitle(_ spaceId: String) -> String {
        String(
            format: String(localized: "inbox.destination.project", bundle: .module),
            locale: .current,
            picker.spaces.first { $0.id == spaceId }?.name ?? ""
        )
    }

    func row(title: Text, isPicked: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                title.foregroundStyle(.primary)
                Spacer(minLength: 0)
                if isPicked { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent) }
            }
        }
        .listRowButton()
        .accessibilityAddTraits(isPicked ? .isSelected : [])
    }
}

// MARK: - Preview
#Preview("Projects") {
    InboxDestinationSheet(
        picker: InboxPreviewData.destinations(.ready),
        target: InboxPreviewData.headedForSpace.destination?.target,
        send: { _ in }
    )
}

#Preview("Projects not read") {
    InboxDestinationSheet(picker: InboxPreviewData.destinations(.failed), target: nil, send: { _ in })
}
