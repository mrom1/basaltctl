// basaltctl's CPU power sensor: a Windows service that reads the CPU's package energy counters through the
// PawnIO driver and hands the watts to basaltctl over a named pipe, once a second.
//
// Only an administrator may open PawnIO, and basaltctl runs as the user, so this runs as a service (LocalSystem)
// from Program Files, where the user cannot replace it. It reads nothing from its clients and only ever writes
// readings; the PawnIO modules it loads allow reading the energy registers and little else.
//
//   basaltctl-sensors.exe install <PawnIO_setup.exe> <result file>   (elevated) copy to Program Files, set up, start
//   basaltctl-sensors.exe uninstall <result file>                    (elevated) stop and remove it all
//   basaltctl-sensors.exe probe                                      (elevated) print a few readings
//   basaltctl-sensors.exe service                                    what the service manager runs
//
// Built with the C# compiler that ships with Windows (.NET Framework 4, C# 5): see build.mjs.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

[assembly: System.Reflection.AssemblyTitle("basaltctl CPU power sensor")]
[assembly: System.Reflection.AssemblyProduct("basaltctl")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]

namespace Basaltctl.Sensors
{
    static class Names
    {
        public const string Version = "1.0.0";
        public const string Service = "basaltctl-sensors";
        public const string Display = "basaltctl CPU power sensor";
        public const string Pipe = "basaltctl-sensors";
        public const string Exe = "basaltctl-sensors.exe";
        /** Written next to the installed exe when this install put PawnIO on the PC, so uninstall removes it too. */
        public const string PawnIoMarker = "installed-pawnio";

        public static string InstallDir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Service); }
        }
    }

    /** The PawnIO driver: load a module, then call its functions by name. Plain IOCTLs, no PawnIOLib.dll. */
    sealed class PawnIo : IDisposable
    {
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sec, uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool DeviceIoControl(SafeFileHandle h, uint code, byte[] input, int inputSize, byte[] output, int outputSize, out int returned, IntPtr overlapped);

        const uint DeviceType = 41394;
        static uint Code(uint function) { return (DeviceType << 16) | (function << 2); } // METHOD_BUFFERED, FILE_ANY_ACCESS
        static readonly uint LoadBinary = Code(0x821);
        static readonly uint ExecuteFn = Code(0x841);
        const int FnNameLength = 32;

        readonly SafeFileHandle handle;

        public PawnIo(string module)
        {
            handle = CreateFileW(@"\\?\GLOBALROOT\Device\PawnIO", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
            if (handle.IsInvalid)
            {
                int error = Marshal.GetLastWin32Error();
                throw new Exception(error == 2 ? "PawnIO is not installed" : "PawnIO did not open (error " + error + ")");
            }
            byte[] blob = File.ReadAllBytes(module);
            int returned;
            if (!DeviceIoControl(handle, LoadBinary, blob, blob.Length, null, 0, out returned, IntPtr.Zero))
            {
                int error = Marshal.GetLastWin32Error();
                handle.Dispose();
                throw new Exception("PawnIO refused " + Path.GetFileName(module) + " (error " + error + ")");
            }
        }

        public ulong ReadMsr(uint msr)
        {
            byte[] input = new byte[FnNameLength + 8];
            Encoding.ASCII.GetBytes("ioctl_read_msr", 0, 14, input, 0);
            BitConverter.GetBytes((ulong)msr).CopyTo(input, FnNameLength);
            byte[] output = new byte[8];
            int returned;
            if (!DeviceIoControl(handle, ExecuteFn, input, input.Length, output, output.Length, out returned, IntPtr.Zero) || returned < 8)
                throw new Exception(string.Format("Reading MSR 0x{0:X} failed (error {1})", msr, Marshal.GetLastWin32Error()));
            return BitConverter.ToUInt64(output, 0);
        }

        public void Dispose() { handle.Dispose(); }
    }

    /** Package (and on Intel, DRAM) power from the RAPL energy counters, as watts over the time between reads. */
    sealed class CpuPower : IDisposable
    {
        // AMD family 17h-1Ah (Zen 1-5)
        const uint AmdPowerUnit = 0xC0010299, AmdPackageEnergy = 0xC001029B;
        // Intel (Sandy Bridge on)
        const uint IntelPowerUnit = 0x606, IntelPackageEnergy = 0x611, IntelDramEnergy = 0x619;

        public readonly string Vendor;
        readonly PawnIo io;
        readonly double joulesPerCount;
        readonly uint packageMsr;
        readonly uint dramMsr; // 0: none
        ulong lastPackage, lastDram;
        readonly Stopwatch clock = Stopwatch.StartNew();
        double lastSeconds;

        public CpuPower(string moduleDir)
        {
            string vendor = (Registry.GetValue(@"HKEY_LOCAL_MACHINE\HARDWARE\DESCRIPTION\System\CentralProcessor\0", "VendorIdentifier", "") as string) ?? "";
            uint unitMsr;
            string module;
            if (vendor == "AuthenticAMD")
            {
                Vendor = "amd"; module = "AMDFamily17.bin"; unitMsr = AmdPowerUnit; packageMsr = AmdPackageEnergy; dramMsr = 0;
            }
            else if (vendor == "GenuineIntel")
            {
                Vendor = "intel"; module = "IntelMSR.bin"; unitMsr = IntelPowerUnit; packageMsr = IntelPackageEnergy; dramMsr = IntelDramEnergy;
            }
            else throw new Exception("Unsupported CPU vendor '" + vendor + "'");

            io = new PawnIo(Path.Combine(moduleDir, module));
            try
            {
                // Energy status units, bits 12:8: a count is 1 / 2^ESU joules.
                joulesPerCount = 1.0 / Math.Pow(2, (io.ReadMsr(unitMsr) >> 8) & 0x1F);
                lastPackage = Counter(packageMsr);
                if (dramMsr != 0)
                {
                    try { lastDram = Counter(dramMsr); }
                    catch { dramMsr = 0; } // no DRAM domain on this CPU
                }
            }
            catch
            {
                io.Dispose();
                throw;
            }
            lastSeconds = clock.Elapsed.TotalSeconds;
        }

        ulong Counter(uint msr) { return io.ReadMsr(msr) & 0xFFFFFFFF; }

        static ulong Delta(ulong before, ulong now) { return now >= before ? now - before : now + 0x100000000UL - before; }

        /** Watts since the previous call: package, and DRAM or -1 when the CPU has no DRAM counter (or it stands still). */
        public void Read(out double packageW, out double dramW)
        {
            double now = clock.Elapsed.TotalSeconds;
            double dt = Math.Max(now - lastSeconds, 1e-3);
            lastSeconds = now;
            ulong package = Counter(packageMsr);
            packageW = Delta(lastPackage, package) * joulesPerCount / dt;
            lastPackage = package;
            dramW = -1;
            if (dramMsr != 0)
            {
                ulong dram = Counter(dramMsr);
                ulong d = Delta(lastDram, dram);
                lastDram = dram;
                if (d > 0) dramW = d * joulesPerCount / dt;
            }
        }

        public void Dispose() { io.Dispose(); }
    }

    /** Reads once a second and serves the newest reading, as a JSON line a second, to every pipe client. */
    sealed class Sensor
    {
        readonly string moduleDir;
        volatile string latest;
        volatile bool stopping;
        Thread reader, server;

        public Sensor(string moduleDir) { this.moduleDir = moduleDir; latest = Line(null, 0, -1, "starting"); }

        static string Num(double v) { return v.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture); }

        static string Line(string vendor, double packageW, double dramW, string error)
        {
            long t = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
            var sb = new StringBuilder();
            sb.Append("{\"v\":1,\"version\":\"").Append(Names.Version).Append("\",\"t\":").Append(t);
            sb.Append(",\"vendor\":").Append(vendor == null ? "null" : "\"" + vendor + "\"");
            sb.Append(",\"packageW\":").Append(error == null ? Num(packageW) : "null");
            sb.Append(",\"dramW\":").Append(error == null && dramW >= 0 ? Num(dramW) : "null");
            sb.Append(",\"error\":").Append(error == null ? "null" : "\"" + error.Replace("\\", "\\\\").Replace("\"", "'") + "\"");
            return sb.Append("}\n").ToString();
        }

        public void Start()
        {
            reader = new Thread(ReadLoop) { IsBackground = true, Name = "read" };
            server = new Thread(ServeLoop) { IsBackground = true, Name = "serve" };
            reader.Start();
            server.Start();
        }

        public void Stop() { stopping = true; }

        void ReadLoop()
        {
            while (!stopping)
            {
                CpuPower cpu = null;
                try
                {
                    cpu = new CpuPower(moduleDir);
                    while (!stopping)
                    {
                        Thread.Sleep(1000);
                        double packageW, dramW;
                        cpu.Read(out packageW, out dramW);
                        latest = Line(cpu.Vendor, packageW, dramW, null);
                    }
                }
                catch (Exception e)
                {
                    latest = Line(cpu == null ? null : cpu.Vendor, 0, -1, e.Message);
                    Thread.Sleep(10000); // the driver may come up later (installed after boot)
                }
                finally
                {
                    if (cpu != null) cpu.Dispose();
                }
            }
        }

        /** Users may read the pipe (and set its attributes, which Node's pipe client asks for); SYSTEM and admins own it. */
        static PipeSecurity Security()
        {
            var s = new PipeSecurity();
            s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
            s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
            s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null),
                PipeAccessRights.Read | PipeAccessRights.WriteAttributes | PipeAccessRights.Synchronize, AccessControlType.Allow));
            return s;
        }

        void ServeLoop()
        {
            while (!stopping)
            {
                NamedPipeServerStream pipe = null;
                try
                {
                    pipe = new NamedPipeServerStream(Names.Pipe, PipeDirection.Out, 8, PipeTransmissionMode.Byte, PipeOptions.None, 0, 4096, Security());
                    pipe.WaitForConnection();
                    var client = pipe;
                    pipe = null;
                    new Thread(() => Feed(client)) { IsBackground = true, Name = "client" }.Start();
                }
                catch
                {
                    if (pipe != null) pipe.Dispose();
                    Thread.Sleep(1000); // all instances busy, or the pipe name is taken: try again
                }
            }
        }

        void Feed(NamedPipeServerStream pipe)
        {
            try
            {
                while (!stopping && pipe.IsConnected)
                {
                    byte[] bytes = Encoding.UTF8.GetBytes(latest);
                    pipe.Write(bytes, 0, bytes.Length);
                    pipe.Flush();
                    Thread.Sleep(1000);
                }
            }
            catch (IOException) { } // the client went away
            finally { pipe.Dispose(); }
        }
    }

    sealed class SensorService : ServiceBase
    {
        Sensor sensor;
        public SensorService() { ServiceName = Names.Service; CanStop = true; }
        protected override void OnStart(string[] args)
        {
            sensor = new Sensor(AppDomain.CurrentDomain.BaseDirectory);
            sensor.Start();
        }
        protected override void OnStop() { if (sensor != null) sensor.Stop(); }
    }

    /** Install and uninstall, run elevated by basaltctl. Each writes a one-line JSON result for the app to read. */
    static class Setup
    {
        static int Run(string file, string args)
        {
            var p = Process.Start(new ProcessStartInfo(file, args) { UseShellExecute = false, CreateNoWindow = true });
            p.WaitForExit();
            return p.ExitCode;
        }

        static string Sc(string args)
        {
            int code = Run(Path.Combine(Environment.SystemDirectory, "sc.exe"), args);
            return code == 0 ? null : "sc " + args.Split(' ')[0] + " failed (" + code + ")";
        }

        static bool ServiceExists(string name)
        {
            foreach (var s in ServiceController.GetServices()) if (string.Equals(s.ServiceName, name, StringComparison.OrdinalIgnoreCase)) return true;
            foreach (var s in ServiceController.GetDevices()) if (string.Equals(s.ServiceName, name, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        static void StopService()
        {
            if (!ServiceExists(Names.Service)) return;
            using (var sc = new ServiceController(Names.Service))
            {
                if (sc.Status != ServiceControllerStatus.Stopped && sc.Status != ServiceControllerStatus.StopPending) sc.Stop();
                try { sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(15)); } catch (System.ServiceProcess.TimeoutException) { }
            }
        }

        public static string Install(string pawnioSetup)
        {
            string source = AppDomain.CurrentDomain.BaseDirectory;
            string dir = Names.InstallDir;

            // PawnIO first: the service is useless without it. Another program may have installed it already.
            bool installedPawnIo = false;
            if (!ServiceExists("PawnIO"))
            {
                if (!File.Exists(pawnioSetup)) return "PawnIO's installer is missing: " + pawnioSetup;
                int code = Run(pawnioSetup, "-install -silent");
                if (!ServiceExists("PawnIO")) return "PawnIO did not install (" + code + ")";
                installedPawnIo = true;
            }

            // An update: stop the old service before replacing its files.
            StopService();
            Directory.CreateDirectory(dir);
            foreach (string name in new[] { Names.Exe, "AMDFamily17.bin", "IntelMSR.bin" })
                File.Copy(Path.Combine(source, name), Path.Combine(dir, name), true);
            if (installedPawnIo) File.WriteAllText(Path.Combine(dir, Names.PawnIoMarker), "PawnIO was installed with basaltctl's sensor and goes with it.");

            string bin = "\"" + Path.Combine(dir, Names.Exe) + "\" service";
            string error = ServiceExists(Names.Service)
                ? Sc("config " + Names.Service + " binPath= \"" + bin.Replace("\"", "\\\"") + "\" start= auto")
                : Sc("create " + Names.Service + " binPath= \"" + bin.Replace("\"", "\\\"") + "\" start= auto obj= LocalSystem DisplayName= \"" + Names.Display + "\"");
            if (error != null) return error;
            Sc("description " + Names.Service + " \"Reads the CPU's power for basaltctl's energy figures. Remove it from basaltctl's Energy page.\"");
            Sc("failure " + Names.Service + " reset= 86400 actions= restart/5000/restart/5000/restart/60000");
            using (var sc = new ServiceController(Names.Service))
            {
                sc.Start();
                sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(15));
            }
            return null;
        }

        public static string Uninstall()
        {
            string dir = Names.InstallDir;
            StopService();
            if (ServiceExists(Names.Service))
            {
                string error = Sc("delete " + Names.Service);
                if (error != null) return error;
            }
            bool removePawnIo = File.Exists(Path.Combine(dir, Names.PawnIoMarker));
            if (Directory.Exists(dir))
            {
                // The running exe may be this one (uninstall started from Program Files): leave it to be deleted at reboot.
                foreach (string f in Directory.GetFiles(dir))
                {
                    try { File.Delete(f); } catch (Exception) { MoveFileEx(f, null, 4 /* MOVEFILE_DELAY_UNTIL_REBOOT */); }
                }
                try { Directory.Delete(dir); } catch (Exception) { MoveFileEx(dir, null, 4); }
            }
            if (removePawnIo)
            {
                string setup = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"PawnIO\PawnIO_setup.exe");
                string local = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "PawnIO_setup.exe");
                string use = File.Exists(local) ? local : setup;
                if (File.Exists(use)) Run(use, "-uninstall -silent");
            }
            return null;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool MoveFileEx(string existing, string replacement, int flags);
    }

    static class Program
    {
        static bool IsAdmin()
        {
            return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
        }

        static void WriteResult(string file, string error)
        {
            string json = error == null ? "{\"ok\":true,\"error\":null}" : "{\"ok\":false,\"error\":\"" + error.Replace("\\", "\\\\").Replace("\"", "'") + "\"}";
            File.WriteAllText(file, json);
        }

        static int Main(string[] args)
        {
            string mode = args.Length > 0 ? args[0] : "";
            if (mode == "service")
            {
                ServiceBase.Run(new SensorService());
                return 0;
            }
            if (mode == "probe")
            {
                try
                {
                    using (var cpu = new CpuPower(AppDomain.CurrentDomain.BaseDirectory))
                    {
                        for (int i = 0; i < 3; i++)
                        {
                            Thread.Sleep(1000);
                            double p, d;
                            cpu.Read(out p, out d);
                            Console.WriteLine(cpu.Vendor + " package " + p.ToString("0.0") + " W" + (d >= 0 ? ", DRAM " + d.ToString("0.0") + " W" : ""));
                        }
                    }
                    return 0;
                }
                catch (Exception e)
                {
                    Console.WriteLine(e.Message);
                    return 1;
                }
            }
            if ((mode == "install" && args.Length == 3) || (mode == "uninstall" && args.Length == 2))
            {
                string result = args[args.Length - 1];
                string error;
                try
                {
                    error = !IsAdmin() ? "Needs administrator rights" : mode == "install" ? Setup.Install(args[1]) : Setup.Uninstall();
                }
                catch (Exception e) { error = e.Message; }
                try { WriteResult(result, error); } catch (Exception) { }
                return error == null ? 0 : 1;
            }
            Console.WriteLine("usage: basaltctl-sensors install <PawnIO_setup.exe> <result.json> | uninstall <result.json> | probe | service");
            return 2;
        }
    }
}
