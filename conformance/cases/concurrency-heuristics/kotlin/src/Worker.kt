package conc.code

var sharedCounter = 0

class Worker {
    suspend fun blockingSuspend() {
        Thread.sleep(10)
    }

    fun fireAndForget() {
        GlobalScope.launch {
            sharedCounter += 1
        }
    }

    suspend fun sequentialLoop(items: List<Int>, work: suspend (Int) -> Unit) {
        for (item in items) {
            work(item)
        }
    }
}
