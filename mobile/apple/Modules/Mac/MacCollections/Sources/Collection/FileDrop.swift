import DesignSystem
import MacKit
import SwiftUI

/// Takes files from the Finder into a collection that is made of files.
struct FileDrop: ViewModifier {

    let isEnabled: Bool
    @Binding var isTargeted: Bool
    let add: ([URL]) -> Void

    func body(content: Content) -> some View {
        content
            .dropDestination(for: URL.self) { urls, _ in
                let files = urls.filter(\.isFileURL)
                guard isEnabled, !files.isEmpty else { return false }
                add(files)
                return true
            } isTargeted: { isTargeted = $0 && isEnabled }
            .overlay {
                if isTargeted {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.large)
                        .fill(Theme.Colors.appAccent.opacity(0.08))
                        .strokeBorder(Theme.Colors.appAccent, style: StrokeStyle(lineWidth: 2, dash: [8, 5]))
                        .overlay {
                            Label {
                                Text("collection.dropFiles", bundle: .module)
                            } icon: { Image(systemName: "arrow.down.doc") }
                                .font(MacTypography.sectionTitle)
                                .foregroundStyle(Theme.Colors.appAccent)
                        }
                        .padding(8)
                        .allowsHitTesting(false)
                }
            }
    }
}
