using System.Threading.Tasks;
namespace F;
public class C
{
    public async Task Run(Task work)
    {
        work.Wait(); // expect
        await Task.Delay(1);
    }
}
