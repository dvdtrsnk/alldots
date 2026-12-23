import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One value, or several as chips, picked from a list that opens under the field.
struct InboxPickRow: View {

    // MARK: - Dependencies
    let field: InboxField
    /// The open list of this field.
    let picker: InboxPicker?
    let send: (InboxAction) -> Void
    let cardId: String

    // MARK: - Body
    var body: some View {
        InboxFieldRow(field: field) {
            Group {
                if field.type == .multi { chips } else { single }
            }
            .popover(isPresented: isOpen, arrowEdge: .bottom) {
                if let picker {
                    InboxPickerList(picker: picker, send: send).frame(width: 290)
                }
            }
        }
    }

    // MARK: - Private
    private var isOpen: Binding<Bool> {
        Binding(get: { picker != nil }, set: { if !$0, picker != nil { send(.closePicker) } })
    }

    private func open() { send(.openPicker(cardId: cardId, key: field.key)) }
}

// MARK: - Subviews
private extension InboxPickRow {

    var single: some View {
        Button(action: open) {
            HStack(spacing: 6) {
                if let choice = field.selected.first {
                    if let color = Color(macHex: choice.color) {
                        Circle().fill(color).frame(width: 9, height: 9).accessibilityHidden(true)
                    }
                    Text(verbatim: choice.title(in: field.key)).lineLimit(1).help(choice.title(in: field.key))
                    if choice.isNew { InboxNewTag() }
                } else {
                    Text("inbox.pick", bundle: .module)
                        .foregroundStyle(field.missing ? Theme.Colors.destructive : Color.secondary.opacity(0.7))
                }
            }
            .font(.system(size: 13.5))
            .inboxValue(isActive: picker != nil)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: field.title))
        .accessibilityValue(Text(verbatim: field.selected.first?.title(in: field.key) ?? inboxText("inbox.pick")))
        .accessibilityIdentifier(field.identifier + ".open")
    }

    var chips: some View {
        InboxFlow(spacing: 5) {
            ForEach(field.selected, id: \.identity) { choice in
                InboxChip(choice: choice, fieldKey: field.key) {
                    if let id = choice.id { send(.toggle(cardId: cardId, key: field.key, choiceId: id)) }
                }
            }
            Button(action: open) {
                if field.selected.isEmpty {
                    Text("inbox.pick", bundle: .module)
                        .font(.system(size: 13.5))
                        .foregroundStyle(field.missing ? Theme.Colors.destructive : Color.secondary.opacity(0.7))
                        .inboxValue(isActive: picker != nil)
                } else {
                    Image(systemName: "plus")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 24, height: 24)
                        .macRow(isSelected: picker != nil)
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: "\(field.title), \(inboxText("inbox.add"))"))
            .accessibilityIdentifier(field.identifier + ".open")
        }
        .padding(.vertical, field.selected.isEmpty ? 0 : 4)
    }
}

/// Says that the approval makes the value first.
private struct InboxNewTag: View {

    var body: some View {
        Text("inbox.new", bundle: .module)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(.green)
            .padding(.horizontal, 5)
            .frame(height: 16)
            .background(.green.opacity(0.14), in: .capsule)
    }
}

/// A picked value of a field with several. Its cross shows under the pointer.
private struct InboxChip: View {

    // MARK: - Dependencies
    let choice: InboxChoice
    let fieldKey: String
    let remove: () -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        HStack(spacing: 5) {
            if choice.initials != nil {
                InboxAvatar(choice: choice, size: 16)
            } else if let color = Color(macHex: choice.color) {
                Circle().fill(color).frame(width: 8, height: 8).accessibilityHidden(true)
            }
            Text(verbatim: choice.title(in: fieldKey)).lineLimit(1)
            if choice.isNew { InboxNewTag() }
            if choice.id != nil {
                Button(action: remove) {
                    Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundStyle(.secondary)
                        .frame(width: 14, height: 14)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .opacity(isHovering ? 1 : 0.45)
                .macHelp(Text("inbox.remove", bundle: .module))
            }
        }
        .font(.system(size: 13))
        .padding(.leading, 7)
        .padding(.trailing, choice.id == nil ? 7 : 4)
        .frame(height: 24)
        .background(Color.primary.opacity(isHovering ? 0.1 : 0.065), in: .rect(cornerRadius: 5))
        .macHover($isHovering)
        .help(choice.title(in: fieldKey))
    }
}

/// The initials of a person on their color.
struct InboxAvatar: View {

    // MARK: - Dependencies
    let choice: InboxChoice
    let size: CGFloat

    // MARK: - Body
    var body: some View {
        Text(verbatim: choice.avatarInitials)
            .font(.system(size: size * 0.4, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Color(macHex: choice.color) ?? .gray, in: .circle)
            .accessibilityHidden(true)
    }
}
