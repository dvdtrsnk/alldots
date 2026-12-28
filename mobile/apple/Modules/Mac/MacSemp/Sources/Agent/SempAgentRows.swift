import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// An automatic task of the project: its rule, how its last run went, and the switch. A click opens its thread.
struct SempTaskRowView: View {

    // MARK: - Dependencies
    let task: SempTaskRow
    let canEdit: Bool
    let send: (SempProjectAgentAction) -> Void
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        HStack(spacing: 10) {
            Button { send(.openTask(taskId: task.id)) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: task.name).font(MacTypography.bodyStrong)
                        Text(verbatim: task.ruleLabel).font(MacTypography.caption).foregroundStyle(.secondary)
                    }
                    Text(verbatim: lastText)
                        .font(MacTypography.caption)
                        .foregroundStyle(task.lastFailed ? Theme.Colors.destructive : Theme.Colors.secondaryText)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
                .modifier(SempRowFill(isEnabled: task.threadId != nil))
            }
            .buttonStyle(.plain)
            .allowsHitTesting(task.threadId != nil)
            .contextMenu {
                if let threadId = task.threadId {
                    SempOpenMenu(destination: .semp(.thread(id: threadId, title: task.name)), navigator: navigator)
                }
            }
            Toggle(isOn: Binding(
                get: { task.enabled },
                set: { send(.setTask(taskId: task.id, enabled: $0)) }
            )) {
                Text(verbatim: task.name)
            }
            .labelsHidden()
            .toggleStyle(.switch)
            .controlSize(.mini)
            .disabled(!canEdit)
            .accessibilityIdentifier(MacSempIdentifiers.taskPrefix + task.id)
        }
        .padding(.leading, 4)
        .padding(.trailing, 14)
        .padding(.vertical, 4)
    }

    // MARK: - Text
    private var lastText: String {
        guard let last = task.lastAt, let when = SempTime.started(last) else {
            return String(localized: "semp.agent.task.never", bundle: .module)
        }
        if task.lastFailed {
            guard let summary = task.lastErrorSummary else {
                let format = String(localized: "semp.agent.task.failed.unexplained", bundle: .module)
                return String(format: format, locale: .current, when)
            }
            let format = String(localized: "semp.agent.task.failed", bundle: .module)
            return String(format: format, locale: .current, when, summary)
        }
        let key: String.LocalizationValue = task.lastWaiting ? "semp.agent.task.waiting" : "semp.agent.task.ok"
        return String(format: String(localized: key, bundle: .module), locale: .current, when)
    }
}

/// One of the latest runs. A run of the person's own can be given to Semp: dragged onto the panel or from its context
/// menu. The chat knows no run of a shared project.
struct SempAgentRunView: View {

    // MARK: - Dependencies
    let run: SempAgentRunRow
    let spaceId: String?
    let open: () -> Void
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        if spaceId == nil {
            row.sempDraggable(target).contextMenu { menu }
        } else {
            row.contextMenu { menu }
        }
    }

    private var row: some View {
        Button(action: open) {
            HStack(spacing: 10) {
                Image(systemName: run.trigger.symbol)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(color)
                    .frame(width: 24, height: 24)
                    .background(color.opacity(0.13), in: .rect(cornerRadius: MacMetrics.Radius.small))
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: run.title).font(MacTypography.body).lineLimit(1)
                    Text(verbatim: meta)
                        .font(MacTypography.caption)
                        .foregroundStyle(run.display == .error ? Theme.Colors.destructive : .secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .macRow()
        }
        .buttonStyle(.plain)
        .help("\(run.title)\n\(meta)")
        .accessibilityIdentifier(MacSempIdentifiers.runRowPrefix + run.id)
    }

    @ViewBuilder private var menu: some View {
        SempOpenMenu(
            destination: .semp(.run(id: run.runId, messageId: run.messageId, spaceId: spaceId)), navigator: navigator
        )
        if spaceId == nil {
            Divider()
            Button { navigator.showSemp(about: [target]) } label: { Text("semp.menu.ask", bundle: .module) }
        }
    }

    // MARK: - Values
    private var target: SempTarget {
        SempTarget(kind: .run, title: run.title, meta: meta, runId: run.runId)
    }

    private var color: Color {
        switch run.display {
        case .error: Theme.Colors.destructive
        case .waitingApproval: Theme.Colors.sempWaiting
        case .running, .done: run.trigger == .tick ? Theme.Colors.sempTick : Theme.Colors.appAccent
        }
    }

    private var meta: String {
        var parts = [SempTime.started(run.startedAt) ?? run.startedAt]
        if let duration = run.durationMs { parts.append(SempTime.duration(milliseconds: duration)) }
        if let cost = run.costUsd, cost > 0 { parts.append(SempTime.cost(cost)) }
        if run.display == .waitingApproval { parts.append(String(localized: "semp.run.waiting", bundle: .module)) }
        if run.display == .error, let summary = run.errorSummary { parts.append(summary) }
        return parts.joined(separator: " · ")
    }
}
