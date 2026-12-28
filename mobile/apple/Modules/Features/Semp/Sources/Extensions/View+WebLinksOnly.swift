import SwiftUI

extension View {

    /// For text an agent wrote in a space, whose members it works for: a link in it opens a web page and no other app.
    func webLinksOnly() -> some View {
        environment(
            \.openURL,
            OpenURLAction { url in url.scheme?.lowercased() == "https" ? .systemAction : .discarded }
        )
    }
}
