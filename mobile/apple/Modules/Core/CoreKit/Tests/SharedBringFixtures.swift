import SharedSDK

@testable import CoreKit

/// The question before a person is brought into a shared project, as Kotlin hands it over and as it is mapped.
var kotlinBringQuestion: SharedSDK.BringQuestion {
    SharedSDK.BringQuestion(name: "Jana", kind: .person, hasNotes: true, companies: 1, files: 0, phase: .asking)
}
let mappedBringQuestion = CoreKit.BringQuestion(
    name: "Jana", kind: .person, hasNotes: true, companies: 1, files: 0, phase: .asking
)
