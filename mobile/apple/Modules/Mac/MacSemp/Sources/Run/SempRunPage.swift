import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One run of the agent: how it started and went, what it did step by step, and what it cost. A run that is still going
/// is read again by the Kotlin ViewModel until it ends.
struct SempRunPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<SempRunState, SempRunAction, SempRunEffect>
    private let spaceId: String?
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Init
    init(runId: String, messageId: String?, spaceId: String?, models: any ScreenModelFactory) {
        self.spaceId = spaceId
        _store = StateObject(wrappedValue: ScreenStore(
            models.content(in: spaceId).makeSempRun(runId: runId, messageId: messageId)
        ))
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store) { effect in
                switch effect {
                case .openThread(let threadId):
                    navigator.follow(.semp(.thread(id: threadId)))
                case .openApprovals: navigator.follow(.semp(.approvals))
                }
            }
            .macPage(
                title: String(localized: "semp.run.title", bundle: .module), icon: SempCrumbs.run,
                breadcrumb: SempCrumbs.semp(placement),
                actions: { threadButton }
            )
            // The chat knows the person's own runs alone.
            .macSempSubject(subject)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSempIdentifiers.run)
    }
}

// MARK: - Subviews
private extension SempRunPage {

    var state: SempRunState { store.state }

    var subject: SempTarget? {
        guard spaceId == nil else { return nil }
        return state.run.map { SempTarget(kind: .run, title: $0.title, runId: $0.id) }
    }

    @ViewBuilder var threadButton: some View {
        if state.run?.threadId != nil {
            Button { store.send(.openThread) } label: { Image(systemName: "bubble.left") }
                .macHelp(Text("semp.approvals.thread", bundle: .module))
                .accessibilityIdentifier(MacSempIdentifiers.runThread)
        }
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): SempFailureView(failure: failure) { store.send(.retry) }
        case .ready:
            if let run = state.run { loaded(run) } else { MacStatusView(.loading) }
        }
    }

    func loaded(_ run: SempRunView) -> some View {
        SempPageScroll {
            VStack(alignment: .leading, spacing: 22) {
                header(run)
                if let summary = run.errorSummary { problem(summary, canRetry: run.canRetry) }
                facts(run)
                SempSectionBox {
                    Text("semp.run.progress", bundle: .module)
                } content: {
                    steps
                }
                if spaceId == nil { usage(run) } else { result(run) }
            }
        }
    }

    /// What the run of a shared project answered, which its members read here.
    @ViewBuilder
    func result(_ run: SempRunView) -> some View {
        if let result = run.result {
            SempSectionBox {
                Text("semp.run.result", bundle: .module)
            } content: {
                SempMessageText(text: result, isMarkdown: true, opensOnlyWeb: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .accessibilityIdentifier(MacSempIdentifiers.runResult)
            }
        }
    }

    func header(_ run: SempRunView) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                if run.display == .running {
                    ProgressView().controlSize(.mini)
                } else {
                    Circle().fill(run.display.color).frame(width: 7, height: 7)
                }
                run.display.title
            }
            .foregroundStyle(run.display.color)
            .macChip(tint: run.display.color)
            Text(verbatim: run.title)
                .font(MacTypography.sectionTitle)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    func problem(_ summary: String, canRetry: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SempProblemLabel(summary)
            if canRetry {
                Button { store.write(.retryRun) { $0.retrying } } label: {
                    HStack(spacing: 6) {
                        if state.retrying { ProgressView().controlSize(.mini) }
                        Text("semp.run.retry", bundle: .module)
                    }
                }
                .macButton(.primary)
                .disabled(state.retrying)
                .accessibilityIdentifier(MacSempIdentifiers.runRetry)
            }
            if state.retryFailed {
                Text("semp.run.retryFailed", bundle: .module).font(MacTypography.body).foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sempCard(tint: Theme.Colors.destructive)
    }

    func facts(_ run: SempRunView) -> some View {
        VStack(spacing: 0) {
            SempFactRow(label: "semp.run.fact.trigger", value: run.trigger.title(inSpace: spaceId != nil))
            if let project = run.projectName {
                SempRowDivider()
                SempFactRow(label: "semp.run.fact.project", value: project)
            }
            if let started = SempTime.started(run.startedAt) {
                SempRowDivider()
                SempFactRow(label: "semp.run.fact.started", value: started)
            }
            if let duration = run.durationMs {
                SempRowDivider()
                SempFactRow(label: "semp.run.fact.duration", value: SempTime.duration(milliseconds: duration))
            }
            // The requests of a shared project's run are not opened from its page.
            if spaceId == nil {
                SempRowDivider()
                approvals(run)
            }
        }
        .sempCard()
    }

    @ViewBuilder
    func approvals(_ run: SempRunView) -> some View {
        if run.approvalCount == 0 {
            SempFactRow(
                label: "semp.run.fact.approvals", value: String(localized: "semp.run.approvals.none", bundle: .module)
            )
        } else {
            Button { store.send(.openApprovals) } label: {
                HStack(spacing: 6) {
                    Text("semp.run.fact.approvals", bundle: .module).foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    Text(verbatim: run.approvalsText)
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(.tertiary)
                }
                .font(MacTypography.body)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .macRow()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(MacSempIdentifiers.runApprovals)
        }
    }

    @ViewBuilder var steps: some View {
        switch state.stepsPhase {
        case .none, .loading:
            ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(14)
        case .error:
            Text("semp.run.stepsFailed", bundle: .module)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .padding(14)
        case .ready:
            VStack(alignment: .leading, spacing: 0) {
                if state.historyTruncated {
                    Text("semp.run.truncated", bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .padding(.bottom, 10)
                }
                ForEach(state.steps) { step in SempRunStep(step: step, isLast: step.id == state.steps.last?.id) }
            }
            .padding(.horizontal, 14)
            .padding(.top, 12)
        }
    }

    func usage(_ run: SempRunView) -> some View {
        SempSectionBox(
            footer: Text(run.costIsEstimate ? "semp.run.usage.estimate" : "semp.run.usage.footer", bundle: .module)
        ) {
            Text("semp.run.usage", bundle: .module)
        } content: {
            ForEach(run.usage) { usage in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: usage.modelName)
                        Text(verbatim: usage.detailText).font(MacTypography.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    Text(verbatim: SempTime.cost(usage.costUsd)).monospacedDigit()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .accessibilityElement(children: .combine)
                SempRowDivider()
            }
            if let total = run.totalCostUsd {
                HStack {
                    Text("semp.run.total", bundle: .module)
                    Spacer()
                    Text(verbatim: SempTime.cost(total) + (run.costIsEstimate ? " *" : "")).monospacedDigit()
                }
                .font(MacTypography.body.weight(.semibold))
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .accessibilityElement(children: .combine)
            }
        }
        .font(MacTypography.body)
    }
}

/// One step of the run on the line that joins them all.
private struct SempRunStep: View {

    // MARK: - Dependencies
    let step: SempRunStepRow
    let isLast: Bool

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            VStack(spacing: 3) {
                SempStepSymbol(state: step.state).frame(height: 16)
                if !isLast { Rectangle().fill(Color.primary.opacity(0.12)).frame(width: 1).padding(.bottom, 3) }
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: step.title).font(MacTypography.bodyStrong)
                if let summary = step.summary {
                    Text(verbatim: summary).font(MacTypography.body).foregroundStyle(.secondary)
                }
            }
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.bottom, 14)
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(verbatim: SempTime.clock(step.time) ?? "")
                if let duration = step.durationMs {
                    Text(verbatim: SempTime.duration(milliseconds: duration)).foregroundStyle(.tertiary)
                }
            }
            .font(MacTypography.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            .fixedSize()
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sempRun = { _, _ in
        ScriptedSempRunScreenModel(state: SempRunState(
            phase: .ready,
            run: SempRunView(
                id: "r1", title: "Overview of the day", display: .error, trigger: .tick, threadId: "t1",
                projectName: "Web", startedAt: "2026-12-21T08:00:00Z", durationMs: 4_100, approvalCount: 2,
                pendingApprovalCount: 1, errorSummary: "The mailbox did not answer.", canRetry: true,
                totalCostUsd: 0.021, costIsEstimate: false,
                usage: [SempUsageRow(
                    modelName: "Model", calls: 2, inputTokens: 12_000, outputTokens: 800, costUsd: 0.021
                )]
            ),
            stepsPhase: .ready,
            steps: [SempRunStepRow(
                id: "s1", kind: .tool, state: .error, title: "Read the mail", summary: nil,
                time: "2026-12-21T08:00:02Z", durationMs: 900
            )]
        ))
    }
    return SempRunPage(runId: "r1", messageId: nil, spaceId: nil, models: models).frame(width: 720, height: 760)
}
