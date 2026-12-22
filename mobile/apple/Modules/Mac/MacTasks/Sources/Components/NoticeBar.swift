import DesignSystem
import MacKit
import SwiftUI

/// A line that floats over the bottom of a page for a moment: a deleted task offered back, or why a change was not
/// saved.
struct NoticeBar: View {

    // MARK: - Dependencies
    var symbol: String?
    let text: String
    let action: Text
    let textIdentifier: String
    let actionIdentifier: String
    let run: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: 10) {
            if let symbol {
                Image(systemName: symbol).foregroundStyle(.orange).accessibilityHidden(true)
            }
            Text(verbatim: text)
                .lineLimit(2)
                .help(text)
                .accessibilityIdentifier(textIdentifier)
            Button(action: run) { action.fontWeight(.semibold) }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.Colors.appAccent)
                .accessibilityIdentifier(actionIdentifier)
        }
        .font(MacTypography.body)
        .padding(.horizontal, 14)
        .frame(minHeight: 36)
        .background(.regularMaterial, in: .rect(cornerRadius: 10))
        .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Color.primary.opacity(0.1)) }
        .shadow(color: .black.opacity(0.16), radius: 12, y: 4)
        .padding(.horizontal, 20)
        .padding(.bottom, 18)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}
