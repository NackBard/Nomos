using System.Threading;
using System.Threading.Tasks;
namespace F;
public class C
{
    public async Task FetchAsync(CancellationToken ct)
    {
        await Task.Delay(1, ct);
    }
}
