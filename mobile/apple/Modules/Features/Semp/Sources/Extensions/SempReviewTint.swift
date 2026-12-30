import CoreKit
import SwiftUI

/// The faint background of what a reply changed: blue as selected text for what it added, red for what it removed,
/// grey for what it only edited.
enum SempReviewTint {

    static func color(_ mark: SempReviewBlockMark) -> Color {
        switch mark {
        case .same: .clear
        case .added: Color.blue.opacity(0.18)
        case .removed: Color.red.opacity(0.14)
        case .changed: Color.gray.opacity(0.2)
        }
    }

    /// What the tint says, for VoiceOver.
    static func name(_ mark: SempReviewBlockMark) -> String {
        switch mark {
        case .same: ""
        case .added: String(localized: "semp.review.added", bundle: .module)
        case .removed: String(localized: "semp.review.removed", bundle: .module)
        case .changed: String(localized: "semp.review.changed", bundle: .module)
        }
    }
}
