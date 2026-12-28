import CoreKit
import DesignSystem
import ItemMoves
import NoteEditor
import SwiftUI

// MARK: - Preview
#Preview("Task") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewTask)),
        makeNote: ItemDetailsState.previewNote,
        makeInvitees: ItemDetailsState.previewInvitees,
        makeMembers: ItemDetailsState.previewMembers
    )
}

#Preview("Event") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewEvent)),
        makeNote: ItemDetailsState.previewNote,
        makeInvitees: ItemDetailsState.previewInvitees,
        makeMembers: ItemDetailsState.previewMembers
    )
}
