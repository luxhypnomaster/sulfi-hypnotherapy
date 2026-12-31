package ru.sulfi.sulfi_hypnotherapy.net

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import computer.iroh.*
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class IrohLifecycleTest {
    @Test fun androidHttpsProxySendsOnlyLocalCredentialInConnect() = runBlocking {
        val listener = java.net.ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        listener.soTimeout = 10000
        val expected = okhttp3.Credentials.basic("alchemic", "fixture")
        try {
            val header = async(Dispatchers.IO) {
                listener.accept().use { socket ->
                    socket.soTimeout = 10000
                    val input = socket.getInputStream()
                    val data = StringBuilder()
                    while (!data.endsWith("\r\n\r\n")) {
                        val value = input.read()
                        check(value >= 0 && data.length < 8192)
                        data.append(value.toChar())
                    }
                    socket.getOutputStream().write(
                        "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    data.toString()
                }
            }
            withContext(Dispatchers.IO) {
                val url = java.net.URL(IrohGateway.ORIGIN + "/mutation")
                val request = okhttp3.Request.Builder().url(url)
                    .header("Authorization", "Bearer fixture").post(NativeTunnelHttp.jsonMutation("fixture body".toByteArray())).build()
                runCatching { NativeTunnelHttp.call(listener.localPort, "fixture", request).execute().close() }
            }
            val wire = header.await()
            assertTrue(wire.startsWith("CONNECT " + IrohGateway.HOST + ":443 "))
            assertTrue(LocalTunnelAuth.matches(wire, expected))
            assertFalse(wire.contains("Bearer fixture"))
            assertFalse(wire.contains("/mutation"))
            assertFalse(wire.contains("fixture body"))
            assertTrue(NativeTunnelHttp.jsonMutation(byteArrayOf()).isOneShot())
        } finally { listener.close() }
    }


    @Test fun androidKeystoreIdentityAndSharedConnection() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        IrohAndroid.installAndroidContext(context)
        val seed = IrohIdentity.seed(context)
        val again = IrohIdentity.seed(context)
        try {
            assertArrayEquals(seed, again)
            val client = Endpoint.bind(EndpointOptions(preset = presetMinimal(), secretKey = seed))
            val server = Endpoint.bind(EndpointOptions(preset = presetMinimal(),
                alpns = listOf(IrohByteStream.ALPN.encodeToByteArray())))
            val socket = server.boundSockets().first { it.startsWith("0.0.0.0:") || it.startsWith("127.0.0.1:") }
            val address = EndpointAddr(server.id(), null, listOf(socket.replace("0.0.0.0:", "127.0.0.1:")))
            val pool = IrohConnectionPool(client, address)
            try {
                withTimeout(60000) {
                    val serverJob = async {
                        val conn = server.acceptNext()!!.accept().connect()
                        assertArrayEquals(IrohByteStream.ALPN.encodeToByteArray(), conn.alpn())
                        coroutineScope {
                            repeat(3) {
                                val stream = conn.acceptBi()
                                launch {
                                    val data = stream.recv().readToEnd(64u)
                                    stream.send().writeAll(data)
                                    stream.send().finish()
                                }
                            }
                        }
                    }
                    suspend fun echo(message: String) {
                        val stream = pool.open()
                        try {
                            stream.write(message.encodeToByteArray())
                            stream.finish()
                            val data = java.io.ByteArrayOutputStream()
                            while (true) {
                                val chunk = stream.read()
                                if (chunk.isEmpty()) break
                                data.write(chunk)
                            }
                            assertEquals(message, data.toString("UTF-8"))
                        } finally { runCatching { stream.close() } }
                    }
                    echo("first")
                    awaitAll(async { echo("second") }, async { echo("third") })
                    serverJob.await()
                }
            } finally {
                withContext(NonCancellable) {
                    pool.retire()
                    client.shutdown()
                    server.shutdown()
                }
            }
        } finally { seed.fill(0); again.fill(0) }
    }
}
