import CoreKit
import MacKit
import SwiftUI

/// The Notes area: the page of notes of an item. Other areas put a note into their pages with `MacNoteView`.
public enum MacNotesPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .note(let itemId, _, let focusTitle, let spaceId):
            AnyView(MacNotePage(itemId: itemId, focusTitle: focusTitle, models: models.content(in: spaceId)))
        default: nil
        }
    }
}
