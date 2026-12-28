import CoreKit
import DesignSystem
import SwiftUI

/// What the Tasks and Podrobnosti screens offer for an item of a shared project, and each row of a list for its own.
/// A member who can only read keeps every control that reads, the ones that set their own reminder and alarm, and
/// the habit of a repeating task. A member who can edit also repeats a task and gives it a time of day, as in the person's own tasks; a shared project
/// shows the invitations an event carries. An event whose calendar decides keeps what the calendar holds of it
/// read-only for everyone but the member whose calendar lets them change it, while its relations and the member's own
/// values stay editable.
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

    /// The controls of one row: the merged list holds rows of several projects, each with its own rights.
    init(_ row: TaskRow, in state: TasksState) {
        self.init(inSpace: row.spaceId != nil || state.inSpace, readOnly: row.readOnly || state.readOnly)
    }

    init(_ state: ItemDetailsState) {
        self.init(inSpace: state.inSpace, readOnly: state.readOnly, bindingReadOnly: state.bindingReadOnly)
    }

    // MARK: - Derived
    /// Whether the person may create, change, tick off, move or delete a task, or change the content of an event.
    var canEdit: Bool { !readOnly && !bindingReadOnly }

    /// Whether the habit switch can be used: by whoever edits, and by a member who can only read while the task
    /// repeats, for the habit is each member's own.
    func canTrackHabit(repeats: TaskRepeat) -> Bool { canEdit || (readOnly && repeats != .never) }

    /// Whether the person may change the project, people, files and links of the item, which the calendar of an event
    /// does not hold.
    var canEditRelations: Bool { !readOnly }

    /// Whether a tap on a task opens its Podrobnosti rather than the card that edits it.
    var tapOpensDetails: Bool { readOnly }

    /// Whether repeats, skipped occurrences and the events that complete a task are offered: to everyone outside a
    /// space and to a member of a space who can edit; a member who can only read has no way to change any of them.
    var offersRecurrence: Bool { !inSpace || canEdit }

    /// Whether a task can be given a time of day, which the calendar needs. The same people as `offersRecurrence`.
    var offersDayTime: Bool { !inSpace || canEdit }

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
/// The line a screen shows while the member can only read the project.
struct ReadOnlyNotice: View {

    // MARK: - Body
    var body: some View {
        Label { Text("project.readOnly", bundle: .module) } icon: { Image(systemName: "eye") }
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

    /// Makes this view an object the Semp bubble can be dropped on.
    func sempDropTarget(_ payload: SempTarget) -> some View {
        dropTarget(payload)
    }
}
