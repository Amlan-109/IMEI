package ai.venice.tracker

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Append-only JSON-lines queue. Survives process death and reboot, which is the
 * whole point: a dead zone must not cost the route.
 */
class Queue(ctx: Context) {

    private val file = File(ctx.filesDir, "queue.jsonl")
    private val lock = Mutex()

    suspend fun push(line: String) = withContext(Dispatchers.IO) {
        lock.withLock {
            file.appendText(line.replace("\n", " ") + "\n")
            trim()
        }
    }

    suspend fun snapshot(limit: Int = 200): List<String> = withContext(Dispatchers.IO) {
        lock.withLock {
            if (!file.exists()) return@withLock emptyList()
            file.readLines().filter { it.isNotBlank() }.take(limit)
        }
    }

    suspend fun dropFirst(n: Int) = withContext(Dispatchers.IO) {
        lock.withLock {
            if (!file.exists()) return@withLock
            val rest = file.readLines().filter { it.isNotBlank() }.drop(n)
            if (rest.isEmpty()) file.delete() else file.writeText(rest.joinToString("\n", postfix = "\n"))
        }
    }

    suspend fun size(): Int = withContext(Dispatchers.IO) {
        lock.withLock { if (file.exists()) file.readLines().count { it.isNotBlank() } else 0 }
    }

    private fun trim() {
        val lines = file.readLines()
        if (lines.size <= MAX) return
        file.writeText(lines.takeLast(MAX).joinToString("\n", postfix = "\n"))
    }

    companion object {
        private const val MAX = 5000
    }
}