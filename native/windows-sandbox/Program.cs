using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class Program
{
    internal static readonly Regex Id = new Regex("^[0-9a-f]{32}$", RegexOptions.CultureInvariant);
    private static readonly Regex WorkspaceName = new Regex("^sandbox-[0-9a-f]{32}$", RegexOptions.CultureInvariant);
    private static readonly Regex WorktreeId = new Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOptions.CultureInvariant);
    private const int MissingProfile = unchecked((int)0x80070002);
    private const string ProfilePrefix = "Beichen.Workbench.Sandbox.";

    internal sealed class RunControl
    {
        private readonly object gate = new object();
        private IntPtr job;
        private bool cancelled, finished, ownerExited;

        internal bool OwnerExited
        {
            get { lock (gate) return ownerExited; }
        }

        internal void WatchInput(PseudoTerminal terminal = null)
        {
            while (true)
            {
                string request = Console.ReadLine();
                if (request == null || request == "cancel")
                {
                    Cancel();
                    return;
                }
                if (terminal != null) terminal.HandleControl(request);
            }
        }

        internal void WatchOwner(IntPtr owner)
        {
            for (;;)
            {
                if (Win32.WaitForSingleObject(owner, 50) != Win32.WaitTimeout)
                {
                    CancelFromOwner();
                    return;
                }
                lock (gate) if (finished) return;
            }
        }

        internal void CancelDirect()
        {
            Cancel();
        }

        internal void CancelFromOwner()
        {
            lock (gate)
            {
                ownerExited = true;
                if (finished) return;
                cancelled = true;
                if (job != IntPtr.Zero) Win32.TerminateJobObject(job, Win32.CancelExitCode);
            }
        }

        private void Cancel()
        {
            lock (gate)
            {
                if (finished) return;
                cancelled = true;
                if (job != IntPtr.Zero) Win32.TerminateJobObject(job, Win32.CancelExitCode);
            }
        }

        internal bool Attach(IntPtr handle)
        {
            lock (gate)
            {
                job = handle;
                return cancelled;
            }
        }

        internal bool Finish()
        {
            lock (gate)
            {
                finished = true;
                job = IntPtr.Zero;
                return cancelled;
            }
        }
    }

    internal sealed class Pipes : IDisposable
    {
        internal SafeFileHandle InputRead, InputWrite, OutputRead, OutputWrite, ErrorRead, ErrorWrite;

        internal Pipes()
        {
            var attributes = new Win32.SecurityAttributes
            {
                Length = Marshal.SizeOf(typeof(Win32.SecurityAttributes)),
                Inherit = true,
            };
            try
            {
                Win32.Check(Win32.CreatePipe(out InputRead, out InputWrite, ref attributes, 0), "Create stdin pipe");
                Win32.Check(Win32.CreatePipe(out OutputRead, out OutputWrite, ref attributes, 0), "Create stdout pipe");
                Win32.Check(Win32.CreatePipe(out ErrorRead, out ErrorWrite, ref attributes, 0), "Create stderr pipe");
                foreach (var parent in new[] { InputWrite, OutputRead, ErrorRead })
                    Win32.Check(Win32.SetHandleInformation(parent, Win32.HandleInherit, 0), "Secure parent pipe");
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        internal IntPtr[] ChildHandles()
        {
            return new[] { InputRead.DangerousGetHandle(), OutputWrite.DangerousGetHandle(), ErrorWrite.DangerousGetHandle() };
        }

        internal void CloseChildEnds()
        {
            InputRead.Dispose();
            InputWrite.Dispose(); // The restricted command sees EOF on stdin.
            OutputWrite.Dispose();
            ErrorWrite.Dispose();
        }

        public void Dispose()
        {
            foreach (var handle in new[] { InputRead, InputWrite, OutputRead, OutputWrite, ErrorRead, ErrorWrite })
                if (handle != null) handle.Dispose();
        }
    }

    private static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char character in arg)
        {
            if (character == '\\')
            {
                slashes++;
                continue;
            }
            result.Append('\\', character == '"' ? (slashes * 2) + 1 : slashes);
            result.Append(character);
            slashes = 0;
        }
        result.Append('\\', slashes * 2);
        result.Append('"');
        return result.ToString();
    }

    internal static string ValidDirectory(string input, string leaf)
    {
        if (!Path.IsPathRooted(input)) throw new ArgumentException("Sandbox location must be absolute");
        var directory = new DirectoryInfo(input);
        if (!directory.Exists || directory.Name != leaf) throw new ArgumentException("Invalid sandbox location");
        for (DirectoryInfo part = directory; part != null; part = part.Parent)
            if ((part.Attributes & FileAttributes.ReparsePoint) != 0) throw new ArgumentException("Sandbox location contains a reparse point");
        return directory.FullName;
    }

    internal static bool Inside(string root, string candidate)
    {
        return candidate.StartsWith(root.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
    }

    internal static string OwnedParent(string workspace, string temporary)
    {
        var parent = new DirectoryInfo(Path.GetDirectoryName(workspace));
        if (!WorkspaceName.IsMatch(parent.Name) ||
            !String.Equals(parent.FullName, Path.GetDirectoryName(temporary), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Sandbox directories must share an owned work area");
        return parent.FullName;
    }

    internal static string ManagedRoot(string path)
    {
        var candidate = new DirectoryInfo(path);
        if (!WorktreeId.IsMatch(candidate.Name) || candidate.Parent == null || candidate.Parent.Name != "git-worktrees")
            throw new ArgumentException("Invalid app-managed Git worktree path");
        return ValidDirectory(path, candidate.Name);
    }

    internal static string ValidExecutable(string input, string workspace, string windows)
    {
        if (!Path.IsPathRooted(input) || input.StartsWith("\\\\") || input.IndexOf(':', 2) >= 0)
            throw new ArgumentException("A local executable path is required");
        string file = Path.GetFullPath(input);
        string system = Path.Combine(windows, "System32");
        if (!Inside(system, file) && !Inside(workspace, file))
            throw new ArgumentException("Executable must be an OS binary or be in the disposable workspace");
        if (!File.Exists(file) || Path.GetExtension(file).ToLowerInvariant() != ".exe" ||
            (File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0)
            throw new ArgumentException("Sandbox executable is unavailable");
        string boundary = Inside(workspace, file) ? workspace : system;
        for (var parent = new FileInfo(file).Directory; parent != null && Inside(boundary, parent.FullName); parent = parent.Parent)
            if ((parent.Attributes & FileAttributes.ReparsePoint) != 0) throw new ArgumentException("Sandbox executable has a reparse parent");
        return file;
    }

    private static IntPtr EnvironmentBlock(string windows, string workspace, string temporary, SandboxEnvironment extra)
    {
        string system = Path.Combine(windows, "System32");
        var values = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            {"APPDATA", temporary},
            {"BEICHEN_SANDBOX_TEMP", temporary},
            {"BEICHEN_SANDBOX_WORKSPACE", workspace},
            {"ComSpec", Path.Combine(system, "cmd.exe")},
            {"LOCALAPPDATA", temporary},
            // Windows PowerShell 5.1 silently skips every native program (no
            // output, $LASTEXITCODE unset) when PATHEXT is missing.
            {"PATHEXT", ".COM;.EXE;.BAT;.CMD"},
            {"Path", system + ";" + windows},
            {"SystemDrive", Path.GetPathRoot(windows).TrimEnd('\\')},
            {"SystemRoot", windows},
            {"TEMP", temporary},
            {"TMP", temporary},
            {"USERPROFILE", temporary},
            {"WinDir", windows},
        };
        if (extra != null)
        {
            // SandboxEnvironment.Load already refused every variable above.
            foreach (var pair in extra.Variables) if (!values.ContainsKey(pair.Key)) values[pair.Key] = pair.Value;
            if (extra.PathEntries.Count > 0) values["Path"] += ";" + String.Join(";", extra.PathEntries);
        }
        return Marshal.StringToHGlobalUni(String.Join("\0", values.Select(pair => pair.Key + "=" + pair.Value)) + "\0\0");
    }

    internal static void SetLowIntegrity(string location)
    {
        IntPtr descriptor;
        uint size;
        Win32.Check(Win32.ConvertStringSecurityDescriptorToSecurityDescriptor(
            "S:(ML;OICI;NW;;;LW)", 1, out descriptor, out size), "Build low-integrity label");
        try
        {
            bool present, defaulted;
            IntPtr sacl;
            Win32.Check(Win32.GetSecurityDescriptorSacl(descriptor, out present, out sacl, out defaulted),
                "Read low-integrity label");
            uint result = Win32.SetNamedSecurityInfo(location, 1, 0x10,
                IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, sacl);
            if (result != 0) throw new Win32Exception((int)result, "Label disposable sandbox directory");
        }
        finally
        {
            Win32.LocalFree(descriptor);
        }
    }

    internal static void SetAccess(string location, SecurityIdentifier sid, bool grant)
    {
        var security = Directory.GetAccessControl(location, AccessControlSections.Access);
        var rule = new FileSystemAccessRule(sid, FileSystemRights.Modify,
            InheritanceFlags.ObjectInherit | InheritanceFlags.ContainerInherit,
            PropagationFlags.None, AccessControlType.Allow);
        if (grant) security.AddAccessRule(rule);
        else security.RemoveAccessRuleSpecific(rule);
        Directory.SetAccessControl(location, security);
    }

    // The Worktree's .git pointer names the Git directory that host Git would trust (its config, hooks and filter
    // drivers). A sandboxed command must never write, replace or delete it. Windows let such a write through both a
    // deny ACE for the package SID and an explicit Medium no-write-up label (tested), so for the run the pointer stops
    // inheriting from the Worktree root before the root is granted: no ACE on it then names the run's AppContainer, and
    // the AppContainer cannot open it at all. Its original DACL is journaled first and restored exactly afterwards,
    // also by crash recovery.
    internal static void GuardGitPointer(string workspace, string journal)
    {
        string pointer = Path.Combine(workspace, ".git");
        if (Directory.Exists(pointer)) throw new InvalidOperationException("The Worktree Git pointer is a directory");
        if (!File.Exists(pointer)) throw new InvalidOperationException("The Worktree Git pointer is missing");
        if ((File.GetAttributes(pointer) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidOperationException("The Worktree Git pointer is a link");
        var security = File.GetAccessControl(pointer, AccessControlSections.Access);
        using (var stream = new FileStream(journal, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            var data = new UTF8Encoding(false).GetBytes(security.GetSecurityDescriptorSddlForm(AccessControlSections.Access));
            stream.Write(data, 0, data.Length);
            stream.Flush(true);
        }
        security.SetAccessRuleProtection(true, true);
        File.SetAccessControl(pointer, security);
    }

    internal static bool ReleaseGitPointer(string workspace, string journal)
    {
        if (!File.Exists(journal)) return false;
        string pointer = Path.Combine(workspace, ".git");
        if (File.Exists(pointer) && (File.GetAttributes(pointer) & FileAttributes.ReparsePoint) == 0)
        {
            var original = new FileSecurity();
            original.SetSecurityDescriptorSddlForm(File.ReadAllText(journal, Encoding.UTF8), AccessControlSections.Access);
            File.SetAccessControl(pointer, original);
        }
        File.Delete(journal);
        return true;
    }

    private static int VerifyToken(IntPtr process, Win32.SecurityCapabilities expected)
    {
        IntPtr token;
        Win32.Check(Win32.OpenProcessToken(process, Win32.TokenQuery, out token), "Open restricted child token");
        IntPtr info = IntPtr.Zero;
        try
        {
            int size;
            info = Marshal.AllocHGlobal(4);
            Win32.Check(Win32.GetTokenInformation(token, Win32.TokenIsAppContainer, info, 4, out size), "Query AppContainer token");
            if (Marshal.ReadInt32(info) != 1) throw new InvalidOperationException("Child did not receive an AppContainer token");
            Marshal.FreeHGlobal(info);
            info = IntPtr.Zero;
            Win32.GetTokenInformation(token, Win32.TokenAppContainerSid, IntPtr.Zero, 0, out size);
            if (size < IntPtr.Size) throw new InvalidOperationException("Child has no AppContainer SID");
            info = Marshal.AllocHGlobal(size);
            Win32.Check(Win32.GetTokenInformation(token, Win32.TokenAppContainerSid, info, size, out size), "Query AppContainer SID");
            IntPtr actualSid = Marshal.ReadIntPtr(info);
            if (actualSid == IntPtr.Zero || !Win32.EqualSid(actualSid, expected.AppContainerSid))
                throw new InvalidOperationException("Child received an unexpected AppContainer SID");
            Marshal.FreeHGlobal(info);
            info = IntPtr.Zero;
            Win32.GetTokenInformation(token, Win32.TokenCapabilities, IntPtr.Zero, 0, out size);
            if (size < 4) throw new InvalidOperationException("Child capability data is unavailable");
            info = Marshal.AllocHGlobal(size);
            Win32.Check(Win32.GetTokenInformation(token, Win32.TokenCapabilities, info, size, out size),
                "Query effective AppContainer capabilities");
            int count = Marshal.ReadInt32(info);
            if (count != expected.CapabilityCount) throw new InvalidOperationException("Child received unexpected capabilities");
            // Exactly the approved set: every approved capability is present and enabled once.
            int entry = Marshal.SizeOf(typeof(Win32.SidAndAttributes));
            int first = Marshal.OffsetOf(typeof(Win32.TokenGroups), "First").ToInt32();
            if (size < first + (count * entry)) throw new InvalidOperationException("Child capability entries are unavailable");
            var matched = new bool[count];
            for (int wanted = 0; wanted < count; wanted++)
            {
                var approved = (Win32.SidAndAttributes)Marshal.PtrToStructure(expected.Capabilities + (wanted * entry), typeof(Win32.SidAndAttributes));
                bool found = false;
                for (int index = 0; index < count && !found; index++)
                {
                    var actual = (Win32.SidAndAttributes)Marshal.PtrToStructure(info + first + (index * entry), typeof(Win32.SidAndAttributes));
                    if (matched[index] || actual.Sid == IntPtr.Zero || !Win32.EqualSid(actual.Sid, approved.Sid) ||
                        (actual.Attributes & (Win32.GroupEnabled | Win32.GroupDenyOnly)) != Win32.GroupEnabled) continue;
                    matched[index] = true;
                    found = true;
                }
                if (!found) throw new InvalidOperationException("Child did not receive exactly the approved enabled capabilities");
            }
            return count;
        }
        finally
        {
            if (info != IntPtr.Zero) Marshal.FreeHGlobal(info);
            Win32.CloseHandle(token);
        }
    }

    internal static Win32.ProcessInfo Spawn(string executable, string[] args, string workspace, string cwd, string temporary,
        string windows, Win32.SecurityCapabilities security, SandboxEnvironment extra, Pipes pipes, PseudoTerminal terminal = null)
    {
        IntPtr attributes = IntPtr.Zero, cap = IntPtr.Zero, handles = IntPtr.Zero, environment = IntPtr.Zero;
        bool initialized = false;
        try
        {
            IntPtr size = IntPtr.Zero;
            Win32.InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
            attributes = Marshal.AllocHGlobal(size);
            Win32.Check(Win32.InitializeProcThreadAttributeList(attributes, 2, 0, ref size), "Initialize process attributes");
            initialized = true;
            int capSize = Marshal.SizeOf(typeof(Win32.SecurityCapabilities));
            cap = Marshal.AllocHGlobal(capSize);
            Marshal.StructureToPtr(security, cap, false);
            Win32.Check(Win32.UpdateProcThreadAttribute(attributes, 0, Win32.SecurityCapabilitiesAttribute,
                cap, new IntPtr(capSize), IntPtr.Zero, IntPtr.Zero), "Set AppContainer security capabilities");

            var startup = new Win32.StartupInfoEx
            {
                Attributes = attributes,
                Startup = new Win32.StartupInfo
                {
                    Size = Marshal.SizeOf(typeof(Win32.StartupInfoEx)),
                },
            };
            if (terminal == null)
            {
                IntPtr[] childHandles = pipes.ChildHandles();
                int handleSize = childHandles.Length * IntPtr.Size;
                handles = Marshal.AllocHGlobal(handleSize);
                Marshal.Copy(childHandles, 0, handles, childHandles.Length);
                Win32.Check(Win32.UpdateProcThreadAttribute(attributes, 0, Win32.HandleListAttribute,
                    handles, new IntPtr(handleSize), IntPtr.Zero, IntPtr.Zero), "Limit inherited handles to sandbox pipes");
                startup.Startup.Flags = Win32.UseStandardHandles;
                startup.Startup.Input = childHandles[0];
                startup.Startup.Output = childHandles[1];
                startup.Startup.Error = childHandles[2];
            }
            else
            {
                // Explicit null standard handles let ConPTY supply the console
                // streams. Leaving the flag unset can duplicate the broker's
                // redirected control pipes into the child.
                startup.Startup.Flags = Win32.UseStandardHandles;
                Win32.Check(Win32.UpdateProcThreadAttribute(attributes, 0, Win32.PseudoConsoleAttribute,
                    terminal.Handle, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "Attach restricted pseudoconsole");
            }
            environment = EnvironmentBlock(windows, workspace, temporary, extra);
            Win32.ProcessInfo child;
            string command = Quote(executable) + (args.Length == 0 ? "" : " " + String.Join(" ", args.Select(Quote)));
            uint flags = Win32.CreateSuspended | Win32.ExtendedStartupInfoPresent | Win32.CreateUnicodeEnvironment;
            if (terminal == null) flags |= Win32.CreateNoWindow;
            Win32.Check(Win32.CreateProcessW(executable, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero,
                terminal == null, flags, environment, cwd, ref startup, out child), "Create restricted process");
            return child;
        }
        finally
        {
            if (initialized) Win32.DeleteProcThreadAttributeList(attributes);
            foreach (var allocation in new[] { attributes, cap, handles, environment })
                if (allocation != IntPtr.Zero) Marshal.FreeHGlobal(allocation);
        }
    }

    internal static IntPtr CreateSandboxJob()
    {
        IntPtr job = Win32.CreateJobObject(IntPtr.Zero, null);
        Win32.Check(job != IntPtr.Zero, "Create sandbox job");
        try
        {
            var limits = new Win32.ExtendedJobLimits
            {
                Basic = new Win32.BasicJobLimits { Flags = Win32.KillOnJobClose },
            };
            Win32.Check(Win32.SetInformationJobObject(job, Win32.JobExtendedLimitInformation,
                ref limits, Marshal.SizeOf(typeof(Win32.ExtendedJobLimits))), "Set kill-on-close job");
            return job;
        }
        catch
        {
            Win32.CloseHandle(job);
            throw;
        }
    }

    internal static void VerifyChild(IntPtr job, Win32.ProcessInfo child, Win32.SecurityCapabilities security, Dictionary<string, object> result)
    {
        Win32.Check(Win32.AssignProcessToJobObject(job, child.Process), "Assign restricted child to job");
        int count = VerifyToken(child.Process, security);
        result["appContainer"] = true;
        result["jobAssigned"] = true;
        result["capabilityCount"] = count;
        result["childPid"] = child.Pid;
    }

    internal static void CloseChild(Win32.ProcessInfo child)
    {
        if (child.Process != IntPtr.Zero)
        {
            Win32.TerminateProcess(child.Process, Win32.CancelExitCode);
            Win32.WaitForSingleObject(child.Process, 10000);
            Win32.CloseHandle(child.Process);
        }
        if (child.Thread != IntPtr.Zero) Win32.CloseHandle(child.Thread);
    }

    internal static uint Execute(string executable, string[] args, string workspace, string cwd, string temporary,
        string windows, Win32.SecurityCapabilities security, SandboxEnvironment extra, RunControl control, Dictionary<string, object> result)
    {
        Win32.ProcessInfo child = new Win32.ProcessInfo();
        IntPtr job = CreateSandboxJob();
        try
        {
            using (var pipes = new Pipes())
            {
                child = Spawn(executable, args, workspace, cwd, temporary, windows, security, extra, pipes);
                VerifyChild(job, child, security, result);
                pipes.CloseChildEnds();

                using (var stdout = new FileStream(pipes.OutputRead, FileAccess.Read))
                using (var stderr = new FileStream(pipes.ErrorRead, FileAccess.Read))
                {
                    Task readOut = stdout.CopyToAsync(Console.OpenStandardOutput());
                    Task readErr = stderr.CopyToAsync(Console.OpenStandardError());
                    if (control.Attach(job))
                        Win32.Check(Win32.TerminateJobObject(job, Win32.CancelExitCode), "Cancel before resuming child");
                    else
                        Win32.Check(Win32.ResumeThread(child.Thread) != UInt32.MaxValue, "Resume restricted child");
                    Win32.Check(Win32.WaitForSingleObject(child.Process, UInt32.MaxValue) == 0, "Wait for restricted child");
                    uint status;
                    Win32.Check(Win32.GetExitCodeProcess(child.Process, out status), "Read restricted child exit code");
                    result["cancelled"] = control.Finish();
                    // Descendants can outlive the direct child and hold stdout open.
                    Win32.CloseHandle(job);
                    job = IntPtr.Zero;
                    Task.WaitAll(readOut, readErr);
                    return status;
                }
            }
        }
        finally
        {
            result["cancelled"] = control.Finish();
            if (job != IntPtr.Zero) Win32.CloseHandle(job);
            CloseChild(child);
        }
    }

    private static uint ExecuteTerminal(string executable, string[] args, string workspace, string cwd, string temporary,
        string windows, Win32.SecurityCapabilities security, SandboxEnvironment extra, RunControl control, Dictionary<string, object> result,
        int columns, int rows)
    {
        var child = new Win32.ProcessInfo();
        IntPtr job = CreateSandboxJob();
        PseudoTerminal terminal = null;
        Task output = null;
        try
        {
            terminal = new PseudoTerminal(columns, rows);
            child = Spawn(executable, args, workspace, cwd, temporary, windows, security, extra, null, terminal);
            VerifyChild(job, child, security, result);
            terminal.StartPumps(out output);
            Task.Run(() => control.WatchInput(terminal));
            if (control.Attach(job))
                Win32.Check(Win32.TerminateJobObject(job, Win32.CancelExitCode), "Cancel before resuming terminal");
            else
            {
                Win32.Check(Win32.ResumeThread(child.Thread) != UInt32.MaxValue, "Resume restricted terminal");
                terminal.Ready(child.Pid);
            }
            Win32.Check(Win32.WaitForSingleObject(child.Process, UInt32.MaxValue) == 0, "Wait for restricted terminal");
            uint code;
            Win32.Check(Win32.GetExitCodeProcess(child.Process, out code), "Read terminal exit code");
            result["conpty"] = true;
            return code;
        }
        finally
        {
            result["cancelled"] = control.Finish();
            Win32.CloseHandle(job);
            CloseChild(child);
            if (terminal != null)
            {
                try
                {
                    terminal.Shutdown();
                    if (output != null) output.Wait();
                }
                finally { terminal.Dispose(); }
            }
        }
    }

    private static int Cleanup(string runId)
    {
        int status = Win32.DeleteAppContainerProfile(ProfilePrefix + runId);
        return status == MissingProfile ? 0 : status;
    }

    private static int Recover(string runId, string[] args, bool managed)
    {
        try
        {
            if (args.Length >= 4)
            {
                string workspace = ValidDirectory(args[2], "workspace");
                string temporary = ValidDirectory(args[3], "temporary");
                string parent = OwnedParent(workspace, temporary);
                if (managed)
                {
                    workspace = ManagedRoot(args[4]);
                    ManagedLabelLease.Recover(workspace, Path.Combine(parent, "integrity-" + runId + ".json"));
                }
                IntPtr sid;
                Marshal.ThrowExceptionForHR(Win32.DeriveAppContainerSidFromAppContainerName(ProfilePrefix + runId, out sid));
                try
                {
                    var identifier = new SecurityIdentifier(sid);
                    if (managed) ReleaseGitPointer(workspace, Path.Combine(parent, "pointer-" + runId + ".sddl"));
                    SetAccess(workspace, identifier, false);
                    SetAccess(temporary, identifier, false);
                }
                finally
                {
                    Win32.FreeSid(sid);
                }
            }
            int status = Cleanup(runId);
            if (status != 0) Console.Error.WriteLine("AppContainer cleanup HRESULT=" + status);
            return status == 0 ? 0 : 1;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetBaseException().Message);
            return 1;
        }
    }

    public static int Main(string[] args)
    {
        if ((args.Length == 2 || args.Length == 4) && args[0] == "cleanup" && Id.IsMatch(args[1]))
            return Recover(args[1], args, false);
        if (args.Length == 5 && args[0] == "cleanup-managed" && Id.IsMatch(args[1]))
            return Recover(args[1], args, true);
        if (args.Length == 2 && args[0] == "inspect-managed")
        {
            try { Console.WriteLine(ManagedLabelLease.Inspect(ManagedRoot(args[1]))); return 0; }
            catch (Exception error) { Console.Error.WriteLine(error.GetBaseException().Message); return 1; }
        }
        if ((args.Length == 1 && args[0] == "toolchain-sid") || (args.Length == 2 && (args[0] == "grant-read" || args[0] == "revoke-read")))
            return SandboxEnvironment.Command(args);
        if (args.Length == 1 && args[0] == "probe-terminal")
        {
            try { using (var terminal = new PseudoTerminal(80, 25)) { } return 0; }
            catch (Exception error) { Console.Error.WriteLine(error.GetBaseException().Message); return 1; }
        }
        if (args.Length == 1 && args[0] == "probe-desktop")
            return WorktreeLease.ProbeDesktopCommand();
        if (args.Length == 4 && args[0] == "cleanup-managed-lease")
            return WorktreeLease.CleanupLeaseCommand(args[1], args[2], args[3]);
        if (args.Length == 5 && args[0] == "serve-managed")
            return WorktreeLease.ServeManaged(args);
        if (args.Length >= 10 && (args[0] == "run-managed-leased" || args[0] == "run-managed-leased-internet-client"))
            return WorktreeLease.RunManagedLeased(args, args[0] == "run-managed-leased-internet-client");
        bool terminalMode = args.Length >= 11 && args[0] == "run-managed-terminal";
        bool managed = terminalMode || (args.Length >= 9 && (args[0] == "run-managed" || args[0] == "run-managed-internet-client"));
        bool internetClient = args.Length >= 7 && (args[0] == "run-internet-client" || args[0] == "run-managed-internet-client");
        uint ownerPid;
        if (args.Length < 7 || (args[0] != "run" && args[0] != "run-internet-client" && !managed) || !Id.IsMatch(args[1]) ||
            !UInt32.TryParse(args[2], out ownerPid) || ownerPid == 0) return 2;
        string runId = args[1];
        int columns = 0, rows = 0;
        if (terminalMode && (!Int32.TryParse(args[9], out columns) || !Int32.TryParse(args[10], out rows) ||
            !PseudoTerminal.ValidSize(columns, rows))) return 2;
        string workspace, cwd, temporary, pathToReport, integrity, executable;
        SandboxEnvironment extra;
        string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        try
        {
            workspace = ValidDirectory(args[3], "workspace");
            temporary = ValidDirectory(args[4], "temporary");
            string parent = OwnedParent(workspace, temporary);
            pathToReport = Path.Combine(parent, "report-" + runId + ".json");
            integrity = Path.Combine(parent, "integrity-" + runId + ".json");
            if (!String.Equals(pathToReport, Path.GetFullPath(args[5]), StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Invalid sandbox report location");
            if (managed) workspace = ManagedRoot(args[7]);
            cwd = managed ? ValidDirectory(args[8], new DirectoryInfo(args[8]).Name) : workspace;
            if (!String.Equals(workspace, cwd, StringComparison.OrdinalIgnoreCase) && !Inside(workspace, cwd))
                throw new ArgumentException("Sandbox working directory is outside its worktree root");
            executable = ValidExecutable(args[6], workspace, windows);
            extra = SandboxEnvironment.Load(Path.Combine(parent, "environment-" + runId + ".json"));
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 2;
        }

        var control = new RunControl();
        if (!terminalMode) Task.Run(() => control.WatchInput());
        var outcome = new Dictionary<string, object> { {"appContainer", false}, {"jobAssigned", false}, {"cancelled", false} };
        IntPtr sid = IntPtr.Zero;
        IntPtr capabilitySid = IntPtr.Zero, toolchainSid = IntPtr.Zero;
        var security = new Win32.SecurityCapabilities();
        IntPtr owner = IntPtr.Zero;
        Task ownerMonitor = null;
        ManagedLabelLease labelLease = null;
        bool registered = false;
        bool pointerGuarded = false;
        string pointerJournal = Path.Combine(Path.GetDirectoryName(integrity), "pointer-" + runId + ".sddl");
        var granted = new List<string>();
        try
        {
            owner = Win32.OpenProcess(Win32.Synchronize, false, ownerPid);
            Win32.Check(owner != IntPtr.Zero, "Open application lifetime handle");
            if (Win32.WaitForSingleObject(owner, 0) != Win32.WaitTimeout) throw new InvalidOperationException("The application process has exited");
            ownerMonitor = Task.Run(() => control.WatchOwner(owner));
            if (managed) labelLease = ManagedLabelLease.Open(workspace, integrity);
            string profile = ProfilePrefix + runId;
            var approved = new List<IntPtr>();
            if (internetClient)
            {
                Win32.Check(Win32.ConvertStringSidToSid(Win32.InternetClientSid, out capabilitySid), "Resolve Internet client capability SID");
                approved.Add(capabilitySid);
            }
            if (extra.ToolchainRead)
            {
                toolchainSid = SandboxEnvironment.DeriveToolchainSid();
                approved.Add(toolchainSid);
            }
            if (approved.Count > 0)
            {
                int entry = Marshal.SizeOf(typeof(Win32.SidAndAttributes));
                security.Capabilities = Marshal.AllocHGlobal(entry * approved.Count);
                for (int index = 0; index < approved.Count; index++)
                    Marshal.StructureToPtr(new Win32.SidAndAttributes { Sid = approved[index], Attributes = Win32.GroupEnabled },
                        security.Capabilities + (index * entry), false);
                security.CapabilityCount = (uint)approved.Count;
            }
            outcome["network"] = internetClient ? "internet-client" : "blocked";
            outcome["networkCapabilitySid"] = internetClient ? Win32.InternetClientSid : null;
            outcome["toolchainRead"] = extra.ToolchainRead;
            outcome["toolchainCapabilitySid"] = extra.ToolchainRead ? new SecurityIdentifier(toolchainSid).Value : null;
            outcome["pathEntries"] = extra.PathEntries.Count;
            Marshal.ThrowExceptionForHR(Win32.CreateAppContainerProfile(profile, "Beichen disposable sandbox",
                "Local restricted task lifetime", security.Capabilities, security.CapabilityCount, out sid));
            security.AppContainerSid = sid;
            registered = true;
            var identifier = new SecurityIdentifier(sid);
            if (managed)
            {
                pointerGuarded = true;
                GuardGitPointer(workspace, pointerJournal);
            }
            foreach (string directory in new[] { workspace, temporary })
            {
                SetAccess(directory, identifier, true);
                granted.Add(directory);
                if (labelLease != null && directory == workspace) labelLease.GrantLowIntegrity();
                else SetLowIntegrity(directory);
            }
            outcome["exitCode"] = terminalMode
                ? ExecuteTerminal(executable, args.Skip(11).ToArray(), workspace, cwd, temporary, windows, security, extra, control, outcome, columns, rows)
                : Execute(executable, args.Skip(managed ? 9 : 7).ToArray(), workspace, cwd, temporary, windows, security, extra, control, outcome);
        }
        catch (Exception error)
        {
            outcome["error"] = error.GetBaseException().Message;
        }
        finally
        {
            control.Finish();
            if (ownerMonitor != null) ownerMonitor.Wait();
            if (owner != IntPtr.Zero) Win32.CloseHandle(owner);
            bool aclCleanup = true;
            foreach (string directory in granted)
            {
                try { SetAccess(directory, new SecurityIdentifier(sid), false); }
                catch (Exception error)
                {
                    aclCleanup = false;
                    outcome["error"] = "Remove AppContainer directory grant: " + error.GetBaseException().Message;
                }
            }
            if (pointerGuarded)
            {
                try { ReleaseGitPointer(workspace, pointerJournal); }
                catch (Exception error)
                {
                    aclCleanup = false;
                    outcome["error"] = "Restore the Worktree Git pointer: " + error.GetBaseException().Message;
                }
            }
            if (labelLease != null)
            {
                try { labelLease.Undo(); }
                catch (Exception error)
                {
                    aclCleanup = false;
                    outcome["error"] = "Restore managed integrity: " + error.GetBaseException().Message;
                }
                finally { labelLease.Dispose(); }
            }
            if (sid != IntPtr.Zero) Win32.FreeSid(sid);
            if (security.Capabilities != IntPtr.Zero) Marshal.FreeHGlobal(security.Capabilities);
            if (capabilitySid != IntPtr.Zero) Win32.LocalFree(capabilitySid);
            if (toolchainSid != IntPtr.Zero) Win32.LocalFree(toolchainSid);
            int profileCleanup = registered ? Cleanup(runId) : 0;
            outcome["profileCleanup"] = profileCleanup;
            outcome["aclCleanup"] = aclCleanup;
            if (profileCleanup != 0) outcome["error"] = "DeleteAppContainerProfile HRESULT=" + profileCleanup;
        }

        try
        {
            using (var report = new FileStream(pathToReport, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                var data = new UTF8Encoding(false).GetBytes(new JavaScriptSerializer().Serialize(outcome));
                report.Write(data, 0, data.Length);
                report.Flush(true);
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
        return outcome.ContainsKey("error") ? 1 : 0;
    }
}
