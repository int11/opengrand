package dev.ca79ng.shell

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/** Online self-update: manifest checks on the fixture shared with the desktop shell. */
class SelfUpdateTest {
    /** result/desktop/tests/fixtures/update.json (tests run in the app module folder). */
    private val fixture: JSONObject by lazy {
        val f = listOf("../../../desktop/tests/fixtures/update.json", "../../desktop/tests/fixtures/update.json").map(::File).first { it.isFile }
        JSONObject(f.readText())
    }

    private fun code(text: String): String = try {
        SelfUpdate.verifyManifest(text); "ok"
    } catch (e: SelfUpdate.UpdateError) { e.code }

    @Test fun sharedFixtureParsesAndSigIsIgnored() {
        val text = fixture.getString("manifest")
        val v = SelfUpdate.verifyManifest(text)
        assertEquals(14L, v.android!!.versionCode)
        assertEquals("OpenGrand-1.2.0-phone.apk", v.android!!.file)
        assertEquals(3L, v.android!!.size)
        assertEquals("ok", code(JSONObject(text).also { it.remove("sig") }.toString()))
    }

    @Test fun badContentsAreRefused() {
        val text = fixture.getString("manifest")
        fun tamper(f: (JSONObject) -> Unit) = JSONObject(text).also(f).toString()
        assertEquals("manifest", code("not json"))
        assertEquals("manifest", code("x".repeat(SelfUpdate.MAX_MANIFEST + 1)))
        assertEquals("manifest", code(tamper { it.put("schema", 2) }))
        assertEquals("manifest", code(tamper { it.getJSONObject("android").put("size", 1.5) }))
        assertEquals("manifest", code(tamper { it.getJSONObject("android").put("size", 0) }))
        assertEquals("manifest", code(tamper { it.getJSONObject("android").put("file", "../a.apk") }))
        assertEquals("manifest", code(tamper { it.getJSONObject("android").put("sha256", "A".repeat(64)) }))
        assertEquals("manifest", code(tamper { it.getJSONObject("android").remove("versionCode") }))
        assertNull(SelfUpdate.verifyManifest(tamper { it.remove("android") }).android)
    }

    @Test fun httpOutcomes() {
        assertEquals("ratelimit", SelfUpdate.httpProblem(403))
        assertEquals("ratelimit", SelfUpdate.httpProblem(429))
        assertEquals("norelease", SelfUpdate.httpProblem(404))
        assertEquals("http", SelfUpdate.httpProblem(500))
        assertNull(SelfUpdate.httpProblem(200))
    }

    @Test fun releaseAssets() {
        val r = SelfUpdate.Release.parse("""{"html_url":"https://github.com/int11/opengrand/releases/tag/r1","assets":[
            {"name":"update.json","browser_download_url":"https://x/u"},{"name":"evil","browser_download_url":"http://x/e"}]}""")
        assertEquals("https://x/u", r.assets["update.json"])
        assertNull(r.assets["evil"])
        assertEquals(SelfUpdate.RELEASES_PAGE, SelfUpdate.Release.parse("""{"assets":[],"html_url":"https://evil.example/"}""").page)
        try { SelfUpdate.Release.parse("""{"message":"Not Found"}"""); fail() } catch (e: SelfUpdate.UpdateError) { assertNotNull(e.code) }
    }

    // ---- test versions (beta channel) ----

    /** A release as the GitHub list gives it; its update.json is at https://dl/<code>/update.json. */
    private fun rel(code: Int, beta: Boolean = false, draft: Boolean = false, manifest: Boolean = true, apk: Boolean = true) =
        JSONObject().put("html_url", "https://github.com/int11/opengrand/releases/tag/r$code").put("draft", draft).put("prerelease", beta)
            .put("assets", JSONArray().also { a ->
                fun add(n: String) = a.put(JSONObject().put("name", n).put("browser_download_url", "https://dl/$code/$n"))
                if (manifest) add("update.json")
                if (apk) add("a$code.apk")
            })

    private fun read(over: Map<Int, String> = emptyMap(), beta: Set<Int> = emptySet()) = { url: String ->
        val code = url.split("/")[3].toInt()
        val o = over[code]
        if (o != null && o.startsWith("!")) throw SelfUpdate.UpdateError(o.drop(1), null)
        o ?: JSONObject().put("schema", 1).also { if (code in beta) it.put("channel", "beta") }
            .put("android", JSONObject().put("version", "1.$code").put("versionCode", code).put("file", "a$code.apk").put("sha256", "a".repeat(64)).put("size", 3)).toString()
    }

    private fun list(vararg r: JSONObject) = JSONArray(r.toList()).toString()
    private fun err(f: () -> Unit): String = try { f(); "ok" } catch (e: SelfUpdate.UpdateError) { e.code }

    @Test fun channelKeyMarksATestVersion() {
        val text = fixture.getString("manifest")
        assertFalse(SelfUpdate.verifyManifest(text).beta)
        val v = SelfUpdate.verifyManifest(JSONObject(text).put("channel", "beta").toString())
        assertTrue(v.beta)
        assertEquals(14L, v.android!!.versionCode)
    }

    @Test fun newestIsTheHighestVersionCodeWhereverItIsListed() {
        val noAndroid = """{"schema":1}"""
        val l = list(rel(17, beta = true), rel(99, beta = true, draft = true), rel(98, manifest = false), rel(97, apk = false),
            rel(96), rel(95), rel(94), rel(20, beta = true), rel(18))
        val p = SelfUpdate.newest(l, 16, read(mapOf(96 to "broken", 95 to "!norelease", 94 to noAndroid), setOf(17, 20)))
        assertEquals(20L, p.entry!!.versionCode)
        assertTrue(p.beta)
        assertEquals("https://dl/20/a20.apk", p.assets["a20.apk"])
        // a newer full version wins over the test versions
        val f = SelfUpdate.newest(list(rel(20, beta = true), rel(21)), 20, read(beta = setOf(20)))
        assertEquals(21L, f.entry!!.versionCode)
        assertFalse(f.beta)
    }

    @Test fun newestProblems() {
        assertEquals("manifest", err { SelfUpdate.newest("""{"message":"x"}""", 1, read()) })
        assertEquals("norelease", err { SelfUpdate.newest("[]", 1, read()) })
        assertEquals("norelease", err { SelfUpdate.newest(list(rel(5, manifest = false)), 1, read()) })
        assertEquals("manifest", err { SelfUpdate.newest(list(rel(5)), 1, read(mapOf(5 to "{}"))) })
        for (k in listOf("offline", "ratelimit", "http", "cancelled")) assertEquals(k, err { SelfUpdate.newest(list(rel(5), rel(3)), 3, read(mapOf(5 to "!$k"))) })
        // one unread, another one newer than this copy: that one is offered
        assertEquals(4L, SelfUpdate.newest(list(rel(5), rel(4)), 3, read(mapOf(5 to "!http"))).entry!!.versionCode)
        assertNull(SelfUpdate.newest(list(rel(5)), 3, read(mapOf(5 to """{"schema":1}"""))).entry)
    }

    @Test fun latestNeverOffersATestVersion() {
        assertEquals(5L, SelfUpdate.latest(rel(5).toString(), read()).entry!!.versionCode)
        assertNull(SelfUpdate.latest(rel(5).toString(), read(beta = setOf(5))).entry)
        assertEquals("norelease", err { SelfUpdate.latest(rel(5, manifest = false).toString(), read()) })
    }

    @Test fun storeKeepsTheSwitchAndDropsATestVersionWhenOff() {
        val root = java.nio.file.Files.createTempDirectory("og-upd").toFile()
        try {
            fun stage(s: UpdateStore, code: Long, beta: Boolean) {
                s.dir.mkdirs()
                val part = File(s.dir, "x.part").also { it.writeText("apk") }
                assertTrue(s.keep(part, SelfUpdate.Entry("1.$code", code, "a$code.apk", "a".repeat(64), 3), beta))
            }
            val s = UpdateStore(root, 16)
            assertFalse(s.beta)
            assertTrue(s.setBeta(true))
            stage(s, 17, true)
            assertEquals(17L, UpdateStore(root, 16).staged()!!.versionCode)
            assertTrue(s.setBeta(false))
            assertNull(s.staged())
            assertFalse(s.dir.exists())
            stage(s, 18, false)
            assertTrue(s.setBeta(true) && s.setBeta(false))
            assertEquals(18L, s.staged()!!.versionCode) // a full version stays
            // installed: the download goes, the switch stays
            assertTrue(s.setBeta(true))
            val next = UpdateStore(root, 18)
            assertNull(next.staged())
            assertFalse(next.dir.exists())
            assertTrue(next.beta)
        } finally { root.deleteRecursively() }
    }

    @Test fun aDownloadKeptByAnOlderAppIsAFullVersion() {
        val root = java.nio.file.Files.createTempDirectory("og-upd").toFile()
        try {
            val s = UpdateStore(root, 16)
            s.dir.mkdirs()
            File(s.dir, "a.apk").writeText("apk")
            File(s.dir, "staged.json").writeText("""{"version":"1.3","versionCode":17,"file":"a.apk","sha256":"x"}""")
            assertFalse(s.staged()!!.beta)
        } finally { root.deleteRecursively() }
    }
}
