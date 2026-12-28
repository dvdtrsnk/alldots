import CoreKit
import DesignSystem
import SwiftUI

/// How a block's place in the note looks around the block itself.
struct NoteSlotPresentation: Equatable {

    var selecting = false
    var isSelected = false
    var swipe: NoteSwipeState?
    var isDragged = false
    /// Set while a finger holds the block, before it lifts or moves it.
    var isHeld = false
}

/// A block's place in the note: the coloured tray a swipe uncovers with its step, a hold that selects the block or,
/// dragged along the page, moves it (with the rest of the selection when it is selected), and in selection mode the
/// selection mark and a tap that selects; the block being edited has a handle that moves it. It reports where the
/// block is laid out.
struct NoteBlockSlot<Row: View>: View {

    // MARK: - Dependencies
    let block: NoteEditorBlock
    let presentation: NoteSlotPresentation
    let isEditing: Bool
    /// Whether a sideways swipe on the block steps through its styles; when not, the swipe is left to the screen
    /// around the note.
    let swipes: Bool
    /// Whether a hold selects or moves the block; false for a note that cannot be changed.
    let isInteractive: Bool
    let onDragged: @MainActor (CGSize, CGPoint) -> Void
    let onReleased: @MainActor () -> Void
    let onHold: @MainActor () -> Void
    let onHoldMoved: @MainActor (CGPoint) -> Void
    let onHoldEnded: @MainActor () -> Void
    /// A gesture on the block stopped without its end: the system took it over.
    let onCancelled: @MainActor () -> Void
    let onToggle: @MainActor () -> Void
    @ViewBuilder let row: () -> Row

    // MARK: - State
    /// Set while the handle of the block being edited is dragged.
    @State private var isHandleDragged = false

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: (presentation.swipe?.translation ?? 0) >= 0 ? .leading : .trailing) {
                tray
                slot.offset(x: presentation.swipe?.translation ?? 0)
            }
            .reorderFrame(block.id, in: NoteEditorMetrics.space)
            .reorderLift(isHeld: presentation.isHeld, isMoved: presentation.isDragged)
            // The whole width of the block takes a swipe or a hold, not only where it has text.
            .contentShape(Rectangle())
            .sidewaysDrag(
                in: NoteEditorMetrics.space,
                isEnabled: swipes,
                RowGestureActions(
                    changed: { onDragged($0.translation, $0.location) },
                    ended: onReleased,
                    cancelled: onCancelled
                )
            )
            .holdAndDrag(
                in: NoteEditorMetrics.space,
                isEnabled: !isEditing && isInteractive,
                began: onHold,
                RowGestureActions(changed: { onHoldMoved($0.location) }, ended: onHoldEnded, cancelled: onCancelled)
            )
        }
    }
}

// MARK: - Subviews
private extension NoteBlockSlot {

    var slot: some View {
        HStack(alignment: .center, spacing: Theme.Spacing.small) {
            HStack(alignment: .center, spacing: Theme.Spacing.small) {
                row()
                if presentation.selecting { mark }
            }
            .overlay {
                if presentation.selecting {
                    Color.clear.contentShape(Rectangle()).onTapGesture(perform: onToggle)
                }
            }
            if isEditing && !presentation.selecting { handle }
        }
        .padding(.trailing, presentation.selecting ? Theme.Spacing.small : 0)
        // Selected blocks next to each other keep a hairline gap between their backgrounds.
        .background {
            RoundedRectangle(cornerRadius: 6)
                .fill(Theme.Colors.accent.opacity(0.14))
                .opacity(presentation.isSelected ? 1 : 0)
                .animation(.easeInOut(duration: 0.22), value: presentation.isSelected)
                .padding(.vertical, 1)
        }
        .background(Theme.Colors.groupedBackground.opacity(presentation.swipe == nil ? 0 : 1))
        .accessibilityAddTraits(presentation.isSelected ? .isSelected : [])
    }

    /// Three soft lines at the end of the block being edited, which move it as soon as they are dragged, without
    /// holding first; a tap on them does nothing.
    var handle: some View {
        Image(systemName: "line.3.horizontal")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.tertiary)
            .frame(width: 28, height: 28)
            .contentShape(Rectangle())
            .highPriorityGesture(
                DragGesture(minimumDistance: 2, coordinateSpace: .named(NoteEditorMetrics.space))
                    .onChanged { value in
                        if !isHandleDragged {
                            isHandleDragged = true
                            onHold()
                        }
                        onHoldMoved(value.location)
                    }
                    .onEnded { _ in
                        isHandleDragged = false
                        // Let go before it moved, the block is neither moved nor selected.
                        if presentation.isDragged { onHoldEnded() } else { onCancelled() }
                    }
            )
            .accessibilityHidden(true)
    }

    /// The mark of selection mode on the right: one small ring of the same size selected or not, in a light tone of
    /// the accent, which a selected block fills with the same colour.
    var mark: some View {
        let tone = Theme.Colors.accent.opacity(0.55)
        return Circle()
            .fill(tone)
            .opacity(presentation.isSelected ? 1 : 0)
            .overlay {
                Circle()
                    .strokeBorder(tone, lineWidth: 1.5)
                    .opacity(presentation.isSelected ? 0 : 1)
            }
            .frame(width: 18, height: 18)
            .animation(.snappy(duration: 0.2), value: presentation.isSelected)
            .accessibilityHidden(true)
    }

    @ViewBuilder var tray: some View {
        if let swipe = presentation.swipe {
            let valid = swipe.isValid(for: block)
            HStack(spacing: 6) {
                if let step = swipe.step {
                    Image(systemName: step.systemImage)
                    Text(step.title(for: block), bundle: .module).lineLimit(1)
                }
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, Theme.Spacing.medium)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: swipe.translation >= 0 ? .leading : .trailing)
            .background(
                (valid ? swipe.step?.tint ?? .gray : .gray).opacity(swipe.step == nil ? 0.35 : 1),
                in: .rect(cornerRadius: 10)
            )
        }
    }
}
