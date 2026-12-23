import SharedSDK

@testable import CoreKit

/// The Kotlin values of the Inbox that its mapping tests are built from.
enum InboxKotlinBuilders {

    static func inboxState(
        _ phase: SharedSDK.InboxPhase,
        failure: SharedSDK.FailureKind? = nil,
        cards: [SharedSDK.InboxCardState] = [],
        result: SharedSDK.InboxResultState? = nil,
        problem: SharedSDK.InboxProblem? = nil,
        problemFailure: SharedSDK.FailureKind? = nil,
        picker: SharedSDK.InboxPickerState? = nil,
        attachment: SharedSDK.AttachmentPreviewState? = nil,
        destinations: SharedSDK.InboxDestinationPicker? = nil
    ) -> SharedSDK.InboxState {
        SharedSDK.InboxState(
            phase: phase,
            failure: failure,
            cards: cards,
            handled: 3,
            dropped: 1,
            canUndo: true,
            refreshing: true,
            busy: true,
            result: result,
            problem: problem,
            problemFailure: problemFailure,
            picker: picker,
            attachment: attachment,
            destinations: destinations,
            kept: ["Plan"],
            changedItem: "Call"
        )
    }

    static func choice(id: String?, none: Bool) -> SharedSDK.InboxChoiceItem {
        SharedSDK.InboxChoiceItem(
            id: id,
            label: "Sprint",
            color: "#007AFF",
            initials: "SP",
            hint: "iOS",
            date: "2026-10-14",
            timeFrom: "13:30",
            timeTo: "14:30",
            selected: true,
            disabled: true,
            suggested: true,
            none: none,
            isNew: true
        )
    }

    static func origin(_ kind: SharedSDK.InboxOriginKind) -> SharedSDK.InboxOriginState {
        SharedSDK.InboxOriginState(
            kind: kind,
            itemId: nil,
            text: nil,
            date: "2026-10-16",
            time: nil,
            typeLabel: nil,
            typeEmoji: nil,
            name: "Call",
            sourceKind: "tick",
            threadTitle: "Cleanup",
            heartbeatName: "Heartbeat",
            mcpClientName: "Desktop",
            attachments: []
        )
    }

    static func field() -> SharedSDK.InboxFieldState {
        SharedSDK.InboxFieldState(
            key: "date",
            type: .datetime,
            keyboard: .email,
            label: "Date",
            placeholder: "Pick",
            required: true,
            missing: true,
            edited: true,
            text: "text",
            flag: true,
            date: "2026-10-17",
            time: "09:00",
            showTime: true,
            selected: [choice(id: "p1", none: false)],
            options: [choice(id: "p1", none: false), choice(id: nil, none: true)],
            needsPicker: true,
            info: "Note"
        )
    }

    static func card(
        id: String,
        destination: SharedSDK.InboxDestinationState? = nil,
        refusal: SharedSDK.InboxSpaceRefusal? = nil,
        confirming: Bool = false
    ) -> SharedSDK.InboxCardState {
        SharedSDK.InboxCardState(
            id: id,
            type: .invalid,
            baseType: .task,
            phase: .invalid,
            approvable: .missingFields,
            origin: SharedSDK.InboxOriginState(
                kind: .capture,
                itemId: "i1",
                text: "Send the invoice",
                date: "2026-10-16",
                time: "08:12",
                typeLabel: "Task",
                typeEmoji: "T",
                name: nil,
                sourceKind: nil,
                threadTitle: nil,
                heartbeatName: nil,
                mcpClientName: nil,
                attachments: []
            ),
            targets: ["Tasks"],
            invalidText: "Archived",
            invalidField: "project",
            approval: SharedSDK.InboxApprovalState(risk: .outbound, operation: "send", reason: "Asked"),
            groups: [SharedSDK.InboxGroupState(key: "main", fields: [field()])],
            quotes: ["Hello"],
            reason: "Why",
            edited: true,
            saving: true,
            destination: destination,
            refusal: refusal,
            confirming: confirming
        )
    }
}
