using System.Threading.Tasks;
namespace F;
public class C
{
    public async Task Run(int[] items)
    {
        await Task.WhenAll(System.Linq.Enumerable.Select(items, i => Task.Delay(i)));
    }
}
