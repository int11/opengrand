package dev.ca79ng.shell

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShellPolicyTest {
    @Test fun blePermissionsBySdk() {
        assertEquals(listOf("android.permission.BLUETOOTH_SCAN", "android.permission.BLUETOOTH_CONNECT"), ShellPolicy.blePermissions(34))
        assertEquals(listOf("android.permission.ACCESS_FINE_LOCATION"), ShellPolicy.blePermissions(30))
        assertEquals(listOf("android.permission.ACCESS_FINE_LOCATION"), ShellPolicy.blePermissions(23))
    }

    @Test fun chooserTypes() {
        // the app's inputs: OTA payload ".c79", MIDI upload ".mid,.MID,.smf,audio/midi", key file (no accept)
        assertArrayEquals(arrayOf("*/*"), ShellPolicy.chooserMimeTypes(arrayOf(".c79")))
        assertArrayEquals(arrayOf("*/*"), ShellPolicy.chooserMimeTypes(arrayOf(".mid", ".MID", ".smf", "audio/midi")))
        assertArrayEquals(arrayOf("*/*"), ShellPolicy.chooserMimeTypes(arrayOf(".mid,.MID,audio/midi")))
        assertArrayEquals(arrayOf("*/*"), ShellPolicy.chooserMimeTypes(arrayOf("")))
        assertArrayEquals(arrayOf("*/*"), ShellPolicy.chooserMimeTypes(null))
        assertArrayEquals(arrayOf("audio/midi", "audio/x-midi"), ShellPolicy.chooserMimeTypes(arrayOf("audio/midi, audio/x-midi")))
    }

    @Test fun onlyTheAppsOwnPagesOpenInTheApp() {
        for (url in listOf("https://appassets.androidplatform.net/assets/www/index.html", "https://appassets.androidplatform.net/assets/www/index.html?tab=music#score")) assertTrue(url, ShellPolicy.ownPage(url))
        for (url in listOf("https://evil.example/", "http://appassets.androidplatform.net/assets/www/index.html", "https://appassets.androidplatform.net.evil.example/", "https://appassets.androidplatform.net@evil.example/", "file:///sdcard/x.html", "content://x/y", "javascript:1", "data:text/html,x", "intent://x#Intent;end", "about:blank", "")) assertFalse(url, ShellPolicy.ownPage(url))
    }

    @Test fun theBrowserOpensOnlyTheLinkedPages() {
        for (url in listOf("https://github.com/Audiveris/audiveris/releases", "https://github.com/int11/opengrand/releases/latest", "https://github.com/int11/opengrand/releases/tag/v0.2.0")) assertTrue(url, ShellPolicy.externalPage(url))
        for (url in listOf("https://evil.example/?d=secret", "http://github.com/int11/opengrand/releases", "https://github.com.evil.example/int11/opengrand/releases", "https://x@github.com/int11/opengrand/releases", "https://github.com/int11/opengrand/releases/../../../evil", "https://github.com/int11/opengrand/releases/%2e%2e/x", "https://github.com/int11/opengrand/releases?d=1", "https://github.com/int11/opengrand/releases#d", "https://github.com/int11/opengrand/releasesx", "https://github.com/int11/opengrand/releases\n", "intent://github.com/#Intent;end", "")) assertFalse(url, ShellPolicy.externalPage(url))
    }

    @Test fun onlyAPackageTheShellFoundIsFlashed() {
        val dir = java.nio.file.Files.createTempDirectory("dfu").toFile()
        try {
            val firm = java.io.File(dir, "firm/blemidi.zip").apply { parentFile!!.mkdirs(); writeText("x") }
            val other = java.io.File(dir, "other.zip").apply { writeText("x") }
            val missing = java.io.File(dir, "CA79NG/blemidi.zip")
            val found = listOf(firm, missing)
            assertEquals(firm, ShellPolicy.dfuPackage(firm.absolutePath, found))
            for (path in listOf(other.absolutePath, missing.absolutePath, "$dir/firm/../other.zip", "")) assertNull(path, ShellPolicy.dfuPackage(path, found))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun shortStopKeepsTheLink() {
        val l = LinkLifecycle(graceMs = 30_000)
        l.onStop(1_000)
        assertFalse(l.releaseDue(20_000)) // file chooser, quick switch
        assertFalse(l.onStart()) // nothing to reconnect
        assertFalse(l.releaseDue(40_000)) // a check posted before onStart does nothing
    }

    @Test fun severalChosenFilesAllArrive() {
        assertEquals(listOf("a", "b"), ShellPolicy.chosenFiles(true, null, listOf("a", "b")))
        assertEquals(listOf("a", "b"), ShellPolicy.chosenFiles(true, "a", listOf("a", null, "b", "b")))
        assertEquals(listOf("a"), ShellPolicy.chosenFiles(true, "a", emptyList()))
        assertNull(ShellPolicy.chosenFiles<String>(true, null, emptyList()))
        assertNull(ShellPolicy.chosenFiles(false, "a", listOf("a")))
    }

    @Test fun longStopReleasesOnceAndForegroundReconnects() {
        val l = LinkLifecycle(graceMs = 30_000)
        l.onStop(1_000)
        l.onStop(5_000) // a second onStop does not restart the grace
        assertFalse(l.releaseDue(30_000))
        assertTrue(l.releaseDue(31_000))
        assertTrue(l.released)
        assertFalse(l.releaseDue(60_000)) // told once
        assertTrue(l.onStart())
        assertFalse(l.released)
        assertFalse(l.onStart())
    }

    @Test fun forceCloseOnlyWhileStillReleased() {
        val l = LinkLifecycle(graceMs = 30_000)
        l.onStop(1_000)
        assertTrue(l.releaseDue(31_000))
        assertTrue(l.forceCloseDue()) // still away when the force close comes: free the module
        // back in front within FORCE_CLOSE_MS: the page reconnects, the force close posted earlier must not cut it
        assertTrue(l.onStart())
        assertFalse(l.forceCloseDue())
        l.onStop(32_500) // away again right after: still inside the new grace
        assertFalse(l.forceCloseDue())
    }
}
