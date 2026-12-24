import CoreKit
import MacKit
import SwiftUI

/// The project of a task or an event: the store narrows the projects to what is typed.
struct DetailsProjectPicker: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    let done: () -> Void

    // MARK: - State
    /// Here and not beside the field, which goes while the projects are loaded again.
    @State private var search = ""

    // MARK: - Body
    var body: some View {
        ChoicesGate(phase: state.choices, retry: { send(.loadChoices) }, content: {
            VStack(alignment: .leading, spacing: 0) {
                ProjectPicker(
                    search: $search,
                    answered: state.projectSearch,
                    choices: choices,
                    isPicked: { $0 == state.project?.id },
                    pick: { id in
                        send(.selectProject(id))
                        done()
                    }
                )
                if let hint {
                    Divider()
                    HintText(text: Text(hint, bundle: .module)).padding(12)
                }
            }
        })
        .task { send(.loadChoices) }
        .onChange(of: search) { _, text in send(.searchProjects(text)) }
        .onDisappear { send(.searchProjects("")) }
    }

    /// What picking a project brings besides the project itself.
    private var hint: LocalizedStringKey? {
        if state.projectLink?.state == .inherited { return "details.project.hintLinked" }
        return state.kind == .event ? "details.project.hint" : nil
    }

    private var choices: [ProjectChoice] {
        let projects = state.projectChoices.map { ProjectChoice($0) }
        guard state.projectSearch.isEmpty else { return projects }
        return [ProjectChoice(nil, title: String(localized: "details.noProject", bundle: .module))] + projects
    }
}
