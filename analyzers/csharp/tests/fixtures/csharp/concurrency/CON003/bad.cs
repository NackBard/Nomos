using System.Threading.Tasks;
namespace F;
public class C
{
    public async Task Run(int[] items)
    {
        foreach (var i in items)
        {
            await Task.Delay(i); // expect
        }
    }
}
