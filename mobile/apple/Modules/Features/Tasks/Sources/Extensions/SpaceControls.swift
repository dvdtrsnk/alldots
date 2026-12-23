import CoreKit
import DesignSystem
import SwiftUI

/// What the Tasks and Podrobnosti screens offer in a shared space. A member who can only read keeps every control that
/// reads and the ones that set their own reminder and alarm. A member who can edit also repeats a task and gives it a
/// time of day, as in the person's own tasks; a space has no habits, invitations or Semp. An event synced with
/// another member's calendar, which does not take the changes of others, keeps its content read-only for everyone
/// but that member, while its own values stay editable.
struct SpaceControls: Equatable {

    // MARK: - Properties
    let inSpace: Bool
    let readOnly: Bool
    let bindingReadOnly: Bool

    // MARK: - Init
    init(inSpace: Bool = false, readOnly: Bool = false, bindingReadOnly: Bool = false) {
        self.inSpace = inSpace
        self.readOnly = readOnly
        self.bindingReadOnly = bindingReadOnly
    }

    init(_ state: TasksState) {
        self.init(inSpace: state.inSpace, readOnly: state.readOnly)
    }

    init(_ state: ItemDetailsState) {
        self.init(inSpace: state.inSpace, readOnly: state.readOnly, bindingReadOnly: state.bindingReadOnly)
    }

    // MARK: - Derived
    /// Whether the person may create, change, tick off, move or delete a task, or change the content of an event.
    var canEdit: Bool { !readOnly && !bindingReadOnly }

    /// Whether a tap on a task opens its Podrobnosti rather than the card that edits it.
    var tapOpensDetails: Bool { readOnly }

    /// Whether repeats, skipped occurrences and the events that complete a task are offered: to everyone outside a
    /// space and to a member of a space who can edit; a member who can only read has no way to change any of them.
    var offersRecurrence: Bool { !inSpace || canEdit }

    /// Whether a task can be given a time of day, which the calendar needs. The same people as `offersRecurrence`.
    var offersDayTime: Bool { !inSpace || canEdit }

    /// Whether a repeating task can be tracked as a habit, which a space never does.
    var offersHabits: Bool { !inSpace }

    /// Whether invitations and the answer to one are offered.
    var offersAttendance: Bool { !inSpace }

    /// Whether a task can be dropped on the Semp bubble.
    var offersSemp: Bool { !inSpace }

    /// Whether a task shows who it is assigned to: a personal task has no one to assign it to.
    var showsAssignees: Bool { inSpace }

    /// Whether the person may change the assignees, which opens the member picker. A member who can only read sees
    /// the names and has no way to the picker.
    var canAssign: Bool { inSpace && canEdit }

    /// Whether an event shows the member's own alert, travel time, answer and private note, which every member of a
    /// space may set, a member who can only read included.
    var offersOwnValues: Bool { inSpace }

    /// Whether the item shows who created and last changed it: only an item of a space has more than one person.
    var showsAttribution: Bool { inSpace }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry var spaceControls = SpaceControls()
}

// MARK: - Notice
/// The line a screen shows while the member can only read the space.
struct ReadOnlyNotice: View {

    // MARK: - Body
    var body: some View {
        Label { Text("space.readOnly", bundle: .module) } icon: { Image(systemName: "eye") }
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
            .background(.bar)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(TasksIdentifiers.readOnlyNotice)
    }
}

// MARK: - Modifiers
extension View {

    /// Shows the read-only notice above this screen while `controls` say the member can only read.
    func readOnlyNotice(_ controls: SpaceControls) -> some View {
        safeAreaInset(edge: .top, spacing: 0) {
            if controls.readOnly { ReadOnlyNotice() }
        }
    }

    /// Makes this view an object the Semp bubble can be dropped on, except in a space: the bubble is the person's own.
    func sempDropTarget(_ payload: SempTarget) -> some View {
        modifier(SempDropTarget(payload: payload))
    }
}

private struct SempDropTarget: ViewModifier {

    // MARK: - Dependencies
    let payload: SempTarget
    @Environment(\.spaceControls)
    private var controls

    // MARK: - Body
    @ViewBuilder
    func body(content: Content) -> some View {
        if controls.offersSemp {
            content.dropTarget(payload)
        } else {
            content
        }
    }
}
