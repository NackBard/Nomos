using System.Threading.Tasks;
namespace F;
public class C
{
    public async Task FetchAsync() // expect
    {
        await Task.Delay(1);
    }
}
