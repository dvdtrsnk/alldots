package cz.alldots.app.data

import cz.alldots.app.domain.SempApprovalReads

/** The requests of several tenants are read through [api], many in one request. */
class BatchedSempApprovalReads(private val api: AuthenticatedApi) : SempApprovalReads {
    override suspend fun <T> together(reads: suspend () -> T): T = api.batched { reads() }
}
