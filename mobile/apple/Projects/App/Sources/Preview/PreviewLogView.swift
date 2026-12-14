import SwiftUI

/// The preview log on screen with a button that exports its file, opened from the preview banner.
struct PreviewLogView: View {

    // MARK: - Dependencies
    @ObservedObject var log: PreviewLog
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Body
    var body: some View {
        NavigationStack {
            ScrollView {
                Text(verbatim: log.text.isEmpty ? "(empty)" : log.text)
                    .font(.system(size: 11, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
            }
            .navigationTitle(Text("preview.log.title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Text("preview.log.close") }
                }
                ToolbarItem(placement: .primaryAction) {
                    ShareLink(item: log.fileURL, preview: SharePreview(Text(verbatim: "preview.log"))) {
                        Label { Text("preview.log.export") } icon: { Image(systemName: "square.and.arrow.up") }
                    }
                }
            }
        }
    }
}
