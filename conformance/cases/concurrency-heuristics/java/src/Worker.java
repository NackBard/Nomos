package conc.code;

import java.util.concurrent.CompletableFuture;

public class Worker {
    public static int sharedCounter = 0;

    public CompletableFuture<Integer> blockingFuture(CompletableFuture<Integer> work) throws Exception {
        int value = work.get();
        return CompletableFuture.completedFuture(value);
    }

    public void fireAndForget() {
        CompletableFuture.runAsync(() -> sharedCounter++);
    }
}
