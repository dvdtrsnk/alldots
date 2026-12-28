import CoreKit
import DesignSystem
import SwiftUI

/// The sheet that adds the thread to a shared project the person may edit: the open ones, each shown by its path, with
/// a search over them. A tap on a project asks the shared ViewModel, which closes the sheet and asks the person to confirm.
struct MailSpacePickerSheet: View {

    // MARK: - Dependencies
    let state: MailThreadSpaceState
    let send: (MailThreadSpaceAction) -> Void

    // MARK: - State
    @State private var query = ""

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                projectSection
                if let failure = picker.failure { MailSpaceFailureSection(failure: failure) }
            }
            .formStyle(.grouped)
            .searchable(text: $query)
            .navigationTitle(Text("mail.space.picker.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                PlainToolbarItem(placement: .cancellationAction) {
                    Button { send(.closePicker) } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(Text("mail.space.close", bundle: .module))
                        .accessibilityIdentifier(MailIdentifiers.spacePickerClose)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MailIdentifiers.spacePicker)
    }
}

// MARK: - Subviews
private extension MailSpacePickerSheet {

    /// The choice, empty while the closed sheet leaves the screen.
    var picker: MailSpacePicker { state.picker ?? MailSpacePicker() }

    var projectSection: some View {
        Section {
            switch picker.projectsPhase {
            case .idle, .loading:
                ProgressView().frame(maxWidth: .infinity)
            case .failed:
                Text("mail.space.picker.failed", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                Button { send(.retryProjects) } label: { Text("mail.space.picker.retry", bundle: .module) }
                    .listRowButton()
                    .accessibilityIdentifier(MailIdentifiers.spacePickerRetry)
            case .ready where picker.projects.isEmpty:
                Text("mail.space.picker.empty", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            case .ready:
                ForEach(picker.projects.filter { ProjectPath.matches($0.path, search: query) }) { project in
                    row(project)
                }
            }
        } footer: {
            Text("mail.space.picker.footer", bundle: .module)
        }
    }

    func row(_ project: ProjectRef) -> some View {
        let isLinked = state.links.contains {
            $0.project.spaceId == project.spaceId && $0.project.projectId == project.id
        }
        return Button {
            if let spaceId = project.spaceId { send(.link(spaceId: spaceId, projectId: project.id)) }
        } label: {
            HStack {
                HStack(spacing: 4) {
                    Text(verbatim: ProjectPath.text(project.path))
                        .foregroundStyle(.primary)
                        .accessibilityLabel(Text(verbatim: project.path.joined(separator: ", ")))
                    if project.isShared { SharedProjectMark() }
                }
                Spacer(minLength: 0)
                if isLinked { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent) }
            }
        }
        .listRowButton()
        .disabled(state.writingLink || isLinked)
        .accessibilityAddTraits(isLinked ? .isSelected : [])
        .accessibilityIdentifier(MailIdentifiers.spacePickerProjectPrefix + project.id)
    }
}

// MARK: - Preview
#Preview("Projects") {
    MailSpacePickerSheet(state: PreviewMail.linking, send: { _ in })
}

#Preview("Refused") {
    MailSpacePickerSheet(state: PreviewMail.linkRefused, send: { _ in })
}
