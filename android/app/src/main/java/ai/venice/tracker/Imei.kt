package ai.venice.tracker

/** GSMA check digit, same rules as the server. */
object Imei {

    private fun luhn(s: String): Boolean {
        if (s.length != 15) return false
        var sum = 0
        var alt = false
        for (i in s.indices.reversed()) {
            var d = s[i] - '0'
            if (alt) {
                d *= 2
                if (d > 9) d -= 9
            }
            sum += d
            alt = !alt
        }
        return sum % 10 == 0
    }

    private fun checkDigit(first14: String): Int {
        var sum = 0
        for (i in 0 until 14) {
            var d = first14[i] - '0'
            if (i % 2 == 1) {
                d *= 2
                if (d > 9) d -= 9
            }
            sum += d
        }
        return (10 - (sum % 10)) % 10
    }

    /** 15 digits when the check digit holds, a completed 14-digit prefix, else null. */
    fun complete(raw: String?): String? {
        val d = (raw ?: "").filter { it.isDigit() }
        if (d.length == 15) return if (luhn(d)) d else null
        if (d.length == 14) {
            val full = d + checkDigit(d)
            return if (luhn(full)) full else null
        }
        return null
    }
}