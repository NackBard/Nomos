using System.Threading.Tasks;
namespace F;
public class C
{
    public static int Counter = 0; // expect
    public async Task Run() => await Task.Delay(1);
}
