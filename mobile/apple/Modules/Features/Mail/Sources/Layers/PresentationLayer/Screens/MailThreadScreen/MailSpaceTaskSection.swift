import CoreKit
import DesignSystem
import SwiftUI

/// What a linked thread makes in its projects: a button for each usable link that opens the sheet of a new task there,
/// and the task made last, which it offers to open.
struct MailSpaceTaskSection: View {

    // MARK: - Dependencies
    let state: MailThreadSpaceState
    let send: (MailThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        if !targets.isEmpty || state.madeTask != nil {
            VStack(alignment: .leading, spacing: Theme.Spacing.small) {
                Text("mail.space.tasks", bundle: .module)
                    .font(.title3.weight(.bold))
                    .padding(.horizontal, Theme.Spacing.small)
                    .accessibilityAddTraits(.isHeader)
                VStack(spacing: 0) {
                    if let task = state.madeTask { row(task) }
                    ForEach(targets, id: \.project) { link in
                        if state.madeTask != nil || link != targets.first { Divider().padding(.leading, 50) }
                        addButton(link)
                    }
                }
                .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
            }
        }
    }
}

// MARK: - Subviews
private extension MailSpaceTaskSection {

    var targets: [MailSpaceProjectView] { state.links.filter(\.usable) }

    func row(_ task: MailSpaceMadeTask) -> some View {
        Button { send(.open(.inSpace(task.item))) } label: {
            HStack(alignment: .top, spacing: Theme.Spacing.small + 4) {
                Image(systemName: "person.2").font(.title3).foregroundStyle(Theme.Colors.accent)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: task.name)
                    Text(verbatim: place(task)).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
                }
                Spacer(minLength: 0)
                Text("mail.space.item.open", bundle: .module).foregroundStyle(Theme.Colors.accent)
            }
            .padding(Theme.Spacing.medium)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MailIdentifiers.spaceTaskMade)
    }

    func addButton(_ link: MailSpaceProjectView) -> some View {
        Button { send(.space(.openTaskForm(link.project))) } label: {
            HStack {
                Image(systemName: "plus")
                Text(verbatim: addText(link))
                Spacer(minLength: 0)
            }
            .padding(Theme.Spacing.medium)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(state.creatingTask || state.writingLink)
        .accessibilityIdentifier(MailIdentifiers.spaceTaskAdd + "." + link.project.projectId)
    }

    func addText(_ link: MailSpaceProjectView) -> String {
        guard !state.creatingTask else { return String(localized: "mail.space.task.creating", bundle: .module) }
        let format = String(localized: "mail.space.task.add", bundle: .module)
        return String(format: format, locale: .current, link.title)
    }

    func place(_ task: MailSpaceMadeTask) -> String {
        guard let space = task.spaceName else { return String(localized: "mail.space.task.made", bundle: .module) }
        return String(format: String(localized: "mail.space.task.madeIn", bundle: .module), locale: .current, space)
    }
}

// MARK: - Preview
#Preview {
    MailSpaceTaskSection(state: PreviewMail.linked, send: { _ in }).padding()
}
