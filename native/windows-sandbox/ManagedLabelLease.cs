using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal sealed class ManagedLabelLease : IDisposable
{
    public sealed class Snapshot
    {
        public string Root { get; set; }
        public string Identity { get; set; }
        public string Security { get; set; }
    }

    private const string LowLabel = "S:(ML;OICI;NW;;;LW)";
    private static readonly Regex MandatoryAce = new Regex(@"\(ML;[^)]*\)", RegexOptions.CultureInvariant);
    private readonly SafeFileHandle root;
    private readonly Snapshot snapshot;
    private readonly string receipt;

    private ManagedLabelLease(SafeFileHandle handle, Snapshot data, string receiptPath)
    {
        root = handle;
        snapshot = data;
        receipt = receiptPath;
    }

    private static SafeFileHandle OpenDirectory(string location)
    {
        // READ_CONTROL, WRITE_OWNER and FILE_READ_ATTRIBUTES. The handle pins
        // the verified object, and the reparse-point flag prevents traversal.
        var handle = Win32.CreateFile(location, 0x000A0080, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        Win32.Check(!handle.IsInvalid, "Open managed directory identity");
        try
        {
            Identity(handle);
            return handle;
        }
        catch
        {
            handle.Dispose();
            throw;
        }
    }

    private static string Identity(SafeFileHandle handle)
    {
        Win32.FileIdentity result;
        Win32.Check(Win32.GetFileInformationByHandle(handle, out result), "Read managed directory identity");
        if ((result.Attributes & 0x10) == 0 || (result.Attributes & 0x400) != 0)
            throw new InvalidOperationException("The managed root is not a regular directory");
        return result.Volume + ":" + result.IndexHigh + ":" + result.IndexLow;
    }

    private static void RequireSuccess(uint status, string description)
    {
        if (status != 0) throw new Win32Exception((int)status, description + " failed (Windows " + status + ")");
    }

    private static string ReadLabel(SafeFileHandle handle)
    {
        IntPtr owner, group, dacl, sacl, descriptor;
        RequireSuccess(Win32.GetSecurityInfo(handle, 1, Win32.LabelSecurityInformation,
            out owner, out group, out dacl, out sacl, out descriptor), "Read managed integrity");
        try
        {
            IntPtr sddl;
            uint length;
            Win32.Check(Win32.ConvertSecurityDescriptorToStringSecurityDescriptor(descriptor, 1, Win32.LabelSecurityInformation,
                out sddl, out length), "Serialize managed integrity");
            try { return Marshal.PtrToStringUni(sddl) ?? ""; }
            finally { Win32.LocalFree(sddl); }
        }
        finally
        {
            Win32.LocalFree(descriptor);
        }
    }

    private static void ApplyLabel(SafeFileHandle handle, string descriptorText)
    {
        IntPtr descriptor = IntPtr.Zero, sacl = IntPtr.Zero;
        try
        {
            if (!MandatoryAce.IsMatch(descriptorText)) descriptorText = "S:";
            uint size;
            bool present, defaulted;
            Win32.Check(Win32.ConvertStringSecurityDescriptorToSecurityDescriptor(descriptorText, 1, out descriptor, out size),
                "Decode managed integrity");
            Win32.Check(Win32.GetSecurityDescriptorSacl(descriptor, out present, out sacl, out defaulted), "Read mandatory label");
            RequireSuccess(Win32.SetSecurityInfo(handle, 1, Win32.LabelSecurityInformation,
                IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, sacl), "Apply managed integrity");
        }
        finally
        {
            if (descriptor != IntPtr.Zero) Win32.LocalFree(descriptor);
        }
    }

    internal static ManagedLabelLease Open(string directory, string path)
    {
        var handle = OpenDirectory(directory);
        try
        {
            string label = ReadLabel(handle);
            string ace = MandatoryAce.Match(label).Value;
            if (label.StartsWith("S:P", StringComparison.Ordinal) ||
                (ace.Length > 0 && !ace.EndsWith(";;;ME)", StringComparison.Ordinal)))
                throw new InvalidOperationException("The managed worktree has a custom integrity policy");
            var snapshot = new Snapshot { Root = directory, Identity = Identity(handle), Security = label };
            string stage = path + ".next";
            using (var output = new FileStream(stage, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                var content = new UTF8Encoding(false).GetBytes(new JavaScriptSerializer().Serialize(snapshot));
                output.Write(content, 0, content.Length);
                output.Flush(true);
            }
            File.Move(stage, path);
            return new ManagedLabelLease(handle, snapshot, path);
        }
        catch
        {
            handle.Dispose();
            throw;
        }
    }

    internal void GrantLowIntegrity()
    {
        ApplyLabel(root, LowLabel);
        if (!MandatoryAce.Match(ReadLabel(root)).Value.EndsWith(";;;LW)", StringComparison.Ordinal))
            throw new InvalidOperationException("The managed low-integrity grant did not take effect");
    }

    private static void Restore(SafeFileHandle handle, Snapshot snapshot)
    {
        if (Identity(handle) != snapshot.Identity)
            throw new InvalidOperationException("The managed root changed before integrity recovery");
        string expected = MandatoryAce.Match(snapshot.Security).Value;
        string current = MandatoryAce.Match(ReadLabel(handle)).Value;
        if (current == expected) return;
        if (!current.EndsWith(";;;LW)", StringComparison.Ordinal))
            throw new InvalidOperationException("The managed root integrity was independently changed");
        ApplyLabel(handle, snapshot.Security);
        if (MandatoryAce.Match(ReadLabel(handle)).Value != expected)
            throw new InvalidOperationException("The previous managed integrity did not read back");
    }

    internal void Undo()
    {
        Restore(root, snapshot);
        File.Delete(receipt);
    }

    internal static void Recover(string directory, string path)
    {
        if (!File.Exists(path)) return;
        var saved = new JavaScriptSerializer().Deserialize<Snapshot>(File.ReadAllText(path, Encoding.UTF8));
        if (saved == null || saved.Security == null || saved.Identity == null ||
            !String.Equals(saved.Root, directory, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Invalid managed integrity recovery receipt");
        using (var handle = OpenDirectory(directory))
        {
            Restore(handle, saved);
        }
        File.Delete(path);
    }

    internal static string Inspect(string directory)
    {
        using (var handle = OpenDirectory(directory))
        {
            return MandatoryAce.Match(ReadLabel(handle)).Value;
        }
    }

    public void Dispose()
    {
        root.Dispose();
    }
}
