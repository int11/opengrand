package dev.ca79ng.shell

import org.json.JSONObject
import java.io.File

/**
 * What the online self-update (SelfUpdate) keeps in the app's files: the downloaded APK with its marker, and the
 * 「시험판도 받기」 switch. No Android class here, so the unit tests run it on a plain folder.
 */
class UpdateStore(root: File, private val currentCode: Long) {
    data class Staged(val version: String, val versionCode: Long, val sha256: String, val apk: File, val beta: Boolean)

    val dir = File(root, "selfupdate")
    private val marker = File(dir, "staged.json")
    /** There = the switch is on. Outside `dir`, which goes away with an installed update. */
    private val betaFile = File(root, "selfupdate-beta")

    val beta: Boolean get() = betaFile.exists()

    /** False when it could not be stored. */
    fun setBeta(on: Boolean): Boolean {
        try { if (on) betaFile.writeText("1") else betaFile.delete() } catch (e: Exception) { return false }
        return beta == on
    }

    /** The APK waiting to be installed, or null. One that is spent (installed, or older than what runs), or a test
     *  version while the switch is off, is deleted. */
    fun staged(): Staged? {
        val s = try {
            val o = JSONObject(marker.readText())
            Staged(o.getString("version"), o.getLong("versionCode"), o.getString("sha256"), File(dir, o.getString("file")), o.optBoolean("beta"))
        } catch (e: Exception) { return null }
        if (s.versionCode > currentCode && s.apk.isFile && (beta || !s.beta)) return s
        drop()
        return null
    }

    /** Keep a verified download (`part`, in `dir`). */
    fun keep(part: File, e: SelfUpdate.Entry, beta: Boolean): Boolean {
        val apk = File(dir, e.file)
        apk.delete()
        if (!part.renameTo(apk)) return false
        marker.writeText(JSONObject().put("version", e.version).put("versionCode", e.versionCode).put("file", e.file)
            .put("sha256", e.sha256).put("beta", beta).toString())
        return true
    }

    fun drop() { dir.deleteRecursively() }
}
