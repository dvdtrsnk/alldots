import CoreKit
import Foundation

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
