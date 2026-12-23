import MacKit
import SwiftUI

/// A value of a property that opens its page. The link sign says that it came from the event and follows it.
struct PropertyLink: View {

    let text: String
    var isInherited = false
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 4) {
                if isInherited {
                    Image(systemName: "link").font(.system(size: 10)).foregroundStyle(.tertiary)
                }
                Text(verbatim: text).foregroundStyle(.primary).lineLimit(1)
            }
        }
        .buttonStyle(.macQuiet)
        .help(isInherited ? Text("transcript.context.inherited", bundle: .module) : Text(verbatim: text))
    }
}
