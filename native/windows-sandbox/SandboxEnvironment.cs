using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// What the host may add to one sandboxed command: a few inherited, non-secret
// variables, toolchain folders appended to Path, and the toolchain read
// capability. The host writes it as environment-<runId>.json in the owned work
// area, which the AppContainer cannot write. Everything is checked again here.
internal sealed class SandboxEnvironment
{
    internal const string ToolchainCapabilityName = "beichenToolchainRead";
    private const int FileLimit = 64 * 1024;
    private const int VariableLimit = 64;
    private const int PathLimit = 32;
    private static readonly Regex Name = new Regex(@"^[A-Za-z_][A-Za-z0-9_.()\-]{0,127}$", RegexOptions.CultureInvariant);
    private static readonly Regex Secret = new Regex("KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    private static readonly HashSet<string> Reserved = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "APPDATA", "LOCALAPPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOMESHARE", "TEMP", "TMP", "SystemRoot", "WinDir",
        "ComSpec", "Path", "PATHEXT", "SystemDrive", "PSModulePath", "__PSLockdownPolicy",
    };

    internal readonly Dictionary<string, string> Variables = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    internal readonly List<string> PathEntries = new List<string>();
    internal bool ToolchainRead;

    internal static SandboxEnvironment Load(string file)
    {
        var info = new FileInfo(file);
        if (!info.Exists) return new SandboxEnvironment();
        if ((info.Attributes & FileAttributes.ReparsePoint) != 0 || info.Length > FileLimit)
            throw new ArgumentException("Invalid sandbox environment file");
        var data = new JavaScriptSerializer().DeserializeObject(File.ReadAllText(file, new UTF8Encoding(false, true)))
            as Dictionary<string, object>;
        if (data == null) throw new ArgumentException("Invalid sandbox environment file");
        return ParseObject(data);
    }

    internal static SandboxEnvironment ParseObject(Dictionary<string, object> data)
    {
        var result = new SandboxEnvironment();
        if (data == null) return result;
        foreach (string key in data.Keys)
            if (key != "variables" && key != "path" && key != "toolchainRead")
                throw new ArgumentException("Unknown sandbox environment field " + key);
        object value;
        if (data.TryGetValue("variables", out value))
        {
            var variables = value as Dictionary<string, object>;
            if (variables == null || variables.Count > VariableLimit) throw new ArgumentException("Invalid sandbox environment variables");
            foreach (var pair in variables)
            {
                string text = pair.Value as string;
                if (!Name.IsMatch(pair.Key) || Reserved.Contains(pair.Key) ||
                    pair.Key.StartsWith("BEICHEN_", StringComparison.OrdinalIgnoreCase) || Secret.IsMatch(pair.Key) ||
                    text == null || text.Length > 8192 || text.IndexOf('\0') >= 0)
                    throw new ArgumentException("Refused sandbox environment variable " + pair.Key);
                result.Variables[pair.Key] = text;
            }
        }
        if (data.TryGetValue("path", out value))
        {
            var entries = value as object[];
            if (entries == null || entries.Length > PathLimit) throw new ArgumentException("Invalid sandbox Path entries");
            foreach (object entry in entries)
            {
                string directory = ValidToolchainDirectory(entry as string);
                if (!result.PathEntries.Exists(existing => String.Equals(existing, directory, StringComparison.OrdinalIgnoreCase)))
                    result.PathEntries.Add(directory);
            }
        }
        if (data.TryGetValue("toolchainRead", out value))
        {
            if (!(value is bool)) throw new ArgumentException("Invalid sandbox toolchain flag");
            result.ToolchainRead = (bool)value;
        }
        return result;
    }

    internal static string ValidToolchainDirectory(string input)
    {
        if (String.IsNullOrEmpty(input) || input.Length > 400 || !Path.IsPathRooted(input) || input.StartsWith("\\\\") ||
            input.IndexOfAny(new[] { ';', '"', '\0', '*', '?', '<', '>', '|' }) >= 0 || input.IndexOf(':', 2) >= 0)
            throw new ArgumentException("A local toolchain folder is required");
        string full = Path.GetFullPath(input).TrimEnd('\\');
        if (!String.Equals(full, input.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("The toolchain folder must be a normalized absolute path");
        var directory = new DirectoryInfo(full);
        if (!directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new ArgumentException("The toolchain folder is unavailable or is a link");
        if (directory.Parent == null) throw new ArgumentException("A drive root cannot be a toolchain folder");
        return full;
    }

    private static bool Same(string first, string second)
    {
        return String.Equals(first.TrimEnd('\\'), second.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
    }

    private static bool Contains(string root, string candidate)
    {
        return candidate.StartsWith(root.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
    }

    // Read access is granted to a toolchain's own folder only: never to a
    // folder that is, or contains, the user's profile, documents or app data.
    internal static string GrantableDirectory(string input)
    {
        string directory = ValidToolchainDirectory(input);
        string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var personal = new List<string>
        {
            profile,
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
        };
        if (profile.Length > 0 && Path.GetDirectoryName(profile) != null) personal.Add(Path.GetDirectoryName(profile));
        foreach (string folder in personal)
            if (folder.Length > 0 && (Same(directory, folder) || Contains(directory, folder)))
                throw new ArgumentException("This folder holds personal data and cannot be shared with the sandbox");
        string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        if (Same(directory, windows) || Contains(windows, directory) || Contains(directory, windows))
            throw new ArgumentException("Windows folders are not toolchain folders");
        return directory;
    }

    // The custom capability SID (S-1-15-3-1024-...) that toolchain folders
    // grant read and execute to. It is the same for every run, so a grant is
    // made once instead of on every command. The caller frees it with LocalFree.
    internal static IntPtr DeriveToolchainSid()
    {
        IntPtr groups, capabilities;
        int groupCount, capabilityCount;
        Win32.Check(Win32.DeriveCapabilitySidsFromName(ToolchainCapabilityName, out groups, out groupCount,
            out capabilities, out capabilityCount), "Derive the toolchain capability");
        IntPtr result = IntPtr.Zero;
        try
        {
            for (int index = 0; index < groupCount; index++) Win32.LocalFree(Marshal.ReadIntPtr(groups, index * IntPtr.Size));
            for (int index = 0; index < capabilityCount; index++)
            {
                IntPtr sid = Marshal.ReadIntPtr(capabilities, index * IntPtr.Size);
                if (index == 0) result = sid;
                else Win32.LocalFree(sid);
            }
            if (result == IntPtr.Zero) throw new InvalidOperationException("The toolchain capability has no SID");
            return result;
        }
        finally
        {
            if (groups != IntPtr.Zero) Win32.LocalFree(groups);
            if (capabilities != IntPtr.Zero) Win32.LocalFree(capabilities);
        }
    }

    internal static string ToolchainSid()
    {
        IntPtr sid = DeriveToolchainSid();
        try { return new SecurityIdentifier(sid).Value; }
        finally { Win32.LocalFree(sid); }
    }

    // Adds or removes one inheritable read-and-execute entry for the toolchain
    // capability. Windows propagates it to the folder's existing contents.
    internal static void SetRead(string directory, bool grant)
    {
        var sid = new SecurityIdentifier(ToolchainSid());
        var security = Directory.GetAccessControl(directory, AccessControlSections.Access);
        if (grant)
            security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.ReadAndExecute,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        else security.PurgeAccessRules(sid);
        Directory.SetAccessControl(directory, security);
    }

    internal static int Command(string[] args)
    {
        var output = new Dictionary<string, object>();
        try
        {
            output["capabilitySid"] = ToolchainSid();
            if (args[0] == "grant-read" || args[0] == "revoke-read")
            {
                bool grant = args[0] == "grant-read";
                string directory = grant ? GrantableDirectory(args[1]) : ValidToolchainDirectory(args[1]);
                SetRead(directory, grant);
                output["directory"] = directory;
                output["granted"] = grant;
            }
            Console.WriteLine(new JavaScriptSerializer().Serialize(output));
            return 0;
        }
        catch (UnauthorizedAccessException error)
        {
            output["error"] = "access-denied";
            output["message"] = error.Message;
        }
        catch (Exception error)
        {
            output["error"] = "invalid";
            output["message"] = error.GetBaseException().Message;
        }
        Console.WriteLine(new JavaScriptSerializer().Serialize(output));
        return 1;
    }
}
