using System.Threading.Tasks;
namespace F;
public class C
{
    public async Task Run(Task work)
    {
        await work;
        await Task.Delay(1);
    }
}
