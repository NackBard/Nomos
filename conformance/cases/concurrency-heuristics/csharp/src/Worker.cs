using System.Threading;
using System.Threading.Tasks;

namespace Conc.Code;

public class Worker
{
    public static int SharedCounter = 0;

    public async Task BlockingAsync(Task work)
    {
        work.Wait();
        await Task.Delay(1);
    }

    public async void FireAndForget()
    {
        await Task.Delay(1);
    }

    public async Task SequentialLoopAsync(int[] items, CancellationToken ct)
    {
        foreach (var item in items)
        {
            await Task.Delay(item, ct);
        }
    }

    public async Task SafeAsync(CancellationToken ct)
    {
        await Task.Delay(1, ct);
    }
}
