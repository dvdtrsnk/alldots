import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The tasks made from a conversation, each with its date, its project and its people, and the button that asks Semp
/// for the next one. A task opens in its details, where it is ticked off and changed.
struct MailTasksSection: View {

    // MARK: - Dependencies
    let state: MailThreadState
    var canAdd = true
    let send: (MailThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text("mail.tasks.title", bundle: .module)
                    .font(MacTypography.bodyStrong)
                    .accessibilityAddTraits(.isHeader)
                Image(systemName: "info.circle")
                    .font(.system(size: 11))
                    .foregroundStyle(.tertiary)
                    .help(mailText("mail.tasks.footer"))
                    .accessibilityLabel(Text("mail.tasks.footer", bundle: .module))
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 4)
            ForEach(state.tasks) { task in row(task) }
            if canAdd {
                Button { send(.addTask) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "plus").font(.system(size: 11, weight: .semibold)).frame(width: 18)
                        Text(state.creatingTask ? "mail.tasks.adding" : "mail.tasks.add", bundle: .module)
                        Spacer(minLength: 0)
                    }
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .frame(height: MacMetrics.rowHeight)
                    .macRow()
                }
                .buttonStyle(.plain)
                .disabled(state.creatingTask)
                .accessibilityIdentifier(MacMailIdentifiers.addTask)
            }
            if !projects.isEmpty || state.space.madeTask != nil || state.space.taskForm != nil { sharedProjects }
        }
    }
}

// MARK: - Subviews
private extension MailTasksSection {

    /// The linked projects a task can be made in.
    var projects: [MailSpaceProjectView] { state.space.links.filter(\.usable) }

    var sharedProjects: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("mail.space.tasks", bundle: .module)
                .font(MacTypography.bodyStrong)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 6)
                .padding(.top, 12)
            if let made = state.space.madeTask { madeRow(made) }
            ForEach(projects, id: \.project) { project in
                Button { send(.space(.openTaskForm(project.project))) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "plus").font(.system(size: 11, weight: .semibold)).frame(width: 18)
                        Text(verbatim: mailText("mail.space.task.add", project.title))
                        Spacer(minLength: 0)
                    }
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .frame(height: MacMetrics.rowHeight)
                    .macRow()
                }
                .buttonStyle(.plain)
                .disabled(state.space.creatingTask || state.space.writingLink)
                .accessibilityIdentifier(MacMailIdentifiers.spaceTaskAdd + "." + project.project.projectId)
            }
        }
        .macPopover(isPresented: isMakingTask, width: 320) {
            if let form = state.space.taskForm {
                MailProjectTaskForm(form: form, isCreating: state.space.creatingTask, send: send)
            }
        }
    }

    var isMakingTask: Binding<Bool> {
        Binding(
            get: { state.space.taskForm != nil },
            set: { if !$0 && state.space.taskForm != nil { send(.space(.closeTaskForm)) } }
        )
    }

    func madeRow(_ made: MailSpaceMadeTask) -> some View {
        Button { send(.open(.inSpace(made.item))) } label: {
            HStack(spacing: 8) {
                Image(systemName: "checkmark").frame(width: 18)
                Text(verbatim: made.name).lineLimit(1)
                Spacer(minLength: 0)
                Text(verbatim: made.spaceName.map { mailText("mail.space.task.madeIn", $0) }
                    ?? mailText("mail.space.task.made"))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .font(MacTypography.body)
            .padding(.horizontal, 6)
            .frame(height: MacMetrics.rowHeight)
            .macRow()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacMailIdentifiers.spaceTaskMade)
    }

    func row(_ task: MailTaskItem) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 14))
                .foregroundStyle(task.done ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.secondary))
                .frame(width: 18)
                .allowsHitTesting(false)
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: task.name)
                        .font(MacTypography.body)
                        .strikethrough(task.done)
                        .foregroundStyle(task.done ? .secondary : .primary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Text(verbatim: MailFormatting.dueDay(task.date) ?? mailText("mail.tasks.noDate"))
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize()
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                HStack(spacing: 6) {
                    MailLinkChip(text: task.project.text ?? mailText("mail.thread.noProject"), link: task.project.link)
                    MailLinkChip(text: people(task), link: task.peopleLink)
                }
            }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 7)
        // The row is one button under its texts, so that the chips keep clicks of their own.
        .background {
            Button { send(.open(.task(taskId: task.id))) } label: {
                Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity).macRow()
            }
            .buttonStyle(.plain)
            .help(task.name)
            .accessibilityLabel(Text(verbatim: task.name))
            .accessibilityIdentifier(MacMailIdentifiers.taskPrefix + task.id)
        }
    }

    /// The people of the conversation the task follows: none, the name of one, or how many.
    func people(_ task: MailTaskItem) -> String {
        switch task.peopleNames.count {
        case 0: mailText("mail.tasks.nobody")
        case 1: task.peopleNames[0]
        default: mailText("mail.tasks.people", task.peopleNames.count)
        }
    }
}
