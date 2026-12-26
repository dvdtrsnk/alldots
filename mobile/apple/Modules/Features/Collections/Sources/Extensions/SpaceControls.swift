import CoreKit
import DesignSystem
import SwiftUI

/// What the screens of a collection or an item offer in a shared space. A member who can only read keeps every control
/// that reads and the ones that set their own reminder, alarm, pin and private note (those fields say so themselves
/// through `FieldView.editable`); a space has no mail threads or mail signals of its own and nothing for the person's
/// own Semp chat. The owner's mail linked to a project of the space is their own, which `ItemState.ownsSpace` offers.
struct SpaceControls: Equatable {

    // MARK: - Properties
    let inSpace: Bool
    let readOnly: Bool

    // MARK: - Init
    init(inSpace: Bool = false, readOnly: Bool = false) {
        self.inSpace = inSpace
        self.readOnly = readOnly
    }

    init(_ state: CollectionState) {
        self.init(inSpace: state.inSpace, readOnly: state.readOnly)
    }

    init(_ state: ItemState) {
        self.init(inSpace: state.inSpace, readOnly: state.readOnly)
    }

    // MARK: - Derived
    /// Whether the person may create, rename, move, upload, delete or write a page.
    var canEdit: Bool { !readOnly }

    /// Whether the mail of a project, the signals that mark it and dropping a row on the Semp bubble are offered.
    var showsPersonalFeatures: Bool { !inSpace }

    /// What the person may do with `row`: the merged list of projects says it row by row.
    func controls(of row: CollectionRow) -> SpaceControls {
        SpaceControls(inSpace: inSpace || row.spaceId != nil, readOnly: readOnly || row.readOnly)
    }

    /// Whether `row` of a list without the tree can be dragged to another section: the area of a shared project is the
    /// person's own, also where they only read it.
    func movesToSection(_ row: CollectionRow) -> Bool {
        row.isShared ? row.takesNewParent : controls(of: row).canEdit
    }

    /// The collections connected to an item that a space has: its mail threads are not among them.
    func related(_ related: [RelatedView]) -> [RelatedView] {
        showsPersonalFeatures ? related : related.filter { $0.databaseKey != DatabaseKey.threads }
    }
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
            .accessibilityIdentifier(CollectionsIdentifiers.readOnlyNotice)
    }
}

// MARK: - Modifiers
extension View {

    /// Makes `row` an object the Semp bubble can be dropped on.
    func sempDropTarget(of row: CollectionRow, _ appearance: CollectionAppearance) -> some View {
        modifier(SempDropTarget(row: row, appearance: appearance))
    }

    /// Shows the read-only notice above this screen while `controls` say the member can only read.
    func readOnlyNotice(_ controls: SpaceControls) -> some View {
        safeAreaInset(edge: .top, spacing: 0) {
            if controls.readOnly { ReadOnlyNotice() }
        }
    }
}

private struct SempDropTarget: ViewModifier {

    // MARK: - Dependencies
    let row: CollectionRow
    let appearance: CollectionAppearance

    // MARK: - Body
    func body(content: Content) -> some View {
        content.dropTarget(appearance.sempTarget(of: row))
    }
}
