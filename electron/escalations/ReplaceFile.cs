using System;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal static class ApprovedFileReplacement
{
    private const uint ReadAttributes = 0x80;
    private const uint OpenExisting = 3;
    private const uint FlagBackupSemantics = 0x02000000;
    private const uint FlagOpenReparsePoint = 0x00200000;
    private const uint ShareReadWrite = 3;
    private const int MaxFileBytes = 256 * 1024;
    private static readonly Regex Identity = new Regex("^[0-9]{1,20}:[0-9]{1,20}$", RegexOptions.CultureInvariant);
    private static readonly Regex Sha = new Regex("^[a-f0-9]{64}$", RegexOptions.CultureInvariant);
    private static readonly Regex Stage = new Regex("^\\.beichen-approval-[a-f0-9]{32}\\.(?:stage|backup)$", RegexOptions.CultureInvariant);

    private static string Local(string value)
    {
        if (String.IsNullOrEmpty(value) || !Regex.IsMatch(value, "^[a-zA-Z]:[\\\\/]") || value.IndexOf(':', 2) >= 0)
            throw new IOException("Invalid local path");
        return Path.GetFullPath(value);
    }

    private static string IdentityOf(SafeFileHandle handle, bool directory)
    {
        Win32.FileIdentity info;
        Win32.Check(Win32.GetFileInformationByHandle(handle, out info), "Read approved identity");
        bool isDirectory = (info.Attributes & (uint)FileAttributes.Directory) != 0;
        if (directory != isDirectory || (info.Attributes & (uint)FileAttributes.ReparsePoint) != 0 ||
            (!directory && info.Links != 1)) throw new IOException("Unsafe approved file type");
        ulong index = ((ulong)info.IndexHigh << 32) | info.IndexLow;
        return info.Volume.ToString(CultureInfo.InvariantCulture) + ":" + index.ToString(CultureInfo.InvariantCulture);
    }

    private static FileStream PinnedFile(string actual, string expectedIdentity, string expectedSha)
    {
        if (!Identity.IsMatch(expectedIdentity) || !Sha.IsMatch(expectedSha) ||
            (File.GetAttributes(actual) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
            throw new IOException("Unsafe approved file metadata");
        var file = new FileStream(actual, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
        try
        {
            if (file.Length > MaxFileBytes || IdentityOf(file.SafeFileHandle, false) != expectedIdentity)
                throw new IOException("Approved file identity changed");
            using (var algorithm = SHA256.Create())
            {
                string digest = BitConverter.ToString(algorithm.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                if (!String.Equals(digest, expectedSha, StringComparison.Ordinal)) throw new IOException("Approved file checksum changed");
            }
            return file;
        }
        catch { file.Dispose(); throw; }
    }

    public static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "probe")
        {
            Console.WriteLine("beichen-approved-file-v1");
            return 0;
        }
        if (args.Length != 9 || (args[0] != "replace" && args[0] != "restore" && args[0] != "recover-missing")) return 2;
        try
        {
            string operation = args[0];
            string target = Local(args[1]);
            string parent = Path.GetDirectoryName(target);
            string staged = Local(args[5]);
            string backup = args[8] == "-" ? null : Local(args[8]);
            if (!String.Equals(parent, Path.GetDirectoryName(staged), StringComparison.OrdinalIgnoreCase) ||
                !Stage.IsMatch(Path.GetFileName(staged)) ||
                String.Equals(target, staged, StringComparison.OrdinalIgnoreCase) || Stage.IsMatch(Path.GetFileName(target)) ||
                ((operation == "replace") != (backup != null))) throw new IOException("Invalid replacement paths");
            if (backup != null && (!String.Equals(parent, Path.GetDirectoryName(backup), StringComparison.OrdinalIgnoreCase) ||
                Path.GetFileNameWithoutExtension(backup) != Path.GetFileNameWithoutExtension(staged) ||
                Path.GetExtension(backup) != ".backup" || Path.GetExtension(staged) != ".stage" ||
                File.Exists(backup) || Directory.Exists(backup))) throw new IOException("Invalid backup path");
            if (operation != "replace" && Path.GetExtension(staged) != ".backup") throw new IOException("Invalid recovery path");

            using (var directory = Win32.CreateFile(parent, ReadAttributes, ShareReadWrite, IntPtr.Zero, OpenExisting,
                FlagBackupSemantics | FlagOpenReparsePoint, IntPtr.Zero))
            {
                if (directory.IsInvalid || IdentityOf(directory, true) != args[2]) throw new IOException("Approved directory changed");
                using (PinnedFile(staged, args[6], args[7])) { }
                if (operation == "recover-missing") File.Move(staged, target);
                else
                {
                    using (PinnedFile(target, args[3], args[4])) File.Replace(staged, target, backup, false);
                }
            }
            Console.WriteLine("beichen-approved-file-complete");
            return 0;
        }
        catch
        {
            Console.Error.WriteLine("beichen-approved-file-refused");
            return 1;
        }
    }
}
