package dev.ca79ng.shell

import android.app.Activity
import android.content.pm.PackageInfo
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Online self-update of the phone app (phone flavor only; the panel updates from USB, UpdateManager).
 *
 * Source: the latest GitHub release of int11/opengrand (with 「시험판도 받기」 on: the newest one, pre-releases
 * included), asset update.json (format: result/desktop/src/updatepolicy.cjs;
 * both read result/desktop/tests/fixtures/update.json in their tests). No signature: trust is HTTPS to GitHub; a "sig"
 * that older releases carry is ignored. Order of checks: contents -> versionCode strictly greater than the installed one
 * -> download capped at `size` -> sha256 -> the APK's package name and versionCode -> the system installer (the user
 * confirms; Android refuses an APK signed by another certificate than the installed app).
 *
 * The page (src/features/selfupdate.ts) decides when to check (setting, startup, every 24 h, online) and shows the
 * state; this class reports it through `emit` (ca79ngNative.onSelfUpdate).
 */
class SelfUpdate(private val activity: Activity, private val emit: (String) -> Unit) {
    private val store = UpdateStore(activity.filesDir, BuildConfig.VERSION_CODE.toLong())
    @Volatile private var state = JSONObject().put("phase", "idle")
    // guarded by this:
    private var busy = false
    private var again = false // a check asked for while one from before the switch changed was still running
    private var jobEpoch = 0
    @Volatile private var epoch = 0 // counts changes of the switch: a check from an earlier one must not keep anything

    init {
        state.put("current", BuildConfig.VERSION_NAME).put("currentCode", BuildConfig.VERSION_CODE)
            .put("currentBeta", BuildConfig.BETA).put("beta", store.beta)
        store.staged()?.let { state.put("phase", "ready").put("available", it.version).put("availableBeta", it.beta).put("action", "install") }
    }

    fun state(): String = state.toString()

    @Synchronized private fun set(vararg kv: Pair<String, Any?>) {
        val o = JSONObject(state.toString())
        for ((k, v) in kv) if (v == null) o.remove(k) else o.put(k, v)
        state = o
        emit(o.toString())
    }

    private fun setIdle() = set("phase" to "idle", "available" to null, "availableBeta" to null, "action" to null,
        "error" to null, "message" to null, "progress" to null, "hint" to null)

    /** Check, and download when newer. Returns false when a check (or an install start) is already running. */
    @Synchronized fun check(): Boolean {
        if (busy) {
            if (epoch != jobEpoch) again = true
            return again
        }
        start(::runCheck)
        return true
    }

    /**
     * 「시험판도 받기」. A running check stops at its next step and keeps nothing; a downloaded test version is deleted
     * when switched off (an install start in progress first ends), a downloaded full version stays.
     */
    @Synchronized fun setBeta(on: Boolean): Boolean {
        if (on != store.beta) {
            if (!store.setBeta(on)) return false
            epoch++
            if (!busy) settle()
        }
        set("beta" to on)
        return true
    }

    /** After the switch changed: only what is still wanted and on disk is offered. */
    private fun settle() {
        if (store.staged() == null || state.optString("phase") != "ready") setIdle()
    }

    /** One job at a time on its own thread; call with the lock held. */
    private fun start(first: () -> Unit) {
        busy = true
        jobEpoch = epoch
        Thread {
            var job = first
            while (true) {
                job()
                val more = synchronized(this) {
                    if (epoch != jobEpoch) settle()
                    jobEpoch = epoch
                    busy = again
                    again = false
                    busy
                }
                if (!more) break
                job = ::runCheck
            }
        }.start()
    }

    private fun runCheck() {
        val mine = epoch
        try {
            run(mine)
        } catch (e: Exception) {
            if (epoch != mine) return // stopped by the switch: start() tidies up
            val code = (e as? UpdateError)?.code ?: "error"
            set("phase" to "error", "error" to code, "message" to (e.message ?: e.toString()), "progress" to null, "checkedAt" to System.currentTimeMillis())
        }
    }

    private fun live(mine: Int) { if (epoch != mine) throw UpdateError("cancelled", null) }

    private fun run(mine: Int) {
        if (state.optString("phase") == "ready" && store.staged() != null) return set()
        set("phase" to "checking", "error" to null, "message" to null, "progress" to null)
        val read = { url: String -> live(mine); String(fetch(url, MAX_MANIFEST.toLong()), Charsets.UTF_8) }
        val pick = if (store.beta) newest(String(fetch(LIST_URL, MAX_LIST_JSON), Charsets.UTF_8), BuildConfig.VERSION_CODE.toLong(), read)
        else latest(String(fetch(LATEST_URL, MAX_RELEASE_JSON), Charsets.UTF_8), read)
        live(mine)
        val a = pick.entry
        if (a == null || a.versionCode <= BuildConfig.VERSION_CODE.toLong()) {
            return set("phase" to "uptodate", "available" to null, "availableBeta" to null, "action" to null, "page" to pick.page, "checkedAt" to System.currentTimeMillis())
        }
        set("available" to a.version, "availableBeta" to pick.beta, "page" to pick.page)
        val url = pick.assets[a.file] ?: throw UpdateError("manifest", "the release has no ${a.file}")
        store.dir.mkdirs()
        val part = File(store.dir, "${a.file}.part")
        set("phase" to "downloading", "progress" to 0)
        download(url, part, a, mine)
        checkApk(part, a)
        synchronized(this) {
            if (epoch != mine) part.delete()
            live(mine)
            if (!store.keep(part, a, pick.beta)) throw UpdateError("write", "cannot keep the download")
            set("phase" to "ready", "action" to "install", "progress" to null, "checkedAt" to System.currentTimeMillis())
        }
    }

    private fun open(url: String): HttpURLConnection {
        val c = try {
            (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 15000
                readTimeout = 30000
                instanceFollowRedirects = true
                setRequestProperty("Accept", if (url.startsWith(API)) "application/vnd.github+json" else "application/octet-stream")
                setRequestProperty("User-Agent", "OpenGrand-android-updater")
            }
        } catch (e: IOException) { throw UpdateError("offline", e.message) }
        val code = try { c.responseCode } catch (e: IOException) { c.disconnect(); throw UpdateError("offline", e.message) }
        httpProblem(code)?.let { c.disconnect(); throw UpdateError(it, "HTTP $code") }
        return c
    }

    private fun fetch(url: String, max: Long): ByteArray {
        val c = open(url)
        try {
            c.inputStream.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val n = input.read(buf); if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > max) throw UpdateError("manifest", "reply too large")
                }
                return out.toByteArray()
            }
        } catch (e: IOException) { throw UpdateError("offline", e.message) } finally { c.disconnect() }
    }

    private fun download(url: String, part: File, a: Entry, mine: Int) {
        val c = open(url)
        val md = MessageDigest.getInstance("SHA-256")
        var got = 0L
        try {
            c.inputStream.use { input ->
                part.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    var last = -1
                    while (true) {
                        val n = input.read(buf); if (n < 0) break
                        live(mine)
                        got += n
                        if (got > a.size) throw UpdateError("size", "download larger than update.json says")
                        md.update(buf, 0, n)
                        out.write(buf, 0, n)
                        val pct = (got * 100 / a.size).toInt()
                        if (pct != last) { last = pct; set("progress" to pct) }
                    }
                }
            }
        } catch (e: IOException) {
            part.delete(); throw UpdateError("offline", e.message)
        } catch (e: UpdateError) {
            part.delete(); throw e
        } finally { c.disconnect() }
        if (got != a.size) { part.delete(); throw UpdateError("size", "got $got of ${a.size} bytes") }
        if (hex(md.digest()) != a.sha256) { part.delete(); throw UpdateError("sha256", "download does not match update.json") }
    }

    /** The APK is this app (package name) at the version update.json promises. */
    private fun checkApk(f: File, a: Entry) {
        val info: PackageInfo = activity.packageManager.getPackageArchiveInfo(f.absolutePath, 0)
            ?: run { f.delete(); throw UpdateError("apk", "not an APK") }
        @Suppress("DEPRECATION") val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        if (info.packageName != activity.packageName || code != a.versionCode) {
            f.delete(); throw UpdateError("apk", "APK is ${info.packageName} $code, expected ${activity.packageName} ${a.versionCode}")
        }
    }

    /** Hand the staged APK (sha256 checked again) to the system installer. */
    @Synchronized fun apply(): Boolean {
        // one job at a time with check(): "installing" is set on the worker only after the sha256, so without this a
        // double tap opened two installer sessions, and a check meanwhile re-downloaded over the APK being copied
        if (busy || state.optString("phase") != "ready") return false
        val s = store.staged() ?: return false
        start {
            try {
                if (UpdateManager.sha256(s.apk) != s.sha256) {
                    store.drop()
                    set("phase" to "error", "error" to "sha256", "message" to "staged APK changed", "action" to null)
                } else {
                    set("phase" to "installing", "hint" to null)
                    // false: 「Install unknown apps」 is off; its switch is open now, the user comes back and taps install again.
                    // true: the user may still cancel the system confirm, so the button stays
                    if (UpdateManager.openSystemInstaller(activity, s.apk)) set("phase" to "ready") else set("phase" to "ready", "hint" to "source")
                }
            } catch (e: Exception) {
                set("phase" to "error", "error" to "install", "message" to (e.message ?: e.toString()))
            }
        }
        return true
    }

    class UpdateError(val code: String, message: String?) : Exception(message ?: code)

    data class Entry(val version: String, val versionCode: Long, val file: String, val sha256: String, val size: Long)
    /** beta: any channel but the full one */
    data class Manifest(val android: Entry?, val beta: Boolean)
    /** The release to compare with this copy; entry null: nothing for a phone */
    data class Pick(val entry: Entry?, val assets: Map<String, String>, val page: String, val beta: Boolean)
    data class Release(val page: String, val assets: Map<String, String>, val prerelease: Boolean = false) {
        companion object {
            fun parse(json: String): Release {
                return parse(try { JSONObject(json) } catch (e: Exception) { throw UpdateError("manifest", "release is not JSON") })
            }

            fun parse(o: JSONObject): Release {
                val list = o.optJSONArray("assets") ?: throw UpdateError("manifest", "release has no assets")
                val assets = HashMap<String, String>()
                for (i in 0 until list.length()) {
                    val a = list.optJSONObject(i) ?: continue
                    val name = a.optString("name"); val url = a.optString("browser_download_url")
                    if (name.isNotEmpty() && url.startsWith("https://")) assets[name] = url
                }
                val page = o.optString("html_url").takeIf { it.startsWith("https://github.com/") } ?: RELEASES_PAGE
                return Release(page, assets, o.optBoolean("prerelease"))
            }
        }
    }

    companion object {
        private const val API = "https://api.github.com/"
        const val LATEST_URL = "${API}repos/int11/opengrand/releases/latest"
        const val LIST_URL = "${API}repos/int11/opengrand/releases?per_page=20"
        const val RELEASES_PAGE = "https://github.com/int11/opengrand/releases/latest"
        const val MANIFEST_NAME = "update.json"
        const val MAX_MANIFEST = 64 * 1024
        private const val MAX_RELEASE_JSON = 1024L * 1024
        private const val MAX_LIST_JSON = 4L * 1024 * 1024
        private const val MAX_ASSET = 1024L * 1024 * 1024
        private val RE_VERSION = Regex("^\\d+(\\.\\d+){0,3}$")
        private val RE_FILE = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
        private val RE_SHA = Regex("^[0-9a-f]{64}$")

        /** Same as updatepolicy.cjs httpProblem: offline / ratelimit / norelease are quiet. */
        fun httpProblem(status: Int): String? = when {
            status == 403 || status == 429 -> "ratelimit"
            status == 404 -> "norelease"
            status in 200..299 -> null
            else -> "http"
        }

        /** Parse update.json and check its android entry. Throws UpdateError("manifest"). */
        fun verifyManifest(text: String): Manifest {
            if (text.length > MAX_MANIFEST) throw UpdateError("manifest", "update.json too large")
            val o = try { JSONObject(text) } catch (e: Exception) { throw UpdateError("manifest", "update.json is not JSON") }
            if (o.opt("schema") != 1) throw UpdateError("manifest", "update.json: bad schema")
            val beta = o.has("channel") && o.opt("channel") != "stable"
            val a = o.optJSONObject("android") ?: return Manifest(null, beta)
            val version = a.opt("version") as? String
            val code = intOf(a.opt("versionCode"))
            val file = a.opt("file") as? String
            val sha = a.opt("sha256") as? String
            val size = intOf(a.opt("size"))
            if (version == null || !RE_VERSION.matches(version) || code == null || code <= 0 ||
                file == null || !RE_FILE.matches(file) || file.contains("..") || file == MANIFEST_NAME ||
                sha == null || !RE_SHA.matches(sha) || size == null || size <= 0 || size > MAX_ASSET) {
                throw UpdateError("manifest", "update.json: bad android entry")
            }
            return Manifest(Entry(version, code, file, sha, size), beta)
        }

        /** Full versions only: what GitHub calls the latest release (`read`: the text behind a URL, or UpdateError). */
        fun latest(json: String, read: (String) -> String): Pick {
            val rel = Release.parse(json)
            val m = verifyManifest(read(rel.assets[MANIFEST_NAME] ?: throw UpdateError("norelease", "the latest release has no update.json")))
            // a test version marked as the latest release by mistake is not offered
            return Pick(if (m.beta) null else m.android, rel.assets, rel.page, false)
        }

        /**
         * With test versions: the highest versionCode over the listed releases, which are not in version order. Drafts
         * and unusable releases are passed over (same rules as selfupdate.cjs findNewest).
         */
        fun newest(json: String, current: Long, read: (String) -> String): Pick {
            val list = try { JSONArray(json) } catch (e: Exception) { throw UpdateError("manifest", "releases: not a list") }
            var best: Pick? = null
            var usable = 0
            var broken: UpdateError? = null
            var missed: UpdateError? = null // one that could not be read now: it may be the newest
            for (i in 0 until list.length()) {
                val o = list.optJSONObject(i) ?: continue
                if (o.optBoolean("draft") || o.optJSONArray("assets") == null) continue
                val rel = Release.parse(o)
                try {
                    val m = verifyManifest(read(rel.assets[MANIFEST_NAME] ?: continue))
                    val a = m.android
                    if (a != null && a.file !in rel.assets) throw UpdateError("manifest", "the release has no ${a.file}")
                    usable++
                    if (a != null && a.versionCode > (best?.entry?.versionCode ?: 0)) best = Pick(a, rel.assets, rel.page, m.beta || rel.prerelease)
                } catch (e: UpdateError) {
                    when (e.code) {
                        "cancelled" -> throw e
                        "manifest" -> broken = e
                        "norelease" -> {}
                        else -> missed = e
                    }
                }
            }
            if ((best?.entry?.versionCode ?: 0) <= current) missed?.let { throw it }
            best?.let { return it }
            if (usable == 0) throw broken ?: UpdateError("norelease", "no release has an update.json")
            return Pick(null, emptyMap(), RELEASES_PAGE, false)
        }

        /** A JSON integer (not 1.5, not "1"), as Long. */
        private fun intOf(v: Any?): Long? = if (v is Int || v is Long) (v as Number).toLong() else null

        fun hex(b: ByteArray): String = b.joinToString("") { "%02x".format(it) }
    }
}
