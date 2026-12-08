using System.Threading.Tasks;
namespace F;
public class C
{
    public async void Fire() // expect
    {
        await Task.Delay(1);
    }
}
