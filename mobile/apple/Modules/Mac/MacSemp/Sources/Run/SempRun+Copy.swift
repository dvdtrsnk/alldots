import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Steps
extension SempRunChip {

    /// The number of steps with its noun in the form the count needs.
    var stepsText: String {
        String(format: String(localized: "semp.run.steps", bundle: .module), locale: .current, stepCount)
    }
}

// MARK: - Approvals
extension SempRunView {

    /// How many requests the run made, and how many of them still wait.
    var approvalsText: String {
        if pendingApprovalCount == 0 {
            return String(
                format: String(localized: "semp.run.approvals.done", bundle: .module),
                locale: .current,
                approvalCount
            )
        }
        return String(
            format: String(localized: "semp.run.approvals.waiting", bundle: .module),
            locale: .current,
            approvalCount,
            pendingApprovalCount
        )
    }
}

// MARK: - Usage
extension SempUsageRow {

    /// The calls and tokens one model used.
    var detailText: String {
        String(
            format: String(localized: "semp.run.usage.detail", bundle: .module),
            locale: .current,
            calls,
            inputTokens.formatted(),
            outputTokens.formatted()
        )
    }
}

// MARK: - Trigger
extension SempRunTriggerKind {

    /// In a shared project a chat message can be anybody's of the project.
    func title(inSpace: Bool) -> String {
        switch self {
        case .user:
            inSpace
                ? String(localized: "semp.run.trigger.member", bundle: .module)
                : String(localized: "semp.run.trigger.user", bundle: .module)
        case .tick: String(localized: "semp.run.trigger.tick", bundle: .module)
        case .mcp: String(localized: "semp.run.trigger.mcp", bundle: .module)
        case .supervisor: String(localized: "semp.run.trigger.supervisor", bundle: .module)
        }
    }

    var symbol: String {
        switch self {
        case .user: "bubble.left"
        case .tick: "clock"
        case .mcp: "plus"
        case .supervisor: "gearshape"
        }
    }
}

// MARK: - Display
extension SempRunDisplay {

    var title: Text {
        switch self {
        case .running: Text("semp.run.status.running", bundle: .module)
        case .done: Text("semp.run.status.done", bundle: .module)
        case .waitingApproval: Text("semp.run.status.waiting", bundle: .module)
        case .error: Text("semp.run.status.error", bundle: .module)
        }
    }

    var color: Color {
        switch self {
        case .running: Theme.Colors.appAccent
        case .done: Theme.Colors.sempSuccess
        case .waitingApproval: Theme.Colors.sempWaiting
        case .error: Theme.Colors.destructive
        }
    }
}
