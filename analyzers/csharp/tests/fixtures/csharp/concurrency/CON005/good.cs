using System;
namespace F;
public class C
{
    public IDisposable Watch(IObservable<int> stream, IObserver<int> observer)
    {
        var sub = stream.Subscribe(observer);
        return sub;
    }
}
