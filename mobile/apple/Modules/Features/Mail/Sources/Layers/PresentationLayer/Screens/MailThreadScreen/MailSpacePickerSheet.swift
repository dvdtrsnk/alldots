import CoreKit
import DesignSystem
import SwiftUI

/// The sheet that links the thread to a project of a space the person owns: the space, then one of its open projects,
/// each shown by its path. A tap on a project links the thread; the shared ViewModel closes the sheet once the server
/// wrote the link, and says here why it did not.
struct MailSpacePickerSheet: View {

    // MARK: - Dependencies
    let state: MailThreadSpaceState
    let send: (MailThreadSpaceAction) -> Void

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                spaceSection
                projectSection
                if let failure = picker.failure { MailSpaceFailureSection(failure: failure) }
            }
            .formStyle(.grouped)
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

    var spaceSection: some View {
        Section {
            Picker(selection: spaceId) {
                if picker.spaceId == nil {
                    Text("mail.space.picker.none", bundle: .module).tag(String?.none)
                }
                ForEach(state.spaces) { space in Text(verbatim: space.name).tag(String?.some(space.id)) }
            } label: {
                Text("mail.space.picker.space", bundle: .module)
            }
            .disabled(state.writingLink)
            .accessibilityIdentifier(MailIdentifiers.spacePickerSpace)
        } footer: {
            Text("mail.space.picker.footer", bundle: .module)
        }
    }

    @ViewBuilder var projectSection: some View {
        if picker.spaceId != nil {
            Section {
                switch picker.projectsPhase {
                case .idle, .loading:
                    ProgressView().frame(maxWidth: .infinity)
                case .failed:
                    Text("mail.space.picker.failed", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                case .ready where picker.projects.isEmpty:
                    Text("mail.space.picker.empty", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                case .ready:
                    ForEach(picker.projects) { project in row(project) }
                }
            } header: {
                Text("mail.space.picker.project", bundle: .module)
            }
        }
    }

    func row(_ project: ProjectRef) -> some View {
        let isLinked = state.link?.project == picker.spaceId.map {
            MailSpaceProjectRef(spaceId: $0, projectId: project.id)
        }
        return Button { send(.link(projectId: project.id)) } label: {
            HStack {
                Text(verbatim: ProjectPath.text(project.path)).foregroundStyle(.primary)
                Spacer(minLength: 0)
                if isLinked { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent) }
            }
        }
        .listRowButton()
        .disabled(state.writingLink)
        .accessibilityLabel(Text(verbatim: project.path.joined(separator: ", ")))
        .accessibilityAddTraits(isLinked ? .isSelected : [])
        .accessibilityIdentifier(MailIdentifiers.spacePickerProjectPrefix + project.id)
    }

    var spaceId: Binding<String?> {
        Binding(get: { picker.spaceId }, set: { if let id = $0 { send(.chooseSpace(id)) } })
    }
}

// MARK: - Preview
#Preview("Projects") {
    MailSpacePickerSheet(state: PreviewMail.linking, send: { _ in })
}

#Preview("Refused") {
    MailSpacePickerSheet(state: PreviewMail.linkRefused, send: { _ in })
}
