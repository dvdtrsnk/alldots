import CoreKit
import SwiftUI

/// What the menu offers. An event's menu lists the first four in the order the system Calendar lists them; a task's
/// offers deleting and finishing it first and the rest on a second page, as the system Calendar's reminder does.
enum CalendarEditAction: CaseIterable {

    case cut
    case copy
    case delete
    case duplicate
    /// Deletes an occurrence of a repeating event and every later one.
    case deleteFollowing
    /// Finishes a task, or opens a finished one again.
    case toggleDone
    /// Opens the item's details.
    case showDetails

    /// The actions of an event's menu, side by side.
    static let eventActions: [CalendarEditAction] = [.cut, .copy, .delete, .duplicate]
}

/// The menu of the selected item as the system Calendar draws it: one capsule of glass with the words side by side,
/// small enough to sit just below the item (or above it, `CalendarMenuPlacement` decides) and to come out of it with a
/// short spring. A task's capsule ends with an arrow that turns it into a card listing everything that can be done
/// with the task. Deleting a repeating event asks first whether the later occurrences go too.
struct CalendarEditMenu: View {

    // MARK: - Dependencies
    let item: CalendarItem
    let onAction: (CalendarEditAction) -> Void

    // MARK: - State
    @State private var expanded = false
    @State private var confirmingDelete = false

    // MARK: - Body
    var body: some View {
        ZStack(alignment: .topTrailing) {
            if expanded {
                card.transition(Self.pageTransition)
            } else if item.kind == .task {
                taskBar.transition(Self.pageTransition)
            } else {
                eventBar
            }
        }
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CalendarIdentifiers.menu)
    }
}

// MARK: - Subviews
private extension CalendarEditMenu {

    var eventBar: some View {
        HStack(spacing: 0) {
            ForEach(Array(CalendarEditAction.eventActions.enumerated()), id: \.offset) { index, action in
                if index > 0 { divider }
                if action == .delete {
                    deleteButton
                } else {
                    barButton(action.title) { onAction(action) }
                }
            }
        }
        .glassEffect(.regular.interactive(), in: .capsule)
    }

    var taskBar: some View {
        HStack(spacing: 0) {
            barButton("calendar.menu.delete", role: .destructive) { onAction(.delete) }
                .accessibilityIdentifier(CalendarIdentifiers.menuDelete)
            divider
            barButton(doneTitle) { onAction(.toggleDone) }
            divider
            Button {
                withAnimation(.spring(duration: 0.42, bounce: 0.2)) { expanded = true }
            } label: {
                Image(systemName: "chevron.right")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 14)
                    .frame(height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("calendar.menu.more", bundle: .module))
        }
        .glassEffect(.regular.interactive(), in: .capsule)
    }

    /// The second page of a task's menu, as the system's reminder has it: Delete with its symbol over the middle,
    /// then every other action on its own row.
    var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(role: .destructive) { onAction(.delete) } label: {
                VStack(spacing: 4) {
                    Image(systemName: "trash").font(.title3)
                    Text("calendar.menu.delete", bundle: .module).font(.footnote)
                }
                .foregroundStyle(.red)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(CalendarIdentifiers.menuDelete)
            Divider().padding(.horizontal, 18).padding(.bottom, 4)
            cardRow(doneTitle) { onAction(.toggleDone) }
            cardRow("calendar.menu.showDetails") { onAction(.showDetails) }
            cardRow("calendar.menu.cut") { onAction(.cut) }
            cardRow("calendar.menu.copy") { onAction(.copy) }
            cardRow("calendar.menu.duplicate") { onAction(.duplicate) }
        }
        .padding(.vertical, 6)
        .frame(width: 230)
        .glassEffect(.regular.interactive(), in: RoundedRectangle(cornerRadius: 28))
    }

    /// The capsule shrinks and blurs into a drop while the card grows out of it, blurred until it settles.
    static var pageTransition: AnyTransition {
        .modifier(
            active: CalendarMenuFade(scale: 0.35, blur: 10, opacity: 0),
            identity: CalendarMenuFade(scale: 1, blur: 0, opacity: 1)
        )
    }

    /// Delete of an event; a repeating one asks from the button whether the later occurrences go too.
    var deleteButton: some View {
        barButton("calendar.menu.delete", role: .destructive) {
            if item.repeating { confirmingDelete = true } else { onAction(.delete) }
        }
        .accessibilityIdentifier(CalendarIdentifiers.menuDelete)
        .confirmationDialog(
            Text("calendar.delete.repeating", bundle: .module),
            isPresented: $confirmingDelete,
            titleVisibility: .visible
        ) {
            Button(role: .destructive) { onAction(.delete) } label: {
                Text("calendar.delete.thisEvent", bundle: .module)
            }
            Button(role: .destructive) { onAction(.deleteFollowing) } label: {
                Text("calendar.delete.futureEvents", bundle: .module)
            }
        }
    }

    var divider: some View {
        Divider().frame(height: 20)
    }

    var doneTitle: LocalizedStringKey {
        let closed = item.done || item.skipped
        return closed ? "calendar.menu.markOpen" : "calendar.menu.markDone"
    }

    func barButton(
        _ title: LocalizedStringKey,
        role: ButtonRole? = nil,
        action: @escaping () -> Void
    ) -> some View {
        Button(role: role, action: action) {
            Text(title, bundle: .module)
                .font(.body)
                .foregroundStyle(role == .destructive ? AnyShapeStyle(Color.red) : AnyShapeStyle(.primary))
                .padding(.horizontal, 14)
                .frame(height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    func cardRow(_ title: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title, bundle: .module)
                .font(.body)
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 18)
                .frame(height: 40)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Titles
private extension CalendarEditAction {

    var title: LocalizedStringKey {
        switch self {
        case .cut: "calendar.menu.cut"
        case .copy: "calendar.menu.copy"
        case .delete, .deleteFollowing: "calendar.menu.delete"
        case .duplicate: "calendar.menu.duplicate"
        case .toggleDone: "calendar.menu.markDone"
        case .showDetails: "calendar.menu.showDetails"
        }
    }
}

/// Where the menu of an item goes: centred under the item, above it when there is no room below, and always inside the
/// part of the screen that is free of the header and the bars at the bottom.
enum CalendarMenuPlacement {

    /// The space between the item and the menu.
    static let gap: CGFloat = 8
    /// The space kept between the menu and the sides of the screen.
    static let margin: CGFloat = 8

    /// The top left corner of a menu of size `menu` for an item at `anchor`, in the space of `container`, whose free
    /// part lies between `top` and `bottom`.
    static func origin(menu: CGSize, anchor: CGRect, container: CGSize, top: CGFloat, bottom: CGFloat) -> CGPoint {
        let farthestLeft = margin
        let farthestRight = max(container.width - margin - menu.width, farthestLeft)
        let left = min(max(anchor.midX - menu.width / 2, farthestLeft), farthestRight)
        let below = anchor.maxY + gap
        if below + menu.height <= bottom { return CGPoint(x: left, y: below) }
        let above = anchor.minY - gap - menu.height
        if above >= top { return CGPoint(x: left, y: above) }
        // The item fills the free part: the menu sits over the middle of what shows of it.
        let visible = CGRect(x: anchor.minX, y: max(anchor.minY, top), width: anchor.width, height: 0)
            .union(CGRect(x: anchor.minX, y: min(anchor.maxY, bottom), width: anchor.width, height: 0))
        let inside = min(max(visible.midY - menu.height / 2, top), max(bottom - menu.height, top))
        return CGPoint(x: left, y: inside)
    }
}

/// How the menu looks while it goes away: smaller, blurred and fainter.
struct CalendarMenuFade: ViewModifier {

    let scale: CGFloat
    let blur: CGFloat
    let opacity: Double

    func body(content: Content) -> some View {
        content.scaleEffect(scale).blur(radius: blur).opacity(opacity)
    }
}
