using System.Text.Json.Nodes;
using Lapin.Host;
using Lapin.Platform;
using Lapin.Protocol;

namespace Lapin.Engine.Tests;

public sealed class BatchFailureTests
{
    const string Marker = "PRIVATE_MARKER";

    sealed class Probe : ILapinModule
    {
        public string Id => "probe";
        public string Name => "Probe";
        readonly CommandException rejection = new("test.code", "user", Marker, [Marker], "class");

        public void Register(IModuleRegistry r)
        {
            r.Command("reject", "Reject", (_, _) => throw rejection);
            r.Command("fail", "Fail", (_, _) => throw new InvalidOperationException(Marker));
            r.Command("cancel", "Cancel", (_, _) => throw new TaskCanceledException(Marker));
        }
    }

    readonly Fixture f = new(new Probe());
    readonly EngineDispatcher dispatcher;

    public BatchFailureTests()
    {
        f.Session.Saved(Path.Combine(Path.GetTempPath(), Guid.NewGuid() + ".lapin"));
        dispatcher = new EngineDispatcher(f.Session, PackageFiles.Create()) { ContractsOnly = true };
        Assert.Null(Call("begin")["error"]);
    }

    static JsonObject Step(string name, JsonObject? args = null) => new() { ["command"] = name, ["args"] = args };
    static JsonObject Good() => Step("storey.create", new() { ["name"] = Marker });
    static JsonObject Batch(params JsonNode?[] steps) => Step("edit.batch", new() { ["steps"] = new JsonArray(steps) });

    JsonObject Call(string op, JsonObject? call = null, string method = "project.astra")
    {
        JsonObject p = new() { ["op"] = op, ["path"] = f.Session.Path, ["version"] = f.Session.DocumentVersion, ["call"] = call };
        JsonObject msg = new() { ["id"] = Marker, ["method"] = method, ["params"] = method == "project.astra" ? p : call!.DeepClone() };
        using var header = BinaryFrame.Decode(dispatcher.Handle(msg.ToJsonString()).Reply).Header;
        return JsonNode.Parse(header.RootElement.GetRawText())!.AsObject();
    }

    static void Check(JsonObject reply, string reason, int? step = null, string? command = null)
    {
        Assert.NotNull(reply["error"]);
        JsonObject expected = new() { ["stage"] = step == null ? "batch" : "step", ["reason"] = reason };
        if (step != null) expected["step"] = step;
        if (command != null) expected["command"] = command;
        var actual = reply["batchFailure"];
        Assert.DoesNotContain(Marker, actual?.ToJsonString() ?? "");
        Assert.Equal(expected.ToJsonString(), actual?.ToJsonString());
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    public void Rejection_keeps_original_contract_and_exact_position(int position)
    {
        JsonNode[] steps = [Good(), Good(), Good()];
        steps[position - 1] = Step("probe.reject");
        var reply = Call("execute", Batch(steps));
        Check(reply, "command_rejected", position, "probe.reject");
        Assert.Equal("test.code", (string?)reply["code"]);
        Assert.Equal("user", (string?)reply["userMessage"]);
        Assert.Equal(Marker, (string?)reply["detail"]);
        Assert.Equal(Marker, (string?)reply["error"]);
        Assert.Equal(Marker, (string?)reply["focusIds"]![0]);
        Assert.Equal("class", (string?)reply["class"]);
    }

    [Fact]
    public void Structure_and_preflight_do_not_imply_execution()
    {
        Check(Call("execute", Batch()), "invalid_structure");
        Check(Call("execute", Step("edit.batch", new() { ["steps"] = Marker })), "invalid_structure");
        Check(Call("execute", Step("edit.batch", new() { ["steps"] = new JsonArray(Good()), ["label"] = 1 })), "invalid_structure");
        Check(Call("execute", Batch(Good(), new JsonObject { ["command"] = 1 })), "invalid_structure");
        Check(Call("execute", Batch(Good(), Step("scripting." + Marker))), "command_rejected");
    }

    [Fact]
    public void Step_failure_does_not_echo_unrecognized_names_or_arguments()
    {
        Check(Call("execute", Batch(Good(), null)), "invalid_structure", 2);
        Check(Call("execute", Batch(Good(), new JsonObject())), "invalid_structure", 2);
        Check(Call("execute", Batch(Good(), Marker)), "invalid_structure", 2);
        Check(Call("execute", Batch(Good(), Step(""))), "invalid_structure", 2);
        Check(Call("execute", Batch(Good(), Batch(Good()))), "nested_batch", 2);
        Check(Call("execute", Batch(Good(), Step(Marker))), "unknown_command", 2);
        Check(Call("execute", Batch(Good(), Step("probe.fail"))), "exception", 2, "probe.fail");
        Check(Call("execute", Batch(Good(), Step("probe.cancel"))), "cancelled", 2, "probe.cancel");
    }

    [Fact]
    public void Cancellation_between_steps_is_not_a_failed_step()
    {
        var done = new List<int>();
        dispatcher.Progress = p =>
        {
            if ((string?)p["stage"] != CoreModule.BatchStage) return;
            done.Add((int)p["done"]!);
            dispatcher.CancelLong();
        };
        Check(Call("execute", Batch(Good(), Good())), "cancelled");
        Assert.Equal([1], done);
    }

    [Fact]
    public void Reused_exception_keeps_its_type_and_only_matches_its_own_arguments()
    {
        JsonObject args = new() { ["steps"] = new JsonArray(Step("probe.reject")) };
        var error = Assert.Throws<CommandException>(() => f.Run("edit.batch", args));
        Assert.Equal(1, BatchFailure.From(error, args)?.Step);
        Assert.Null(BatchFailure.From(error, args.DeepClone().AsObject()));
        Assert.Same(error, Assert.Throws<CommandException>(() => f.Run("probe.reject", [])));
        Check(Call("execute", Batch(Good(), Step("probe.reject"))), "command_rejected", 2, "probe.reject");
        Assert.Null(BatchFailure.From(error, args));
        Assert.True(f.Session.StepOpen);
        f.Session.Rollback();
        var refused = Call("execute", Batch(Step("probe.reject")));
        Assert.NotNull(refused["error"]);
        Assert.False(refused.ContainsKey("batchFailure"));
    }

    [Fact]
    public void Progress_sink_failure_is_not_a_command_failure()
    {
        dispatcher.Progress = _ => throw new InvalidOperationException(Marker);
        Check(Call("execute", Batch(Good())), "exception");
    }

    [Fact]
    public void Only_the_failing_astra_batch_gets_metadata()
    {
        Check(Call("execute", Batch(Step(Marker))), "unknown_command", 1);
        var success = Call("execute", Batch(Good(), Good()));
        Assert.Null(success["error"]);
        Assert.Equal(2, success["result"]!.AsArray().Count);
        Assert.False(success.ContainsKey("batchFailure"));
        foreach (var reply in new[] { Call("execute", Step("probe.reject")), Call("query", Batch(Good())),
            Call("execute", Batch(Step(Marker)), "doc.execute") })
        {
            Assert.NotNull(reply["error"]);
            Assert.False(reply.ContainsKey("batchFailure"));
        }
        Check(Call("execute", Batch(Good(), Step("element.rename"))), "command_rejected", 2, "element.rename");
    }
}
