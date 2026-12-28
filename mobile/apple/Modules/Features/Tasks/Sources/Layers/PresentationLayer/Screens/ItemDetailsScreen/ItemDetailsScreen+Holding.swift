import CoreKit

// MARK: - Holding
extension ItemDetailsScreen {

    /// A sheet or a question of this screen is over it.
    var isShowingSheet: Bool {
        showingHistory || showingMembers || showingShare || showingInvitees || confirmingDelete || pendingChange != nil
    }

    /// Whether the sheet may not be replaced yet: something typed is unsent, or something is open over it.
    var holds: Bool {
        !viewModel.drafts.isEmpty || state.askingScope || !path.isEmpty || isShowingSheet || state.showsNotice
            || state.merge.refusal != nil || state.move.offer != nil
    }
}
