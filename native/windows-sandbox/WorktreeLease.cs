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
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class WorktreeLease
{
    internal const string WorktreeProfilePrefix = "Beichen.Workbench.Worktree.";
    private const int MissingProfile = unchecked((int)0x80070002);
    private const int MaxDirtyPaths = 256;
    private static readonly Regex WorktreeIdRegex = new Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOptions.CultureInvariant);

    public sealed class LeaseRecord
    {
        public string WorktreeId { get; set; }
        public string Root { get; set; }
        public string Identity { get; set; }
        public string ProfileName { get; set; }
        public string Sid { get; set; }
        public string OriginalLabel { get; set; }
        public string OriginalDaclBase64 { get; set; }
        public string GrantDaclBase64 { get; set; }
        public bool Warm { get; set; }
    }

    internal static string ProfileNameFor(string worktreeId)
    {
        if (String.IsNullOrEmpty(worktreeId) || !WorktreeIdRegex.IsMatch(worktreeId))
            throw new ArgumentException("Invalid managed worktree ID");
        return WorktreeProfilePrefix + worktreeId;
    }

    internal static IntPtr EnsureWorktreeProfile(string worktreeId)
    {
        string profile = ProfileNameFor(worktreeId);
        IntPtr sid;
        int hr = Win32.CreateAppContainerProfile(profile, "Beichen worktree sandbox",
            "Scoped worktree task lifetime", IntPtr.Zero, 0, out sid);
        if (hr == Win32.AlreadyExistsHr)
        {
            Marshal.ThrowExceptionForHR(Win32.DeriveAppContainerSidFromAppContainerName(profile, out sid));
            return sid;
        }
        Marshal.ThrowExceptionForHR(hr);
        return sid;
    }

    internal static int DeleteWorktreeProfile(string worktreeId)
    {
        int status = Win32.DeleteAppContainerProfile(ProfileNameFor(worktreeId));
        return status == MissingProfile ? 0 : status;
    }

    internal static string ValidLeaseFile(string input, string worktreeId)
    {
        if (String.IsNullOrEmpty(input) || !Path.IsPathRooted(input))
            throw new ArgumentException("Lease path must be absolute");
        string full = Path.GetFullPath(input);
        string expectedName = "lease-" + worktreeId + ".json";
        if (!String.Equals(Path.GetFileName(full), expectedName, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Invalid worktree lease filename");
        string dir = Path.GetDirectoryName(full);
        Program.ValidDirectory(dir, "sandbox-managed-leases");
        if (File.Exists(full) && (File.GetAttributes(full) & FileAttributes.ReparsePoint) != 0)
            throw new ArgumentException("Worktree lease file cannot be a reparse point");
        return full;
    }

    private static LeaseRecord ReadLease(string leaseFile)
    {
        if (!File.Exists(leaseFile)) return null;
        if ((File.GetAttributes(leaseFile) & FileAttributes.ReparsePoint) != 0)
            throw new ArgumentException("Worktree lease file cannot be a reparse point");
        return new JavaScriptSerializer().Deserialize<LeaseRecord>(File.ReadAllText(leaseFile, Encoding.UTF8));
    }

    private static void WriteLease(string leaseFile, LeaseRecord record)
    {
        string staged = leaseFile + ".next";
        var payload = new UTF8Encoding(false).GetBytes(new JavaScriptSerializer().Serialize(record));
        using (var stream = new FileStream(staged, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            stream.Write(payload, 0, payload.Length);
            stream.Flush(true);
        }
        if (File.Exists(leaseFile)) File.Replace(staged, leaseFile, null, true);
        else File.Move(staged, leaseFile);
    }

    private static void SafeDelete(string file)
    {
        try { if (!String.IsNullOrEmpty(file) && File.Exists(file)) File.Delete(file); }
        catch { /* best-effort cleanup */ }
    }

    private static void SetFileLabelNonPropagating(string location, string sddl)
    {
        IntPtr descriptor = IntPtr.Zero;
        try
        {
            string text = String.IsNullOrEmpty(sddl) ? "S:" : sddl;
            uint size;
            Win32.Check(Win32.ConvertStringSecurityDescriptorToSecurityDescriptor(
                text, 1, out descriptor, out size), "Build file integrity label");
            // READ_CONTROL (0x20000) | WRITE_OWNER (0x80000) | FILE_READ_ATTRIBUTES (0x80)
            using (var handle = Win32.CreateFile(location, 0x000A0080, 7, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero))
            {
                Win32.Check(!handle.IsInvalid, "Open file for integrity label");
                Win32.Check(Win32.SetKernelObjectSecurity(handle, Win32.LabelSecurityInformation, descriptor),
                    "Apply file integrity label without inheritance");
            }
        }
        finally
        {
            if (descriptor != IntPtr.Zero) Win32.LocalFree(descriptor);
        }
    }

    private static void SetFileLowIntegrity(string location)
    {
        SetFileLabelNonPropagating(location, ManagedLabelLease.FileLowLabel);
    }

    private static bool HasModifyRule(FileSystemSecurity security, SecurityIdentifier sid)
    {
        foreach (AuthorizationRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            var fsRule = rule as FileSystemAccessRule;
            if (fsRule == null || fsRule.AccessControlType != AccessControlType.Allow) continue;
            if (sid.Equals(fsRule.IdentityReference) && (fsRule.FileSystemRights & FileSystemRights.Modify) == FileSystemRights.Modify)
                return true;
        }
        return false;
    }

    private static List<string> ValidateDirtyPaths(IEnumerable<string> rawPaths, string worktreeRoot)
    {
        var valid = new List<string>();
        if (rawPaths == null) return valid;
        string gitPointer = Path.Combine(worktreeRoot, ".git");
        foreach (string item in rawPaths)
        {
            if (String.IsNullOrEmpty(item) || !Path.IsPathRooted(item))
                throw new ArgumentException("Invalid dirty path");
            string full = Path.GetFullPath(item);
            if (!Program.Inside(worktreeRoot, full))
                throw new ArgumentException("Dirty path is outside worktree root");
            if (String.Equals(full, gitPointer, StringComparison.OrdinalIgnoreCase) ||
                Program.Inside(gitPointer, full))
                throw new ArgumentException("Dirty path cannot target .git");
            if (!File.Exists(full) && !Directory.Exists(full)) continue;
            if ((File.GetAttributes(full) & FileAttributes.ReparsePoint) != 0)
                throw new ArgumentException("Dirty path is a reparse point");
            for (var parent = Directory.GetParent(full); parent != null && Program.Inside(worktreeRoot, parent.FullName); parent = parent.Parent)
            {
                if ((parent.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new ArgumentException("Dirty path has a reparse ancestor");
            }
            valid.Add(full);
            if (valid.Count > MaxDirtyPaths) break;
        }
        return valid;
    }

    private static List<string> LoadDirtyPathsFile(string file, string worktreeRoot)
    {
        if (!File.Exists(file)) return new List<string>();
        var info = new FileInfo(file);
        if ((info.Attributes & FileAttributes.ReparsePoint) != 0 || info.Length > 256 * 1024)
            throw new ArgumentException("Invalid dirty path list");
        var raw = new JavaScriptSerializer().Deserialize<string[]>(File.ReadAllText(file, new UTF8Encoding(false, true)));
        return ValidateDirtyPaths(raw, worktreeRoot);
    }

    private static void GrantDirtyPaths(List<string> paths, SecurityIdentifier sid)
    {
        foreach (string target in paths)
        {
            if (Directory.Exists(target))
            {
                var security = Directory.GetAccessControl(target, AccessControlSections.Access);
                if (!HasModifyRule(security, sid))
                {
                    security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.Modify,
                        InheritanceFlags.ObjectInherit | InheritanceFlags.ContainerInherit,
                        PropagationFlags.None, AccessControlType.Allow));
                    Directory.SetAccessControl(target, security);
                    Program.SetLowIntegrity(target);
                }
            }
            else if (File.Exists(target))
            {
                var security = File.GetAccessControl(target, AccessControlSections.Access);
                if (!HasModifyRule(security, sid))
                {
                    security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.Modify,
                        InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
                    File.SetAccessControl(target, security);
                    SetFileLowIntegrity(target);
                }
            }
        }
    }

    private static bool LeaseMatches(LeaseRecord record, string worktreeId, string worktreeRoot, string identity, string sidValue)
    {
        return record != null &&
            record.Warm &&
            String.Equals(record.WorktreeId, worktreeId, StringComparison.OrdinalIgnoreCase) &&
            String.Equals(record.Root, worktreeRoot, StringComparison.OrdinalIgnoreCase) &&
            String.Equals(record.Identity, identity, StringComparison.Ordinal) &&
            String.Equals(record.Sid, sidValue, StringComparison.OrdinalIgnoreCase) &&
            !String.IsNullOrEmpty(record.OriginalDaclBase64) &&
            !String.IsNullOrEmpty(record.GrantDaclBase64) &&
            record.OriginalLabel != null;
    }

    // Performs one-time cold tree grant (root + all children except .git), records binary root DACLs + label.
    private static LeaseRecord InitializeColdLease(string worktreeId, string worktreeRoot, string leaseFile,
        SafeFileHandle rootHandle, SecurityIdentifier identifier, string pointerJournal, out bool pointerGuarded)
    {
        string origLabel = ManagedLabelLease.ValidateLabelPolicy(rootHandle);
        byte[] origDacl = ManagedLabelLease.ReadDaclBinary(rootHandle);
        string identity = ManagedLabelLease.ReadIdentity(rootHandle);

        pointerGuarded = true;
        Program.GuardGitPointer(worktreeRoot, pointerJournal);
        Program.SetAccess(worktreeRoot, identifier, true);
        byte[] grantDacl = ManagedLabelLease.ReadDaclBinary(rootHandle);
        ManagedLabelLease.ApplyLabelPropagating(rootHandle, ManagedLabelLease.LowLabel);
        if (!ManagedLabelLease.ExtractMandatoryAce(rootHandle).EndsWith(";;;LW)", StringComparison.Ordinal))
            throw new InvalidOperationException("The managed low-integrity grant did not take effect");
        // Keep .git at the worktree's original Medium Mandatory Level (never Low IL) so both
        // runtime isolation and post-run icacls(.git) match the original pointer descriptor identically.
        SetFileLabelNonPropagating(Path.Combine(worktreeRoot, ".git"), origLabel);

        var record = new LeaseRecord
        {
            WorktreeId = worktreeId,
            Root = worktreeRoot,
            Identity = identity,
            ProfileName = ProfileNameFor(worktreeId),
            Sid = identifier.Value,
            OriginalLabel = origLabel,
            OriginalDaclBase64 = Convert.ToBase64String(origDacl),
            GrantDaclBase64 = Convert.ToBase64String(grantDacl),
            Warm = true,
        };
        WriteLease(leaseFile, record);
        return record;
    }

    // Full propagating teardown: removes worktree SID from every file, restores original label across tree,
    // restores .git if journaled, deletes AppContainer profile and lease file.
    private static bool FullCleanup(string worktreeId, string worktreeRoot, string leaseFile, LeaseRecord record,
        SecurityIdentifier identifier, string pointerJournal, bool pointerGuarded)
    {
        bool ok = true;
        if (Directory.Exists(worktreeRoot) && (File.GetAttributes(worktreeRoot) & FileAttributes.ReparsePoint) == 0)
        {
            try { Program.SetAccess(worktreeRoot, identifier, false); }
            catch { ok = false; }

            if (pointerGuarded || File.Exists(pointerJournal))
            {
                try { Program.ReleaseGitPointer(worktreeRoot, pointerJournal); }
                catch { ok = false; }
            }

            try
            {
                string origLabel = record != null ? record.OriginalLabel : "S:";
                using (var handle = ManagedLabelLease.OpenDirectoryForSecurity(worktreeRoot))
                {
                    if (record == null || record.Identity == null || ManagedLabelLease.ReadIdentity(handle) == record.Identity)
                    {
                        ManagedLabelLease.ApplyLabelPropagating(handle, origLabel);
                    }
                }
            }
            catch { ok = false; }
        }
        else if (File.Exists(pointerJournal))
        {
            SafeDelete(pointerJournal);
        }

        if (DeleteWorktreeProfile(worktreeId) != 0) ok = false;
        SafeDelete(leaseFile);
        return ok;
    }

    internal static int CleanupLeaseCommand(string worktreeId, string worktreeRootArg, string leaseFileArg)
    {
        try
        {
            if (!WorktreeIdRegex.IsMatch(worktreeId)) throw new ArgumentException("Invalid worktree ID");
            string worktreeRoot = Program.ManagedRoot(worktreeRootArg);
            string leaseFile = ValidLeaseFile(leaseFileArg, worktreeId);
            LeaseRecord record = ReadLease(leaseFile);
            IntPtr sid;
            Marshal.ThrowExceptionForHR(Win32.DeriveAppContainerSidFromAppContainerName(ProfileNameFor(worktreeId), out sid));
            bool ok;
            try
            {
                var identifier = new SecurityIdentifier(sid);
                ok = FullCleanup(worktreeId, worktreeRoot, leaseFile, record, identifier, "", false);
            }
            finally
            {
                Win32.FreeSid(sid);
            }
            Console.WriteLine(new JavaScriptSerializer().Serialize(new Dictionary<string, object> { { "ok", ok } }));
            return ok ? 0 : 1;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetBaseException().Message);
            return 1;
        }
    }

    private static string UserObjectName(IntPtr handle)
    {
        if (handle == IntPtr.Zero) return "";
        var sb = new StringBuilder(256);
        int needed;
        if (Win32.GetUserObjectInformation(handle, Win32.UserObjectName, sb, sb.Capacity * 2, out needed))
            return sb.ToString();
        return "";
    }

    private static int GetAllAppPackagesDesktopMask(IntPtr desktop)
    {
        if (desktop == IntPtr.Zero) return 0;
        uint secInfo = Win32.DaclSecurityInformation;
        int needed;
        Win32.GetUserObjectSecurity(desktop, ref secInfo, null, 0, out needed);
        if (needed <= 0) return 0;
        var buffer = new byte[needed];
        if (!Win32.GetUserObjectSecurity(desktop, ref secInfo, buffer, needed, out needed)) return 0;
        var sd = new RawSecurityDescriptor(buffer, 0);
        if (sd.DiscretionaryAcl == null) return 0x000F01FF; // Null DACL grants full desktop access
        var allAppPackages = new SecurityIdentifier(Win32.AllApplicationPackagesSid);
        int mask = 0;
        foreach (GenericAce ace in sd.DiscretionaryAcl)
        {
            var common = ace as CommonAce;
            if (common != null && common.AceType == AceType.AccessAllowed && allAppPackages.Equals(common.SecurityIdentifier))
                mask |= common.AccessMask;
        }
        return mask;
    }

    internal static int ProbeDesktopCommand()
    {
        try
        {
            IntPtr winsta = Win32.GetProcessWindowStation();
            IntPtr desktop = Win32.GetThreadDesktop(Win32.GetCurrentThreadId());
            string winstaName = UserObjectName(winsta);
            string desktopName = UserObjectName(desktop);
            bool interactive = Environment.UserInteractive;
            bool isDefault = String.Equals(winstaName, "WinSta0", StringComparison.OrdinalIgnoreCase) &&
                String.Equals(desktopName, "Default", StringComparison.OrdinalIgnoreCase);
            int acMask = GetAllAppPackagesDesktopMask(desktop);
            bool hasAcAce = acMask != 0;
            // user32.dll!DllMain in an AppContainer requires an interactive default desktop (WinSta0\Default)
            // with ALL APPLICATION PACKAGES (S-1-15-2-1) access; non-interactive or custom isolated desktops
            // (e.g. WinSta0\exebox-* or Service-0x0-*) cause user32-linked binaries like powershell.exe to
            // exit with 0xC0000142 (STATUS_DLL_INIT_FAILED) while non-user32 binaries like cmd.exe succeed.
            bool user32AppContainerReady = interactive && isDefault && hasAcAce;
            string reason = user32AppContainerReady
                ? "ok"
                : "Host session desktop '" + winstaName + "\\" + desktopName + "' (interactive=" + interactive +
                  ", acMask=0x" + acMask.ToString("X") + ") is not WinSta0\\Default; AppContainer processes that load user32.dll (such as powershell.exe) exit with 0xC0000142 (STATUS_DLL_INIT_FAILED).";
            var payload = new Dictionary<string, object>
            {
                { "windowStation", winstaName },
                { "desktop", desktopName },
                { "userInteractive", interactive },
                { "isDefaultDesktop", isDefault },
                { "allAppPackagesAllowed", hasAcAce },
                { "allAppPackagesMask", acMask },
                { "user32AppContainerReady", user32AppContainerReady },
                { "reason", reason },
            };
            Console.WriteLine(new JavaScriptSerializer().Serialize(payload));
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetBaseException().Message);
            return 1;
        }
    }

    internal static int RunManagedLeased(string[] args, bool internetClient)
    {
        // Args: [mode, runId, ownerPid, workspace, temporary, reportPath, executable, worktreeRoot, cwd, leaseFile, ...childArgs]
        if (args.Length < 10) return 2;
        uint ownerPid;
        if (!Program.Id.IsMatch(args[1]) || !UInt32.TryParse(args[2], out ownerPid) || ownerPid == 0) return 2;
        string runId = args[1];
        string workspaceDir, worktreeRoot, cwd, temporary, pathToReport, executable, leaseFile, parent, worktreeId;
        SandboxEnvironment extra;
        List<string> dirtyPaths;
        string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        try
        {
            workspaceDir = Program.ValidDirectory(args[3], "workspace");
            temporary = Program.ValidDirectory(args[4], "temporary");
            parent = Program.OwnedParent(workspaceDir, temporary);
            pathToReport = Path.Combine(parent, "report-" + runId + ".json");
            if (!String.Equals(pathToReport, Path.GetFullPath(args[5]), StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Invalid sandbox report location");
            worktreeRoot = Program.ManagedRoot(args[7]);
            worktreeId = new DirectoryInfo(worktreeRoot).Name;
            cwd = Program.ValidDirectory(args[8], new DirectoryInfo(args[8]).Name);
            if (!String.Equals(worktreeRoot, cwd, StringComparison.OrdinalIgnoreCase) && !Program.Inside(worktreeRoot, cwd))
                throw new ArgumentException("Sandbox working directory is outside its worktree root");
            executable = Program.ValidExecutable(args[6], worktreeRoot, windows);
            leaseFile = ValidLeaseFile(args[9], worktreeId);
            extra = SandboxEnvironment.Load(Path.Combine(parent, "environment-" + runId + ".json"));
            dirtyPaths = LoadDirtyPathsFile(Path.Combine(parent, "dirty-" + runId + ".json"), worktreeRoot);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 2;
        }

        var control = new Program.RunControl();
        Task.Run(() => control.WatchInput());
        var outcome = new Dictionary<string, object> { { "appContainer", false }, { "jobAssigned", false }, { "cancelled", false }, { "leased", true } };
        IntPtr sid = IntPtr.Zero;
        IntPtr capabilitySid = IntPtr.Zero, toolchainSid = IntPtr.Zero;
        var security = new Win32.SecurityCapabilities();
        IntPtr owner = IntPtr.Zero;
        Task ownerMonitor = null;
        SafeFileHandle rootHandle = null;
        LeaseRecord lease = null;
        bool pointerGuarded = false;
        bool rootGateActive = false;
        bool tempGranted = false;
        bool wasWarm = false;
        string pointerJournal = Path.Combine(parent, "pointer-" + runId + ".sddl");
        try
        {
            owner = Win32.OpenProcess(Win32.Synchronize, false, ownerPid);
            Win32.Check(owner != IntPtr.Zero, "Open application lifetime handle");
            if (Win32.WaitForSingleObject(owner, 0) != Win32.WaitTimeout)
                throw new InvalidOperationException("The application process has exited");
            ownerMonitor = Task.Run(() => control.WatchOwner(owner));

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

            sid = EnsureWorktreeProfile(worktreeId);
            security.AppContainerSid = sid;
            var identifier = new SecurityIdentifier(sid);

            rootHandle = ManagedLabelLease.OpenDirectoryForSecurity(worktreeRoot);
            string currentIdentity = ManagedLabelLease.ReadIdentity(rootHandle);
            LeaseRecord existing = ReadLease(leaseFile);

            if (LeaseMatches(existing, worktreeId, worktreeRoot, currentIdentity, identifier.Value))
            {
                wasWarm = true;
                lease = existing;
                pointerGuarded = true;
                Program.GuardGitPointer(worktreeRoot, pointerJournal);
                byte[] grantDacl = Convert.FromBase64String(lease.GrantDaclBase64);
                ManagedLabelLease.ApplyDaclNonPropagating(rootHandle, grantDacl);
                ManagedLabelLease.ApplyLabelNonPropagating(rootHandle, ManagedLabelLease.LowLabel);
                rootGateActive = true;
                if (dirtyPaths.Count > 0) GrantDirtyPaths(dirtyPaths, identifier);
            }
            else
            {
                wasWarm = false;
                lease = InitializeColdLease(worktreeId, worktreeRoot, leaseFile, rootHandle, identifier, pointerJournal, out pointerGuarded);
                rootGateActive = true;
            }

            Program.SetAccess(temporary, identifier, true);
            tempGranted = true;
            Program.SetLowIntegrity(temporary);

            outcome["leaseWarm"] = wasWarm;
            outcome["exitCode"] = Program.Execute(executable, args.Skip(10).ToArray(), worktreeRoot, cwd, temporary,
                windows, security, extra, control, outcome);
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
            int profileCleanup = 0;

            if (tempGranted && sid != IntPtr.Zero)
            {
                try { Program.SetAccess(temporary, new SecurityIdentifier(sid), false); }
                catch (Exception error)
                {
                    aclCleanup = false;
                    outcome["error"] = "Remove AppContainer temporary grant: " + error.GetBaseException().Message;
                }
            }

            if (control.OwnerExited || lease == null)
            {
                // Owner crashed or cold initialization failed: perform full propagating teardown and delete profile.
                if (rootHandle != null) { rootHandle.Dispose(); rootHandle = null; }
                if (sid != IntPtr.Zero)
                {
                    bool cleaned = FullCleanup(worktreeId, worktreeRoot, leaseFile, lease, new SecurityIdentifier(sid), pointerJournal, pointerGuarded);
                    if (!cleaned) aclCleanup = false;
                }
            }
            else
            {
                if (rootGateActive && rootHandle != null)
                {
                    try
                    {
                        byte[] origDacl = Convert.FromBase64String(lease.OriginalDaclBase64);
                        ManagedLabelLease.ApplyDaclNonPropagating(rootHandle, origDacl);
                        ManagedLabelLease.ApplyLabelNonPropagating(rootHandle, lease.OriginalLabel);
                    }
                    catch (Exception error)
                    {
                        aclCleanup = false;
                        outcome["error"] = "Restore root gate: " + error.GetBaseException().Message;
                    }
                }
                if (rootHandle != null) { rootHandle.Dispose(); rootHandle = null; }
                if (pointerGuarded)
                {
                    try { Program.ReleaseGitPointer(worktreeRoot, pointerJournal); }
                    catch (Exception error)
                    {
                        aclCleanup = false;
                        outcome["error"] = "Restore the Worktree Git pointer: " + error.GetBaseException().Message;
                    }
                }
            }

            if (sid != IntPtr.Zero) Win32.FreeSid(sid);
            if (security.Capabilities != IntPtr.Zero) Marshal.FreeHGlobal(security.Capabilities);
            if (capabilitySid != IntPtr.Zero) Win32.LocalFree(capabilitySid);
            if (toolchainSid != IntPtr.Zero) Win32.LocalFree(toolchainSid);
            outcome["profileCleanup"] = profileCleanup;
            outcome["aclCleanup"] = aclCleanup;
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

    // Persistent warm broker for a single managed worktree: keeps CLR/JIT and deterministic AppContainer profile hot.
    // Closes worktree directory handles between commands so host operations never hit EBUSY.
    internal static int ServeManaged(string[] args)
    {
        // Args: [serve-managed, worktreeId, ownerPid, worktreeRoot, leaseFile]
        if (args.Length != 5) return 2;
        string worktreeId = args[1];
        uint ownerPid;
        if (!WorktreeIdRegex.IsMatch(worktreeId) || !UInt32.TryParse(args[2], out ownerPid) || ownerPid == 0) return 2;

        string worktreeRoot, leaseFile;
        string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        try
        {
            worktreeRoot = Program.ManagedRoot(args[3]);
            if (!String.Equals(new DirectoryInfo(worktreeRoot).Name, worktreeId, StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Worktree ID does not match root directory");
            leaseFile = ValidLeaseFile(args[4], worktreeId);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 2;
        }

        var serializer = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
        var stdoutGate = new object();
        Action<Dictionary<string, object>> emit = (obj) =>
        {
            string line = serializer.Serialize(obj);
            lock (stdoutGate)
            {
                Console.Out.WriteLine(line);
                Console.Out.Flush();
            }
        };

        IntPtr owner = IntPtr.Zero;
        IntPtr sid = IntPtr.Zero;
        LeaseRecord lease = null;
        var stateGate = new object();
        Program.RunControl activeControl = null;
        string activeRunId = null;
        bool shuttingDown = false;
        var execDone = new ManualResetEventSlim(true);

        try
        {
            owner = Win32.OpenProcess(Win32.Synchronize, false, ownerPid);
            Win32.Check(owner != IntPtr.Zero, "Open application lifetime handle");
            if (Win32.WaitForSingleObject(owner, 0) != Win32.WaitTimeout)
                throw new InvalidOperationException("The application process has exited");

            sid = EnsureWorktreeProfile(worktreeId);
            var identifier = new SecurityIdentifier(sid);

            bool wasWarm = false;
            using (var rootHandle = ManagedLabelLease.OpenDirectoryForSecurity(worktreeRoot))
            {
                string identity = ManagedLabelLease.ReadIdentity(rootHandle);
                LeaseRecord existing = ReadLease(leaseFile);
                if (LeaseMatches(existing, worktreeId, worktreeRoot, identity, identifier.Value))
                {
                    wasWarm = true;
                    lease = existing;
                }
                else
                {
                    bool pointerGuarded = false;
                    string initJournal = leaseFile + ".init.sddl";
                    try
                    {
                        lease = InitializeColdLease(worktreeId, worktreeRoot, leaseFile, rootHandle, identifier, initJournal, out pointerGuarded);
                        // Immediately close root gate and release .git so root stays clean while idle.
                        ManagedLabelLease.ApplyDaclNonPropagating(rootHandle, Convert.FromBase64String(lease.OriginalDaclBase64));
                        ManagedLabelLease.ApplyLabelNonPropagating(rootHandle, lease.OriginalLabel);
                    }
                    finally
                    {
                        if (pointerGuarded) Program.ReleaseGitPointer(worktreeRoot, initJournal);
                    }
                }
            }

            Task.Run(() =>
            {
                for (;;)
                {
                    if (Win32.WaitForSingleObject(owner, 50) != Win32.WaitTimeout)
                    {
                        lock (stateGate)
                        {
                            shuttingDown = true;
                            if (activeControl != null) activeControl.CancelFromOwner();
                        }
                        execDone.Wait(5000);
                        FullCleanup(worktreeId, worktreeRoot, leaseFile, lease, identifier, "", false);
                        Environment.Exit(0);
                    }
                    lock (stateGate) { if (shuttingDown) return; }
                }
            });

            emit(new Dictionary<string, object>
            {
                { "type", "ready" },
                { "sid", identifier.Value },
                { "warm", wasWarm },
                { "pid", System.Diagnostics.Process.GetCurrentProcess().Id },
            });

            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                if (line.Length == 0) continue;
                var msg = serializer.DeserializeObject(line) as Dictionary<string, object>;
                if (msg == null) continue;
                string type = msg.ContainsKey("type") ? msg["type"] as string : null;
                if (type == "shutdown") break;
                if (type == "cancel")
                {
                    string targetRun = msg.ContainsKey("runId") ? msg["runId"] as string : null;
                    lock (stateGate)
                    {
                        if (activeControl != null && (targetRun == null || targetRun == activeRunId))
                            activeControl.CancelDirect();
                    }
                    continue;
                }
                if (type != "exec") continue;

                string runId = msg.ContainsKey("runId") ? msg["runId"] as string : null;
                if (String.IsNullOrEmpty(runId) || !Program.Id.IsMatch(runId)) continue;

                lock (stateGate)
                {
                    if (activeControl != null)
                    {
                        emit(new Dictionary<string, object>
                        {
                            { "type", "result" },
                            { "runId", runId },
                            { "report", new Dictionary<string, object> { { "error", "The warm sandbox broker already has a running command" } } },
                        });
                        continue;
                    }
                    activeControl = new Program.RunControl();
                    activeRunId = runId;
                    execDone.Reset();
                }

                var reqControl = activeControl;
                Task.Run(() =>
                {
                    var outcome = new Dictionary<string, object>
                    {
                        { "appContainer", false },
                        { "jobAssigned", false },
                        { "cancelled", false },
                        { "leased", true },
                        { "leaseWarm", true },
                        { "warmBroker", true },
                    };
                    IntPtr capabilitySid = IntPtr.Zero, toolchainSid = IntPtr.Zero;
                    var security = new Win32.SecurityCapabilities { AppContainerSid = sid };
                    SafeFileHandle rootHandle = null;
                    bool pointerGuarded = false;
                    bool rootGateActive = false;
                    bool tempGranted = false;
                    string temporary = null;
                    string pointerJournal = null;
                    try
                    {
                        string workspaceDir = Program.ValidDirectory(msg["workspace"] as string, "workspace");
                        temporary = Program.ValidDirectory(msg["temporary"] as string, "temporary");
                        string parent = Program.OwnedParent(workspaceDir, temporary);
                        pointerJournal = Path.Combine(parent, "pointer-" + runId + ".sddl");
                        string cwdArg = msg["cwd"] as string;
                        string cwd = Program.ValidDirectory(cwdArg, new DirectoryInfo(cwdArg).Name);
                        if (!String.Equals(worktreeRoot, cwd, StringComparison.OrdinalIgnoreCase) && !Program.Inside(worktreeRoot, cwd))
                            throw new ArgumentException("Sandbox working directory is outside its worktree root");
                        string executable = Program.ValidExecutable(msg["executable"] as string, worktreeRoot, windows);
                        var rawArgs = msg.ContainsKey("args") ? msg["args"] as object[] : null;
                        string[] childArgs = rawArgs == null ? new string[0] : rawArgs.Select(a => a as string ?? "").ToArray();
                        string network = (msg.ContainsKey("network") ? msg["network"] as string : "blocked") ?? "blocked";
                        bool internetClient = network == "internet-client";
                        if (network != "blocked" && !internetClient) throw new ArgumentException("Invalid network policy");
                        var envObj = msg.ContainsKey("environment") ? msg["environment"] as Dictionary<string, object> : null;
                        SandboxEnvironment extra = SandboxEnvironment.ParseObject(envObj);
                        var rawDirty = msg.ContainsKey("dirtyPaths") ? msg["dirtyPaths"] as object[] : null;
                        List<string> dirtyPaths = rawDirty == null
                            ? new List<string>()
                            : ValidateDirtyPaths(rawDirty.Select(x => x as string), worktreeRoot);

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

                        rootHandle = ManagedLabelLease.OpenDirectoryForSecurity(worktreeRoot);
                        if (ManagedLabelLease.ReadIdentity(rootHandle) != lease.Identity)
                            throw new InvalidOperationException("The managed worktree root identity changed");
                        pointerGuarded = true;
                        Program.GuardGitPointer(worktreeRoot, pointerJournal);
                        ManagedLabelLease.ApplyDaclNonPropagating(rootHandle, Convert.FromBase64String(lease.GrantDaclBase64));
                        ManagedLabelLease.ApplyLabelNonPropagating(rootHandle, ManagedLabelLease.LowLabel);
                        rootGateActive = true;
                        if (dirtyPaths.Count > 0) GrantDirtyPaths(dirtyPaths, identifier);

                        Program.SetAccess(temporary, identifier, true);
                        tempGranted = true;
                        Program.SetLowIntegrity(temporary);

                        outcome["exitCode"] = ExecuteCaptured(executable, childArgs, worktreeRoot, cwd, temporary,
                            windows, security, extra, reqControl, outcome, runId, emit);
                    }
                    catch (Exception error)
                    {
                        outcome["error"] = error.GetBaseException().Message;
                    }
                    finally
                    {
                        reqControl.Finish();
                        bool aclCleanup = true;
                        if (tempGranted && temporary != null)
                        {
                            try { Program.SetAccess(temporary, identifier, false); }
                            catch { aclCleanup = false; }
                        }
                        if (rootGateActive && rootHandle != null)
                        {
                            try
                            {
                                ManagedLabelLease.ApplyDaclNonPropagating(rootHandle, Convert.FromBase64String(lease.OriginalDaclBase64));
                                ManagedLabelLease.ApplyLabelNonPropagating(rootHandle, lease.OriginalLabel);
                            }
                            catch { aclCleanup = false; }
                        }
                        if (rootHandle != null) { rootHandle.Dispose(); rootHandle = null; }
                        if (pointerGuarded && pointerJournal != null)
                        {
                            try { Program.ReleaseGitPointer(worktreeRoot, pointerJournal); }
                            catch { aclCleanup = false; }
                        }
                        if (security.Capabilities != IntPtr.Zero) Marshal.FreeHGlobal(security.Capabilities);
                        if (capabilitySid != IntPtr.Zero) Win32.LocalFree(capabilitySid);
                        if (toolchainSid != IntPtr.Zero) Win32.LocalFree(toolchainSid);
                        outcome["profileCleanup"] = 0;
                        outcome["aclCleanup"] = aclCleanup;

                        lock (stateGate)
                        {
                            activeControl = null;
                            activeRunId = null;
                            execDone.Set();
                        }
                        emit(new Dictionary<string, object>
                        {
                            { "type", "result" },
                            { "runId", runId },
                            { "report", outcome },
                        });
                    }
                });
            }

            lock (stateGate)
            {
                shuttingDown = true;
                if (activeControl != null) activeControl.CancelDirect();
            }
            execDone.Wait(10000);
            bool cleanedAll = FullCleanup(worktreeId, worktreeRoot, leaseFile, lease, identifier, "", false);
            emit(new Dictionary<string, object> { { "type", "shutdown" }, { "ok", cleanedAll } });
            return cleanedAll ? 0 : 1;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetBaseException().Message);
            return 1;
        }
        finally
        {
            lock (stateGate) { shuttingDown = true; }
            if (sid != IntPtr.Zero) Win32.FreeSid(sid);
            if (owner != IntPtr.Zero) Win32.CloseHandle(owner);
        }
    }

    private static uint ExecuteCaptured(string executable, string[] args, string workspace, string cwd, string temporary,
        string windows, Win32.SecurityCapabilities security, SandboxEnvironment extra, Program.RunControl control,
        Dictionary<string, object> result, string runId, Action<Dictionary<string, object>> emit)
    {
        var child = new Win32.ProcessInfo();
        IntPtr job = Program.CreateSandboxJob();
        try
        {
            using (var pipes = new Program.Pipes())
            {
                child = Program.Spawn(executable, args, workspace, cwd, temporary, windows, security, extra, pipes);
                Program.VerifyChild(job, child, security, result);
                pipes.CloseChildEnds();

                using (var stdout = new FileStream(pipes.OutputRead, FileAccess.Read))
                using (var stderr = new FileStream(pipes.ErrorRead, FileAccess.Read))
                {
                    Task readOut = PumpStream(stdout, "out", runId, emit);
                    Task readErr = PumpStream(stderr, "err", runId, emit);
                    if (control.Attach(job))
                        Win32.Check(Win32.TerminateJobObject(job, Win32.CancelExitCode), "Cancel before resuming child");
                    else
                        Win32.Check(Win32.ResumeThread(child.Thread) != UInt32.MaxValue, "Resume restricted child");
                    Win32.Check(Win32.WaitForSingleObject(child.Process, UInt32.MaxValue) == 0, "Wait for restricted child");
                    uint status;
                    Win32.Check(Win32.GetExitCodeProcess(child.Process, out status), "Read restricted child exit code");
                    result["cancelled"] = control.Finish();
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
            Program.CloseChild(child);
        }
    }

    private static async Task PumpStream(FileStream stream, string streamType, string runId, Action<Dictionary<string, object>> emit)
    {
        var buffer = new byte[32 * 1024];
        for (;;)
        {
            int read = await stream.ReadAsync(buffer, 0, buffer.Length);
            if (read <= 0) return;
            emit(new Dictionary<string, object>
            {
                { "type", streamType },
                { "runId", runId },
                { "b64", Convert.ToBase64String(buffer, 0, read) },
            });
        }
    }
}
