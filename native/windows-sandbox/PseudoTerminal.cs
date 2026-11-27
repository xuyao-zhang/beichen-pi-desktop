using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal sealed class PseudoTerminal : IDisposable
{
    private const string Marker = "BEICHEN_TERMINAL ";
    private readonly BlockingCollection<byte[]> input = new BlockingCollection<byte[]>(16);
    private readonly object events = new object();
    private readonly object consoleGate = new object();
    private SafeFileHandle inputRead, inputWrite, outputRead, outputWrite;
    private IntPtr console;

    internal IntPtr Handle { get { return console; } }

    internal static bool ValidSize(int columns, int rows)
    {
        return columns >= 20 && columns <= 240 && rows >= 4 && rows <= 120;
    }

    internal PseudoTerminal(int columns, int rows)
    {
        if (!ValidSize(columns, rows)) throw new ArgumentException("Terminal size is outside the supported range");
        var flags = new Win32.SecurityAttributes { Length = Marshal.SizeOf(typeof(Win32.SecurityAttributes)) };
        try
        {
            Win32.Check(Win32.CreatePipe(out inputRead, out inputWrite, ref flags, 0), "Create terminal input pipe");
            Win32.Check(Win32.CreatePipe(out outputRead, out outputWrite, ref flags, 0), "Create terminal output pipe");
            int hr = Win32.CreatePseudoConsole(new Win32.Coord(columns, rows), inputRead, outputWrite, 0, out console);
            if (hr != 0) throw new InvalidOperationException("Create Windows pseudoconsole failed (" + hr.ToString("X8") + ")");
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    internal void StartPumps(out Task output)
    {
        inputRead.Dispose();
        outputWrite.Dispose();
        // ConPTY uses blocking pipes. Neither pumping direction blocks the
        // control/stdin thread or the app lifetime monitor.
        Task.Run((Action)PumpInput);
        output = Task.Run(() =>
        {
            using (var pipe = new FileStream(outputRead, FileAccess.Read))
            {
                pipe.CopyTo(Console.OpenStandardOutput());
            }
        });
    }

    private void PumpInput()
    {
        try
        {
            using (var pipe = new FileStream(inputWrite, FileAccess.Write))
            {
                foreach (var bytes in input.GetConsumingEnumerable())
                {
                    pipe.Write(bytes, 0, bytes.Length);
                    pipe.Flush();
                }
            }
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
    }

    private void Emit(Dictionary<string, object> record)
    {
        lock (events)
        {
            // The AppContainer sees only ConPTY. This separate helper stream
            // can carry verified lifecycle acknowledgements.
            Console.Error.WriteLine(Marker + new JavaScriptSerializer().Serialize(record));
        }
    }

    internal void Ready(uint pid)
    {
        Emit(new Dictionary<string, object>
        {
            {"type", "ready"}, {"childPid", pid}, {"appContainer", true}, {"jobAssigned", true}, {"capabilityCount", 0},
        });
    }

    internal void HandleControl(string message)
    {
        var fields = message.Split(' ');
        int id;
        if (fields.Length < 3 || !Int32.TryParse(fields[1], NumberStyles.None, CultureInfo.InvariantCulture, out id) || id < 1) return;
        bool success = false;
        string error = "Invalid terminal control request";
        try
        {
            if (fields[0] == "write" && fields.Length == 3 && fields[2].Length <= 90000)
            {
                byte[] payload = Convert.FromBase64String(fields[2]);
                success = payload.Length > 0 && payload.Length <= 65536 && input.TryAdd(payload);
                if (!success) error = "The terminal input queue is full or closed";
            }
            else if (fields[0] == "resize" && fields.Length == 4)
            {
                int columns, rows;
                if (Int32.TryParse(fields[2], out columns) && Int32.TryParse(fields[3], out rows) && ValidSize(columns, rows))
                {
                    lock (consoleGate)
                    {
                        if (console != IntPtr.Zero)
                        {
                            int hr = Win32.ResizePseudoConsole(console, new Win32.Coord(columns, rows));
                            success = hr == 0;
                            if (!success) error = "Resize Windows pseudoconsole failed (" + hr.ToString("X8") + ")";
                        }
                    }
                }
            }
        }
        catch (InvalidOperationException) { error = "The terminal input queue is closed"; }
        catch (FormatException) { }
        var result = new Dictionary<string, object> { {"type", "ack"}, {"id", id}, {"success", success} };
        if (!success) result["error"] = error;
        Emit(result);
    }

    internal void Shutdown()
    {
        input.CompleteAdding();
        IntPtr attached;
        lock (consoleGate)
        {
            attached = console;
            console = IntPtr.Zero;
        }
        if (attached != IntPtr.Zero) Win32.ClosePseudoConsole(attached);
    }

    public void Dispose()
    {
        Shutdown();
        foreach (var handle in new[] { inputRead, inputWrite, outputRead, outputWrite })
            if (handle != null) handle.Dispose();
    }
}
