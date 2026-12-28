@file:OptIn(ExperimentalForeignApi::class)

package cz.alldots.app.data

import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import platform.Network.nw_connection_cancel
import platform.Network.nw_connection_create
import platform.Network.nw_connection_set_queue
import platform.Network.nw_connection_start
import platform.Network.nw_endpoint_create_host
import platform.Network.nw_parameters_create_secure_tcp
import platform.darwin.dispatch_queue_create
import kotlin.test.Test
import kotlin.test.assertFailsWith

private const val TIMEOUT_MILLIS = 5_000L

class NetworkImapStreamTest {
    /** A cancelled connection needs no server and still takes every argument of the send. */
    @Test
    fun writingToAClosedConnectionFailsWithoutAbortingTheProcess() = runBlocking {
        val connection = nw_connection_create(
            nw_endpoint_create_host("127.0.0.1", "1"),
            nw_parameters_create_secure_tcp({ }, { }),
        )
        nw_connection_set_queue(connection, dispatch_queue_create("cz.alldots.imap.test", null))
        nw_connection_start(connection)
        nw_connection_cancel(connection)

        assertFailsWith<ImapException> {
            withTimeout(TIMEOUT_MILLIS) { NetworkImapStream(connection).write("A1 NOOP\r\n".encodeToByteArray()) }
        }
        Unit
    }
}
