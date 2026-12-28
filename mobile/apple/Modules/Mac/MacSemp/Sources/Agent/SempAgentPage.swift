import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The agent of one project: its instructions (AGENT.md), what Semp does that they do not agree with, the tools it may
/// use, its automatic tasks and its latest runs.
struct SempAgentPage: View {

    // MARK: - Dependencies
    private let projectId: String
    private let spaceId: String?
    @StateObject private var work: SempInstructionsWork.Page
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - State
    /// The part of the instructions whose field has the keyboard.
    @State private var writingSection: SempSection?

    // MARK: - Init
    init(projectId: String, spaceId: String?, models: any ScreenModelFactory) {
        self.projectId = projectId
        self.spaceId = spaceId
        _work = StateObject(wrappedValue: SempInstructionsWork.shared.page(projectId: projectId, spaceId: spaceId) {
            models.content(in: spaceId).makeSempProjectAgent(projectId: projectId)
        })
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store) { effect in
                switch effect {
                case .openThread(let threadId): navigator.follow(.semp(.thread(id: threadId)))
                case .openRun(let runId, let messageId):
                    navigator.follow(.semp(.run(id: runId, messageId: messageId, spaceId: spaceId)), plain: .peek)
                }
            }
            .macPage(
                title: String(localized: "semp.agent.title", bundle: .module), breadcrumb: breadcrumb,
                status: {
                    // A person who can only read has no way to save; the text above the instructions says so.
                    if state.canEdit || state.saveState != .failed {
                        SempSaveLabel(state: state.saveState) { store.send(.retrySave) }
                    }
                },
                actions: { EmptyView() }, menu: { EmptyView() }
            )
            .macSempSubject(state.projectName.map {
                SempTarget(kind: .project, title: $0, itemId: projectId, spaceId: spaceId)
            })
            .holdsScreen(!work.drafts.isEmpty || writingSection != nil)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSempIdentifiers.projectAgent)
            .onAppear { SempInstructionsWork.shared.open(work) }
            .onDisappear { SempInstructionsWork.shared.close(work) }
    }
}

// MARK: - Subviews
private extension SempAgentPage {

    var store: ScreenStore<SempProjectAgentState, SempProjectAgentAction, SempProjectAgentEffect> { work.store }

    var state: SempProjectAgentState { store.state }

    func send(_ action: SempProjectAgentAction) {
        switch action {
        case .setTool, .setTask: store.write(action)
        case .resolveDrift(let answer): work.answer(answer)
        // The instructions are kept by `SempInstructionsWork`.
        case .saveSection, .retrySave, .retry, .openTask, .openRun, .dismissFailure: store.send(action)
        case .acceptProposal, .discardProposal: store.write(action) { $0.answeringProposal }
        // Nothing on this page sends these.
        case .setDatabase, .task, .server: break
        }
    }

    var breadcrumb: [MacCrumb] {
        guard let name = state.projectName, placement != .peek else { return [] }
        let project = MacDestination.project(id: projectId, spaceId: spaceId)
        return [MacCrumb(name, icon: project.kindIcon, destination: project)]
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): SempFailureView(failure: failure) { store.send(.retry) }
        case .ready:
            SempPageScroll {
                VStack(alignment: .leading, spacing: 26) {
                    heading
                    if state.changeFailed { changeFailed }
                    if state.partialFailure { partialFailure }
                    if let finding = state.finding {
                        SempDriftCard(finding: finding, send: send).disabled(!state.canAnswerFinding)
                    }
                    if let proposed = state.proposed {
                        SempProposalCard(
                            proposal: proposed,
                            isAnswering: state.answeringProposal,
                            isBlocked: !work.drafts.isEmpty || state.saveState == .saving
                        ) { send($0 ? .acceptProposal : .discardProposal) }
                    }
                    instructions
                    if !state.servers.isEmpty { tools }
                    tasks
                    if !state.runs.isEmpty { runs }
                }
            }
        }
    }

    var heading: some View {
        HStack(spacing: 12) {
            MacPageIconView(MacDestination.semp().kindIcon, size: 38)
            VStack(alignment: .leading, spacing: 1) {
                Text("semp.agent.heading", bundle: .module).font(MacTypography.sectionTitle)
                if let name = state.projectName {
                    Text(verbatim: name).font(MacTypography.body).foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    var changeFailed: some View {
        HStack {
            SempProblemLabel(String(localized: "semp.agent.changeFailed", bundle: .module))
            Spacer()
            Button { store.send(.dismissFailure) } label: { Text("semp.action.dismiss", bundle: .module) }
                .macButton(.second())
        }
        .padding(12)
        .sempCard(tint: Theme.Colors.destructive)
        .accessibilityIdentifier(MacSempIdentifiers.agentChangeFailed)
    }

    var partialFailure: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.Colors.sempWaiting)
            Text("semp.agent.partial", bundle: .module).font(MacTypography.body)
            Spacer()
            Button { store.send(.retry) } label: { Text("semp.action.retry", bundle: .module) }
                .macButton(.second())
        }
        .padding(12)
        .sempCard(tint: Theme.Colors.sempWaiting)
    }

    var instructions: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("semp.agent.instructions", bundle: .module)
                Spacer()
                Text(verbatim: "AGENT.md").foregroundStyle(.tertiary)
            }
            .font(MacTypography.groupHeader)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 2)
            if !state.canEdit, state.saveState == .failed {
                SempProblemLabel(String(localized: "semp.agent.instructions.unsaved", bundle: .module))
            }
            ForEach(SempSection.allCases, id: \.self) { section in
                SempSectionEditor(
                    section: section,
                    // A kept page did not follow its model while it was closed; its published state would arrive late
                    // and take the place of the unsaved words in the field.
                    text: store.currentState.sections.text(of: section),
                    written: work.written(in: section),
                    isEditable: state.canEdit,
                    write: { work.write($0, in: section, over: $1) },
                    save: { work.flush() },
                    leave: { work.leave(section) },
                    writing: { isWriting in
                        if isWriting {
                            writingSection = section
                        } else if writingSection == section {
                            writingSection = nil
                        }
                    }
                )
                .onAppear { work.begin(section) }
            }
        }
    }

    var tasks: some View {
        SempSectionBox(
            footer: Text(spaceId == nil ? "semp.agent.tasks.footer" : "semp.agent.tasks.footer.space", bundle: .module)
        ) {
            Text("semp.agent.tasks", bundle: .module)
        } content: {
            if state.tasks.isEmpty {
                Text("semp.agent.tasks.none", bundle: .module)
                    .font(MacTypography.body)
                    .foregroundStyle(.tertiary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
            }
            ForEach(state.tasks) { task in
                if task.id != state.tasks.first?.id { SempRowDivider() }
                SempTaskRowView(task: task, canEdit: state.canEdit, send: send)
            }
        }
    }

    var runs: some View {
        SempSectionBox {
            Text("semp.agent.runs", bundle: .module)
        } content: {
            VStack(spacing: 1) {
                ForEach(state.runs) { run in
                    SempAgentRunView(run: run, spaceId: spaceId) { store.send(.openRun(rowId: run.id)) }
                }
            }
            .padding(4)
        }
    }
}

// MARK: - Tools
private extension SempAgentPage {

    var tools: some View {
        SempSectionBox(
            footer: Text(spaceId == nil ? "semp.agent.tools.footer" : "semp.agent.tools.footer.space", bundle: .module)
        ) {
            HStack {
                Text("semp.agent.tools", bundle: .module)
                Spacer()
                Text(verbatim: toolCount).foregroundStyle(.tertiary)
            }
        } content: {
            ForEach(state.servers) { server in
                if server.id != state.servers.first?.id { Divider().opacity(0.7) }
                serverHeader(server)
                ForEach(server.tools) { tool in
                    SempRowDivider()
                    toolRow(tool).opacity(server.online ? 1 : 0.55)
                }
            }
        }
    }

    var toolCount: String {
        let all = state.servers.flatMap(\.tools)
        return String(
            format: String(localized: "semp.agent.tools.count", bundle: .module),
            locale: .current,
            all.count(where: \.granted),
            all.count
        )
    }

    func serverHeader(_ server: SempToolServer) -> some View {
        HStack(spacing: 6) {
            Text(verbatim: server.name).font(MacTypography.body.weight(.semibold))
            Spacer()
            Circle()
                .fill(server.online ? Theme.Colors.sempSuccess : Color.secondary.opacity(0.5))
                .frame(width: 6, height: 6)
            Text(server.online ? "semp.agent.server.online" : "semp.agent.server.offline", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 14)
        .frame(height: 34)
        .accessibilityElement(children: .combine)
    }

    func toolRow(_ tool: SempToolRow) -> some View {
        Toggle(isOn: Binding(
            get: { tool.granted },
            set: { send(.setTool(registrationId: tool.registrationId, granted: $0)) }
        )) {
            HStack(spacing: 8) {
                Text(verbatim: tool.label)
                if tool.requiresApproval {
                    Text("semp.agent.tool.asks", bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(.tertiary)
                }
                Spacer(minLength: 0)
            }
        }
        .toggleStyle(.switch)
        .controlSize(.mini)
        .disabled(!state.canEdit)
        .font(MacTypography.body)
        .padding(.horizontal, 14)
        .frame(minHeight: 32)
        .accessibilityIdentifier(MacSempIdentifiers.toolPrefix + tool.registrationId)
    }
}

/// How the saving of the instructions stands, in the header of the page.
private struct SempSaveLabel: View {

    // MARK: - Dependencies
    let state: SempSaveState
    let retry: () -> Void

    // MARK: - Body
    var body: some View {
        Group {
            switch state {
            case .idle: EmptyView()
            case .saving: Text("semp.agent.save.saving", bundle: .module).foregroundStyle(.secondary)
            case .saved: Text("semp.agent.save.saved", bundle: .module).foregroundStyle(.tertiary)
            case .failed:
                Button(action: retry) {
                    Text("semp.agent.save.failed", bundle: .module).foregroundStyle(Theme.Colors.destructive)
                }
                .macButton(.quiet)
            case .conflict: Text("semp.agent.save.conflict", bundle: .module).foregroundStyle(Theme.Colors.sempWaiting)
            }
        }
        .font(MacTypography.caption)
        .lineLimit(1)
        .fixedSize()
        .padding(.horizontal, 6)
        .accessibilityIdentifier(MacSempIdentifiers.agentSave)
    }
}

/// Something Semp does that the instructions do not agree with, with the ways to settle it.
private struct SempDriftCard: View {

    // MARK: - Dependencies
    let finding: SempFinding
    let send: (SempProjectAgentAction) -> Void

    // MARK: - Body
    var body: some View {
        let color = finding.blocking ? Theme.Colors.destructive : Theme.Colors.sempWaiting
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 7) {
                Circle().fill(color).frame(width: 7, height: 7)
                Text("semp.agent.drift.title", bundle: .module).font(MacTypography.body.weight(.semibold))
            }
            Text(verbatim: finding.claim)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                if finding.canAllow {
                    Button { send(.resolveDrift(.allow)) } label: { Text("semp.agent.drift.allow", bundle: .module) }
                        .macButton(.primary)
                        .accessibilityIdentifier(MacSempIdentifiers.driftAllow)
                }
                if finding.canForbid {
                    Button { send(.resolveDrift(.forbid)) } label: { Text("semp.agent.drift.forbid", bundle: .module) }
                        .macButton(.second())
                        .accessibilityIdentifier(MacSempIdentifiers.driftForbid)
                }
                Button { send(.resolveDrift(.dismiss)) } label: { Text("semp.agent.drift.dismiss", bundle: .module) }
                    .macButton(.second())
                    .accessibilityIdentifier(MacSempIdentifiers.driftDismiss)
            }
            .padding(.top, 6)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sempCard(tint: color)
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sempProjectAgent = { _ in
        ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(
            phase: .ready, projectName: "Web",
            sections: SempSections(purpose: "Help with the web.", allowed: "", notAllowed: "", general: ""),
            servers: [SempToolServer(id: "s1", name: "Alldots", online: true, tools: [
                SempToolRow(registrationId: "g1", label: "Create a task", requiresApproval: true, granted: true)
            ])],
            tasks: [SempTaskRow(
                id: "h1", name: "Morning overview", ruleLabel: "Every day at 7:00", enabled: true, threadId: "t1",
                lastAt: "2026-12-21T07:00:00Z", lastFailed: false, lastWaiting: false, lastErrorSummary: nil,
                task: "Send the overview.", rule: nil, canRun: true
            )]
        ))
    }
    return SempAgentPage(projectId: "p1", spaceId: nil, models: models).frame(width: 760, height: 860)
}
