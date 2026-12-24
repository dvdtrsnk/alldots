import CoreKit
import XCTest

/// Cards of the tests.
enum InboxSamples {

    static func task(
        _ id: String,
        name: String = "",
        missing: Bool = false,
        itemId: String? = nil,
        text: String? = "captured",
        attachments: [InboxAttachment] = []
    ) -> InboxCard {
        InboxCard(
            id: id,
            type: .task,
            approvable: missing ? .missingFields : .ready,
            origin: InboxOrigin(kind: .capture, itemId: itemId ?? "item-\(id)", text: text, attachments: attachments),
            groups: [InboxGroup(key: "main", fields: [
                InboxField(key: "name", type: .text, label: "Name", required: true, missing: missing, text: name)
            ])]
        )
    }

    static func approval(_ id: String) -> InboxCard {
        InboxCard(
            id: id,
            type: .approval,
            phase: .pending,
            origin: InboxOrigin(kind: .run, sourceKind: "tick", heartbeatName: "Weekly summary"),
            approval: InboxApproval(risk: .write, operation: "page.replace", reason: nil)
        )
    }
}

// MARK: - Waiting
extension XCTestCase {

    @MainActor
    func eventually(_ condition: @escaping @MainActor () -> Bool, line: UInt = #line) async throws {
        for _ in 0..<300 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time", line: line)
    }
}
