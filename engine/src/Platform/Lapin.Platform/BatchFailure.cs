using System.Text.Json.Nodes;

namespace Lapin.Platform;

/// <summary>Only the failing batch handler knows the step. Match its actual arguments by identity
/// so even a reused exception cannot attribute an earlier failure to a new dispatch.</summary>
public sealed record BatchFailure(string Stage, string Reason, int? Step = null, string? Command = null)
{
    static readonly object Key = new();
    sealed record Origin(WeakReference<JsonObject> Args, BatchFailure Failure);

    // Exception filter: never intercept the exception or change how the transaction handles it.
    internal static bool Record(Exception error, JsonObject args, int? step, string? command, string? reason)
    {
        if (!error.Data.IsReadOnly)
            error.Data[Key] = new Origin(new(args), new(step.HasValue ? "step" : "batch",
                error is OperationCanceledException ? "cancelled" : reason ??
                (error is CommandException ? "command_rejected" : "exception"), step, command));
        return false;
    }

    public static BatchFailure? From(Exception error, JsonObject args) =>
        error.Data[Key] is Origin origin && origin.Args.TryGetTarget(out var source) && ReferenceEquals(source, args)
            ? origin.Failure : null;
}
