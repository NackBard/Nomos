namespace Nomos.Analyzers.Profiles;

/// <summary>CON001: Flags synchronous blocking calls inside async functions.</summary>
[Analyzer("CON001", Categories.Concurrency, Title = "Blocking call in async context", Severity = Severity.Major,
    Paradigms = [Paradigms.Concurrency],
    Description = "A synchronous blocking call (such as Task.Wait, .Result, Thread.Sleep) inside an async function.")]
public sealed class BlockingInAsyncAnalyzer : AnalyzerBase
{
    private const string ResultMember = ".Result";
    private const string GetResultCall = "GetAwaiter().GetResult()";

    /// <inheritdoc />
    public override void Analyze(AnalysisContext context)
    {
        foreach (var callable in context.Callables)
        {
            if (callable.Body is null) continue;
            if (!callable.Has(Modifiers.Async) && !callable.Body.All<AwaitExpression>().Any()) continue;

            foreach (var call in callable.Body.All<InvocationExpression>())
            {
                var blocking = BlockingCallName(call);
                if (blocking is null) continue;
                context.Report(
                    Confidence.High,
                    call.Location,
                    $"{callable.Name} performs blocking call {blocking} in an async context",
                    $"Synchronous waiting or I/O ({blocking}) blocks the current thread or event loop instead of yielding control. Prefer an async equivalent or offload blocking work to a dedicated executor.",
                    symbol: callable.Id);
            }

            foreach (var access in callable.Body.All<MemberAccessExpression>())
            {
                if (!IsTaskResultAccess(access)) continue;
                context.Report(
                    Confidence.High,
                    access.Location,
                    $"{callable.Name} performs blocking call {ResultMember} in an async context",
                    $"Synchronous waiting or I/O ({ResultMember}) blocks the current thread or event loop instead of yielding control. Prefer an async equivalent or offload blocking work to a dedicated executor.",
                    symbol: callable.Id);
            }
        }
    }

    private static string? BlockingCallName(InvocationExpression call)
    {
        var name = call.Target.Name;
        var receiver = call.Receiver switch
        {
            NameExpression n => n.Symbol.Name,
            MemberAccessExpression m => m.Member.Name,
            _ => null,
        };

        if (name == "Sleep" && (receiver == "Thread" || call.Target.DeclaringTypeId == "System.Threading.Thread"))
            return "Thread.Sleep";
        if (name is "Wait" or "WaitAll" or "WaitAny")
        {
            if (receiver == "Task" || call.Target.DeclaringTypeId?.StartsWith("System.Threading.Tasks.Task", StringComparison.Ordinal) == true)
                return $"Task.{name}";
            if (name == "Wait" && call.Arguments.Count == 0 && (call.Target.DeclaringTypeId is null || call.Target.DeclaringTypeId.Contains("Task", StringComparison.Ordinal)))
                return "Task.Wait";
        }
        if (name == "WaitOne" && (call.Target.DeclaringTypeId?.Contains("WaitHandle", StringComparison.Ordinal) == true || call.Target.DeclaringTypeId is null))
            return "WaitOne";
        if (name == "GetResult" && call.Receiver is InvocationExpression { Target.Name: "GetAwaiter" })
            return GetResultCall;
        return null;
    }

    private static bool IsTaskResultAccess(MemberAccessExpression access)
    {
        if (access.Member.Name != "Result") return false;
        var declaring = access.Member.DeclaringTypeId;
        if (declaring is null) return false;
        return declaring.StartsWith("System.Threading.Tasks.Task", StringComparison.Ordinal)
            || declaring.StartsWith("System.Threading.Tasks.ValueTask", StringComparison.Ordinal);
    }
}

/// <summary>CON002: Flags fire-and-forget async operations and async void methods.</summary>
[Analyzer("CON002", Categories.Concurrency, Title = "Unobserved background task", Severity = Severity.Major,
    Paradigms = [Paradigms.Concurrency],
    Description = "A fire-and-forget async operation or async void method started without awaiting or observing its result.")]
public sealed class UnobservedTaskAnalyzer : AnalyzerBase
{
    /// <inheritdoc />
    public override void Analyze(AnalysisContext context)
    {
        foreach (var callable in context.Callables)
        {
            if (callable.Has(Modifiers.Async) && callable.ReturnType is null && !IsEventHandler(callable))
            {
                context.Report(
                    Confidence.Medium,
                    callable.Location,
                    $"{callable.Name} is declared async void",
                    $"Exceptions thrown by an async void method cannot be caught by the caller and typically crash the process. Return Task unless this is a framework event handler.",
                    symbol: callable.Id);
            }

            if (callable.Body is null) continue;
            foreach (var stmt in callable.Body.All<ExpressionStatement>())
            {
                if (stmt.Expression is not InvocationExpression call) continue;
                var taskCall = UnobservedCallName(call);
                if (taskCall is null) continue;
                context.Report(
                    Confidence.Medium,
                    stmt.Location,
                    $"{callable.Name} starts {taskCall} without awaiting or observing its result",
                    $"The started task or coroutine ({taskCall}) is neither awaited, returned, nor attached to a handler or structured scope; failures and lifetime are unobserved.",
                    symbol: callable.Id);
            }
        }
    }

    private static bool IsEventHandler(Callable callable)
    {
        if (callable.Parameters.Count != 2) return false;
        var second = callable.Parameters[1].Type?.SimpleName ?? string.Empty;
        return second.EndsWith("EventArgs", StringComparison.Ordinal);
    }

    private static string? UnobservedCallName(InvocationExpression call)
    {
        var receiver = call.Receiver switch
        {
            NameExpression n => n.Symbol.Name,
            MemberAccessExpression m => m.Member.Name,
            _ => null,
        };
        if (receiver == "Task" && call.Target.Name == "Run") return "Task.Run";
        if (receiver == "Factory" && call.Target.Name == "StartNew") return "Task.Factory.StartNew";
        return null;
    }
}

/// <summary>CON003: Flags await inside loops and locks held across await points.</summary>
[Analyzer("CON003", Categories.Concurrency, Title = "Sequential await in loop or lock held across await", Severity = Severity.Minor,
    Paradigms = [Paradigms.Concurrency],
    Description = "An await expression inside a loop body or inside a lock scope.")]
public sealed class AwaitInLoopOrLockAnalyzer : AnalyzerBase
{
    private const string LockKind = "lock";

    /// <inheritdoc />
    public override void Analyze(AnalysisContext context)
    {
        foreach (var callable in context.Callables)
        {
            if (callable.Body is null) continue;
            Visit(callable.Body, inLoop: false, inLock: false, callable, context);
        }
    }

    private static void Visit(IrNode node, bool inLoop, bool inLock, Callable callable, AnalysisContext context)
    {
        switch (node)
        {
            case LambdaExpression:
                return;
            case LoopStatement loop:
                if (loop.Iterable is not null) Visit(loop.Iterable, inLoop, inLock, callable, context);
                if (loop.Condition is not null) Visit(loop.Condition, inLoop, inLock, callable, context);
                Visit(loop.Body, inLoop: true, inLock, callable, context);
                return;
            case ScopedStatement { Keyword: LockKind } scoped:
                Visit(scoped.Body, inLoop, inLock: true, callable, context);
                return;
            case AwaitExpression awaitExpr:
                if (inLock)
                {
                    context.Report(
                        Confidence.Medium,
                        awaitExpr.Location,
                        $"{callable.Name} holds a lock across an await point",
                        $"Holding a synchronization lock ({LockKind}) while suspended at await keeps other tasks blocked for the full duration of the async call and risks deadlocks.",
                        symbol: callable.Id);
                }
                else if (inLoop)
                {
                    context.Report(
                        Confidence.Medium,
                        awaitExpr.Location,
                        $"{callable.Name} awaits inside a loop",
                        $"Each iteration waits for the previous async operation to finish before starting the next. If iterations are independent, batch them (for example with Task.WhenAll, Promise.all, or asyncio.gather); if ordering is required, the loop is intentional.",
                        symbol: callable.Id);
                }
                Visit(awaitExpr.Operand, inLoop, inLock, callable, context);
                return;
            default:
                foreach (var child in node.Children)
                    Visit(child, inLoop, inLock, callable, context);
                return;
        }
    }
}

/// <summary>CON004: Flags unsynchronized shared mutable state in modules with active concurrency.</summary>
[Analyzer("CON004", Categories.Concurrency, Title = "Shared mutable state in concurrent module", Severity = Severity.Major,
    Paradigms = [Paradigms.Concurrency],
    Description = "A module with active concurrency evidence that exposes static or module-level mutable state without visible synchronization primitives.")]
public sealed class SharedMutableStateAnalyzer : AnalyzerBase
{
    /// <inheritdoc />
    public override void Analyze(AnalysisContext context)
    {
        foreach (var module in context.Modules)
        {
            var evidence = ParadigmSigns.Collect(context.Model, module);
            if (evidence.Any(e => e.Kind == "conc.locks")) continue;

            foreach (var global in module.Globals.Where(g => !g.IsReadOnly && !g.IsConstant))
            {
                Report(context, module, global.Name, global.Location, global.Id);
            }

            foreach (var type in module.AllTypes)
            {
                foreach (var field in type.Fields.Where(f => f.IsStatic && !f.IsReadOnly && !f.IsConstant))
                {
                    Report(context, module, field.Name, field.Location, field.Id);
                }
                foreach (var prop in type.Properties.Where(p => p.IsStatic && p.SetterVisibility is not null))
                {
                    Report(context, module, prop.Name, prop.Location, prop.Id);
                }
            }
        }
    }

    private static void Report(AnalysisContext context, ModuleDecl module, string name, SourceLocation location, string symbol)
    {
        context.Report(
            Confidence.Low,
            location,
            $"Module {module.Name} combines concurrency with unsynchronized mutable state ({name})",
            $"This module has active concurrency evidence but no visible synchronization primitives (conc.locks), while exposing mutable state ({name}). Verify whether concurrent tasks can access it simultaneously; this is a module-level heuristic, not a race proof.",
            module.Name,
            symbol);
    }
}

/// <summary>CON005: Flags discarded reactive Subscribe calls without a bounding operator.</summary>
[Analyzer("CON005", Categories.Concurrency, Title = "Unmanaged reactive subscription", Severity = Severity.Minor,
    Paradigms = [Paradigms.Concurrency],
    Description = "A reactive Subscribe call whose returned IDisposable is discarded without a lifecycle-bounding operator.")]
public sealed class UnmanagedSubscriptionAnalyzer : AnalyzerBase
{
    private static readonly HashSet<string> BoundingOperators = ["Take", "TakeUntil", "TakeWhile", "FirstAsync", "SingleAsync", "LastAsync"];
    private const string SubscribeCall = "Subscribe";

    /// <inheritdoc />
    public override void Analyze(AnalysisContext context)
    {
        foreach (var callable in context.Callables)
        {
            if (callable.Body is null) continue;
            foreach (var stmt in callable.Body.All<ExpressionStatement>())
            {
                if (stmt.Expression is not InvocationExpression call) continue;
                if (call.Target.Name != SubscribeCall) continue;
                if (HasBoundingOperator(call.Receiver)) continue;
                context.Report(
                    Confidence.Medium,
                    stmt.Location,
                    $"{callable.Name} discards the subscription returned by {SubscribeCall}",
                    $"The result of {SubscribeCall} is not stored for disposal and no bounding operator (such as takeUntil, take, or first) is visible in the chain. Store the subscription or bound its lifetime if the stream can outlive the caller.",
                    symbol: callable.Id);
            }
        }
    }

    private static bool HasBoundingOperator(Expression? expr)
    {
        var current = expr;
        while (current is InvocationExpression inv)
        {
            if (BoundingOperators.Contains(inv.Target.Name)) return true;
            current = inv.Receiver;
        }
        return false;
    }
}

/// <summary>CON006: Flags public async methods that do not accept a CancellationToken.</summary>
[Analyzer("CON006", Categories.Concurrency, Title = "Missing cancellation propagation", Severity = Severity.Minor,
    Paradigms = [Paradigms.Concurrency],
    Description = "A public async function performing asynchronous work without accepting a CancellationToken parameter.")]
public sealed class MissingCancellationAnalyzer : AnalyzerBase
{
    private const string TokenType = "CancellationToken";

    /// <inheritdoc />
    public override void Analyze(AnalysisContext context)
    {
        foreach (var callable in context.Callables)
        {
            if (callable.Visibility != Visibility.Public) continue;
            if (callable.Kind is not (CallableKind.Method or CallableKind.Function)) continue;
            if (!callable.Has(Modifiers.Async) || callable.ReturnType is null) continue;
            if (callable.Has(Modifiers.Override) || callable.Implements.Count > 0) continue;
            if (callable.Body is null || !callable.Body.All<AwaitExpression>().Any()) continue;
            if (callable.Parameters.Any(p => p.Type?.SimpleName == TokenType)) continue;

            context.Report(
                Confidence.Low,
                callable.Location,
                $"Public async function {callable.Name} does not accept a cancellation parameter ({TokenType})",
                $"Accepting {TokenType} lets callers cancel pending work on timeouts or shutdown. Ignore this heuristic for short local helpers or callbacks fixed by an external interface.",
                symbol: callable.Id);
        }
    }
}
