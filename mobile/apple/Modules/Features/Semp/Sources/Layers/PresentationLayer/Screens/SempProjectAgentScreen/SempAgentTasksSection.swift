import CoreKit
import DesignSystem
import SwiftUI

/// The automatic tasks of the agent with how their last run went. A person who may edit them switches one, runs one
/// now, and opens the form of one or of a new one.
struct SempAgentTasksSection: View {

    // MARK: - Dependencies
    let state: SempProjectAgentState
    let send: (SempProjectAgentAction) -> Void

    // MARK: - Body
    var body: some View {
        Section {
            ForEach(state.tasks) { task in row(task) }
            if state.canEdit {
                Button { send(.task(.openForm(taskId: nil))) } label: {
                    Label { Text("semp.agent.task.add", bundle: .module) } icon: { Image(systemName: "plus") }
                }
                .listRowButton()
                .accessibilityIdentifier(SempIdentifiers.taskAdd)
            }
        } header: {
            Text("semp.agent.tasks", bundle: .module)
        } footer: {
            Text(state.inSpace ? "semp.agent.tasks.footer.space" : "semp.agent.tasks.footer", bundle: .module)
        }
    }
}

// MARK: - Subviews
private extension SempAgentTasksSection {

    func row(_ task: SempTaskRow) -> some View {
        HStack {
            if task.threadId == nil {
                texts(task)
            } else {
                Button { send(.openTask(taskId: task.id)) } label: { texts(task) }.buttonStyle(.plain)
            }
            Spacer()
            if state.canEdit {
                menu(task)
                toggle(task)
            } else {
                Text(task.enabled ? "semp.agent.task.on" : "semp.agent.task.off", bundle: .module)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    func texts(_ task: SempTaskRow) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(task.name)
            Text(task.ruleLabel).font(.caption).foregroundStyle(.secondary)
            Text(lastText(task))
                .font(.caption)
                .foregroundStyle(task.lastFailed ? Theme.Colors.destructive : .secondary)
            if let start = startText(task.start) {
                Text(start, bundle: .module).font(.caption).foregroundStyle(Theme.Colors.sempWaiting)
            }
        }
    }

    func menu(_ task: SempTaskRow) -> some View {
        Menu {
            Button { send(.task(.run(taskId: task.id))) } label: {
                Label { Text("semp.agent.task.run", bundle: .module) } icon: { Image(systemName: "play") }
            }
            .disabled(!task.canRun || task.start == .starting)
            Button { send(.task(.openForm(taskId: task.id))) } label: {
                Label { Text("semp.agent.task.edit", bundle: .module) } icon: { Image(systemName: "pencil") }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel(Text("semp.agent.task.actions", bundle: .module))
        .accessibilityIdentifier(SempIdentifiers.taskMenuPrefix + task.id)
    }

    func toggle(_ task: SempTaskRow) -> some View {
        Toggle(
            isOn: Binding(
                get: { task.enabled },
                set: { send(.setTask(taskId: task.id, enabled: $0)) }
            )
        ) {
            Text(task.name)
        }
        .labelsHidden()
        .accessibilityIdentifier(SempIdentifiers.taskPrefix + task.id)
    }

    func startText(_ start: SempTaskStart) -> LocalizedStringKey? {
        switch start {
        case .idle: nil
        case .starting: "semp.agent.task.starting"
        case .started: "semp.agent.task.started"
        case .alreadyRunning: "semp.agent.task.alreadyRunning"
        }
    }

    func lastText(_ task: SempTaskRow) -> String {
        guard let last = task.lastAt, let ago = SempTime.started(last) else {
            return String(localized: "semp.agent.task.never", bundle: .module)
        }
        if task.lastFailed {
            return String(
                format: String(localized: "semp.agent.task.failed", bundle: .module),
                locale: .current,
                ago,
                task.lastErrorSummary ?? ""
            )
        }
        if task.lastWaiting {
            return String(format: String(localized: "semp.agent.task.waiting", bundle: .module), locale: .current, ago)
        }
        return String(format: String(localized: "semp.agent.task.ok", bundle: .module), locale: .current, ago)
    }
}
