package dev.ca79ng.shell

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

/**
 * Saves a file the page made (src/ui/savefile.ts: a recording's MusicXML / MIDI, the panel screen picture) where the
 * user picks: the system "create document" picker (Storage Access Framework), so no storage permission is needed.
 * WebView has neither `<a download>` nor Web Share for files, so this is the only save path in the shell.
 *
 * Protocol (bridge methods in MainActivity, the page side in src/transport/android.ts):
 *   saveBegin(name, mime) -> id         bytes are staged in cacheDir/save/<id> ("" = cannot stage)
 *   saveChunk(id, base64) -> boolean    appended in order; the page sends several chunks for a large file
 *   saveCommit(id) -> boolean           opens the picker; false = no picker could open (the error is reported too)
 *   saveAbort(id)                       drops the staged bytes
 * The outcome comes back as `report` JSON {id, status: "saved" | "cancelled" | "error", error?}
 * (ca79ngNative.onSave). One picker at a time: a commit while another waits reports the older one cancelled.
 */
class FileSaver(private val activity: Activity, private val report: (String) -> Unit) {
    private class Staged(val name: String, val mime: String, val file: File)

    private val dir = File(activity.cacheDir, "save")
    private val staged = HashMap<String, Staged>()
    private var awaiting: String? = null
    private var seq = 0

    @Synchronized fun begin(name: String, mime: String): String = try {
        if (staged.isEmpty() && awaiting == null) dir.listFiles()?.forEach { it.delete() } // leftovers of a killed process
        dir.mkdirs()
        val id = "s${System.currentTimeMillis()}-${++seq}"
        val f = File(dir, id)
        f.writeBytes(ByteArray(0))
        staged[id] = Staged(name.ifBlank { "file" }, mime.ifBlank { "application/octet-stream" }, f)
        id
    } catch (e: Exception) {
        ""
    }

    @Synchronized fun chunk(id: String, b64: String): Boolean {
        val s = staged[id] ?: return false
        if (awaiting == id) return false
        return try {
            FileOutputStream(s.file, true).use { it.write(Base64.decode(b64, Base64.DEFAULT)) }
            true
        } catch (e: Exception) {
            false
        }
    }

    @Synchronized fun abort(id: String) {
        if (awaiting == id) awaiting = null
        staged.remove(id)?.file?.delete()
    }

    /** Main thread. */
    fun commit(id: String, requestCode: Int): Boolean {
        val s = synchronized(this) {
            val s = staged[id] ?: return false
            awaiting?.let { if (it != id) finish(it, "cancelled") }
            awaiting = id
            s
        }
        val pick = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(s.mime).putExtra(Intent.EXTRA_TITLE, s.name)
        return try {
            activity.startActivityForResult(pick, requestCode)
            true
        } catch (e: Exception) {
            synchronized(this) { finish(id, "error", "no file picker on this device") }
            false
        }
    }

    /** onActivityResult of the picker (main thread): copy off the main thread, then report. */
    fun onResult(resultCode: Int, data: Intent?) {
        val id = synchronized(this) { awaiting.also { awaiting = null } } ?: return
        val uri: Uri? = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            synchronized(this) { finish(id, "cancelled") }
            return
        }
        val s = synchronized(this) { staged[id] } ?: return
        Thread {
            val err = try {
                val out = try {
                    activity.contentResolver.openOutputStream(uri, "wt")
                } catch (e: Exception) {
                    activity.contentResolver.openOutputStream(uri, "w") // providers without truncate mode
                } ?: throw IllegalStateException("cannot open the chosen file")
                out.use { o -> s.file.inputStream().use { it.copyTo(o) } }
                null
            } catch (e: Exception) {
                e.message ?: e.javaClass.simpleName
            }
            synchronized(this) { if (err == null) finish(id, "saved") else finish(id, "error", err) }
        }.start()
    }

    private fun finish(id: String, status: String, error: String? = null) {
        staged.remove(id)?.file?.delete()
        val o = JSONObject().put("id", id).put("status", status)
        if (error != null) o.put("error", error)
        report(o.toString())
    }
}
