using System;
namespace F;
public class C
{
    public void Watch(IObservable<int> stream, IObserver<int> observer)
    {
        stream.Subscribe(observer); // expect
    }
}
