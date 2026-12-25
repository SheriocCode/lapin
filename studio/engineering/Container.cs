using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

namespace Lapin.Engineering;

// Fail closed. Use a unique, capability-free LPAC SID per invocation and create
// the suspended process in a one-process kill-on-close job. Never run guest code
// before querying the actual child's token, even if process creation succeeded.
internal sealed unsafe class Container : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfoEx
    {
        public int size;
        public nint reserved, desktop, title;
        public uint x,y,cx,cy,charsX,charsY,fill,flags;
        public ushort show,pad;
        public nint reserved2, stdin, stdout, stderr, attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public nint process, thread; public uint pid, tid; }
    [StructLayout(LayoutKind.Sequential)]
    struct Capabilities { public nint sid, caps; public uint count, reserved; }
    [StructLayout(LayoutKind.Sequential)]
    struct Limits
    {
        public long processTime, jobTime;
        public uint flags;
        public nuint minSet, maxSet;
        public uint active;
        public nuint affinity;
        public uint priority, scheduler;
        public fixed ulong io[6];
        public nuint processMemory, jobMemory, peakProcess, peakJob;
    }
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out nint sid);
    [DllImport("advapi32.dll")] static extern nint FreeSid(nint sid);
    [DllImport("advapi32.dll",SetLastError = true)] static extern bool OpenProcessToken(nint process, uint access, out nint token);
    [DllImport("advapi32.dll",SetLastError = true)] static extern bool GetTokenInformation(nint token, int info, void* data, uint length, out uint size);
    [DllImport("kernel32.dll",SetLastError = true)] static extern nint CreateJobObjectW(nint security, nint name);
    [DllImport("kernel32.dll",SetLastError = true)] static extern bool SetInformationJobObject(nint job, int type, void* info, uint length);
    [DllImport("kernel32.dll",SetLastError = true)] static extern bool InitializeProcThreadAttributeList(nint list, int count, uint flags, ref nuint size);
    [DllImport("kernel32.dll",SetLastError = true)] static extern bool UpdateProcThreadAttribute(nint list, uint flags, nuint attr, void* data, nuint length, nint previous, nint size);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(nint list);
    [DllImport("kernel32.dll",CharSet = CharSet.Unicode,SetLastError = true)] static extern bool CreateProcessW(string exe, char[] command, nint processSecurity, nint threadSecurity, bool inheritHandles, uint flags, string env, string cwd, ref StartupInfoEx startup, out ProcessInfo proc);
    [DllImport("kernel32.dll",SetLastError = true)] static extern uint ResumeThread(nint thread);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(nint handle, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(nint handle, out uint status);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(nint handle);

    internal readonly string Folder;
    nint sid, job;
    ProcessInfo proc;
    static void Check(bool ok, string step)
    {
        if (!ok) throw new InvalidOperationException(step + "-" + Marshal.GetLastWin32Error());
    }

    public Container(string root)
    {
        if (!OperatingSystem.IsWindows() || IntPtr.Size != 8) throw new PlatformNotSupportedException();
        Folder = Path.Combine(root, Guid.NewGuid().ToString("N"));
        if (DeriveAppContainerSidFromAppContainerName("Lapin.Experiment." + Path.GetFileName(Folder), out sid) != 0)
            throw new InvalidOperationException("sid");
        try
        {
            // Apply permissions only to the new runtime copy. Existing SDK,
            // workspace, home and Python installation ACLs are left untouched.
            var dir = Directory.CreateDirectory(Folder);
            var acl = dir.GetAccessControl();
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid),
                FileSystemRights.ReadAndExecute, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None, AccessControlType.Allow));
            dir.SetAccessControl(acl);
            job = CreateJobObjectW(0, 0);
            Check(job != 0, "job");
            var limits = new Limits { flags = 0x2000 | 0x100 | 8, active = 1, processMemory = 512 * 1024 * 1024 };
            Check(SetInformationJobObject(job, 9, &limits, (uint)sizeof(Limits)), "limit");
            uint ui = 0xff;
            Check(SetInformationJobObject(job, 4, &ui, sizeof(uint)), "ui");
        }
        catch { Dispose(); throw; }
    }

    static bool LessPrivileged(nint process)
    {
        Check(OpenProcessToken(process, 8, out nint token), "token");
        try
        {
            int container = 0, lpac = 0;
            Check(GetTokenInformation(token, 29, &container, 4, out _), "container");
            Check(GetTokenInformation(token, 46, &lpac, 4, out _), "lpac");
            return container != 0 && lpac != 0;
        }
        finally { CloseHandle(token); }
    }

    internal static void RequireGuest()
    {
        if (!LessPrivileged(-1)) throw new InvalidOperationException("guest");
    }

    public string Run(string executable, string args, byte[] request)
    {
        using var input = new AnonymousPipeServerStream(PipeDirection.Out, HandleInheritability.Inheritable);
        using var output = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.Inheritable);
        nint* handles = stackalloc nint[] { input.ClientSafePipeHandle.DangerousGetHandle(), output.ClientSafePipeHandle.DangerousGetHandle() };
        nuint size = 0;
        InitializeProcThreadAttributeList(0, 4, 0, ref size);
        nint list = Marshal.AllocHGlobal((int)size);
        Check(InitializeProcThreadAttributeList(list, 4, 0, ref size), "attributes");
        try
        {
            var caps = new Capabilities { sid = sid };
            uint optOut = 1;
            nint owner = job;
            Check(UpdateProcThreadAttribute(list, 0, 0x20009, &caps, (nuint)sizeof(Capabilities), 0, 0), "sid");
            Check(UpdateProcThreadAttribute(list, 0, 0x2000f, &optOut, 4, 0, 0), "lpac");
            Check(UpdateProcThreadAttribute(list, 0, 0x20002, handles, (nuint)(2 * sizeof(nint)), 0, 0), "handles");
            Check(UpdateProcThreadAttribute(list, 0, 0x2000d, &owner, (nuint)sizeof(nint), 0, 0), "joblist");
            var startup = new StartupInfoEx { size = sizeof(StartupInfoEx), flags = 0x100, stdin = handles[0],
                stdout = handles[1], stderr = handles[1], attributes = list };
            string exe = Path.Combine(Folder, executable);
            var env = $"DOTNET_EnableDiagnostics=0\0DOTNET_ROOT={Folder}\0SystemRoot={Path.GetDirectoryName(Environment.SystemDirectory)}\0\0";
            Check(File.Exists(exe),"file");
            Check(CreateProcessW(exe, ($"\"{exe}\" " + args + "\0").ToCharArray(), 0, 0, true,
                0x08080404, env, Folder, ref startup, out proc), "spawn");
            if (!LessPrivileged(proc.process)) throw new InvalidOperationException("token");
            Check(ResumeThread(proc.thread) == 1, "resume");
        }
        finally
        {
            DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(list);
        }
        input.DisposeLocalCopyOfClientHandle();
        output.DisposeLocalCopyOfClientHandle();
        var send = Task.Run(() => { try { input.Write(request); } finally { input.Close(); } });
        var receive = Task.Run(() =>
        {
            var bytes = new byte[65537];
            var n = output.ReadAtLeast(bytes, bytes.Length, false);
            if (n >= bytes.Length) throw new InvalidOperationException("output");
            return System.Text.Encoding.UTF8.GetString(bytes,0,n);
        });
        if (WaitForSingleObject(proc.process, 15000) != 0) throw new InvalidOperationException("timeout");
        Check(GetExitCodeProcess(proc.process, out uint status), "exit");
        if (status != 0) throw new InvalidOperationException("exit-" + status.ToString("x"));
        send.GetAwaiter().GetResult();
        return receive.GetAwaiter().GetResult();
    }

    public void Dispose()
    {
        if (job != 0) { CloseHandle(job); job=0; }
        if (proc.thread != 0) { CloseHandle(proc.thread); proc.thread=0; }
        if (proc.process != 0) { WaitForSingleObject(proc.process,2000); CloseHandle(proc.process); proc.process=0; }
        if (sid != 0) { FreeSid(sid); sid=0; }
        try { if (Directory.Exists(Folder)) Directory.Delete(Folder, true); } catch(IOException) { }
    }
}
