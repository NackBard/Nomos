using System.Threading.Tasks;
namespace F;
public class C
{
    private static readonly object Gate = new();
    public static int Counter = 0;
    public async Task Run()
    {
        lock (Gate) { Counter++; }
        await Task.Delay(1);
    }
}
