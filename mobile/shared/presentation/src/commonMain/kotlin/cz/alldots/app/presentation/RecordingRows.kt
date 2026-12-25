package cz.alldots.app.presentation

import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.spaceId

internal fun RecordingEntry.toRow(): RecordingRow = RecordingRow(
    id = id,
    name = name,
    date = date,
    durationSeconds = durationSeconds,
    status = status,
    pairing = pairing,
    eventName = eventName,
    shortSummary = shortSummary,
    spaceId = tenant.spaceId,
)
