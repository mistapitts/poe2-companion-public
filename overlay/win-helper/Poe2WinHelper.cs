using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.VisualBasic;

namespace Poe2WinHelper
{
    internal static class Native
    {
        public const uint WM_CLOSE = 0x0010;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    }

    internal static class WinRtOcrHelper
    {
        private static bool _initialized;
        private static object _ocrEngine;
        private static MethodInfo _asTaskGeneric;
        private static Type _storageFileType;
        private static Type _fileAccessModeType;
        private static Type _bitmapDecoderType;
        private static Type _softwareBitmapType;
        private static Type _ocrResultType;
        private static Type _randomAccessStreamType;

        private static bool EnsureReady()
        {
            if (_initialized) return _ocrEngine != null;
            _initialized = true;
            try
            {
                var rtAsm = Assembly.Load("System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089");
                var extType = rtAsm.GetType("System.WindowsRuntimeSystemExtensions");
                if (extType == null) return false;

                foreach (var m in extType.GetMethods(BindingFlags.Public | BindingFlags.Static))
                {
                    if (m.Name == "AsTask" && m.IsGenericMethodDefinition)
                    {
                        var parms = m.GetParameters();
                        if (parms.Length == 1 && parms[0].ParameterType.Name.StartsWith("IAsyncOperation", StringComparison.Ordinal))
                        {
                            _asTaskGeneric = m;
                            break;
                        }
                    }
                }
                if (_asTaskGeneric == null) return false;

                var ocrType = Type.GetType("Windows.Media.Ocr.OcrEngine, Windows.Foundation.UniversalApiContract, ContentType=WindowsRuntime")
                    ?? Type.GetType("Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime");
                _storageFileType = Type.GetType("Windows.Storage.StorageFile, Windows.Foundation.UniversalApiContract, ContentType=WindowsRuntime")
                    ?? Type.GetType("Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime");
                _fileAccessModeType = Type.GetType("Windows.Storage.FileAccessMode, Windows.Foundation.UniversalApiContract, ContentType=WindowsRuntime")
                    ?? Type.GetType("Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime");
                _bitmapDecoderType = Type.GetType("Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation.UniversalApiContract, ContentType=WindowsRuntime")
                    ?? Type.GetType("Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime");
                _softwareBitmapType = Type.GetType("Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation.UniversalApiContract, ContentType=WindowsRuntime")
                    ?? Type.GetType("Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime");
                _ocrResultType = Type.GetType("Windows.Media.Ocr.OcrResult, Windows.Foundation.UniversalApiContract, ContentType=WindowsRuntime")
                    ?? Type.GetType("Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType=WindowsRuntime");
                _randomAccessStreamType = Type.GetType("Windows.Storage.Streams.IRandomAccessStream, Windows.Foundation.UniversalApiContract, ContentType=WindowsRuntime")
                    ?? Type.GetType("Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime");

                if (ocrType == null || _storageFileType == null || _fileAccessModeType == null ||
                    _bitmapDecoderType == null || _softwareBitmapType == null || _ocrResultType == null || _randomAccessStreamType == null)
                {
                    return false;
                }

                var tryCreate = ocrType.GetMethod("TryCreateFromUserProfileLanguages", BindingFlags.Public | BindingFlags.Static);
                if (tryCreate == null) return false;
                _ocrEngine = tryCreate.Invoke(null, null);
                return _ocrEngine != null;
            }
            catch
            {
                _ocrEngine = null;
                return false;
            }
        }

        private static object AwaitWinRt(object asyncOp, Type resultType, int timeoutMs = 1500)
        {
            var closed = _asTaskGeneric.MakeGenericMethod(resultType);
            var task = closed.Invoke(null, new[] { asyncOp });
            var waitMethod = task.GetType().GetMethod("Wait", new[] { typeof(int) });
            var done = (bool)waitMethod.Invoke(task, new object[] { timeoutMs });
            if (!done) throw new TimeoutException("WinRT OCR timed out");
            var resultProp = task.GetType().GetProperty("Result");
            return resultProp.GetValue(task, null);
        }

        public static string RecognizeFile(string filePath)
        {
            if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath)) return "";
            if (!EnsureReady()) return "";

            IDisposable streamDisp = null;
            IDisposable sbmpDisp = null;
            try
            {
                var getFile = _storageFileType.GetMethod("GetFileFromPathAsync", new[] { typeof(string) });
                var sf = AwaitWinRt(getFile.Invoke(null, new object[] { filePath }), _storageFileType);

                var readEnum = Enum.Parse(_fileAccessModeType, "Read");
                var openAsync = _storageFileType.GetMethod("OpenAsync", new[] { _fileAccessModeType });
                var stream = AwaitWinRt(openAsync.Invoke(sf, new[] { readEnum }), _randomAccessStreamType);
                streamDisp = stream as IDisposable;

                var createDec = _bitmapDecoderType.GetMethod("CreateAsync", new[] { _randomAccessStreamType });
                var dec = AwaitWinRt(createDec.Invoke(null, new[] { stream }), _bitmapDecoderType);

                var getSbmp = _bitmapDecoderType.GetMethod("GetSoftwareBitmapAsync", Type.EmptyTypes);
                var sbmp = AwaitWinRt(getSbmp.Invoke(dec, null), _softwareBitmapType);
                sbmpDisp = sbmp as IDisposable;

                var recMethod = _ocrEngine.GetType().GetMethod("RecognizeAsync", new[] { _softwareBitmapType });
                var res = AwaitWinRt(recMethod.Invoke(_ocrEngine, new[] { sbmp }), _ocrResultType);
                var textProp = _ocrResultType.GetProperty("Text");
                var raw = (textProp.GetValue(res, null) as string) ?? "";
                return Regex.Replace(raw, @"[\r\n\|]+", " ").Trim();
            }
            catch
            {
                return "";
            }
            finally
            {
                try { if (sbmpDisp != null) sbmpDisp.Dispose(); } catch { }
                try { if (streamDisp != null) streamDisp.Dispose(); } catch { }
            }
        }
    }

    internal static class Program
    {
        private static readonly HashSet<string> BrowserProcessNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "chrome", "msedge", "brave", "firefox", "opera", "vivaldi"
        };

        private static string GetWindowTitle(IntPtr hWnd)
        {
            if (hWnd == IntPtr.Zero) return "";
            var sb = new StringBuilder(512);
            Native.GetWindowText(hWnd, sb, sb.Capacity);
            return sb.ToString();
        }

        private static Process FindPoe2Process()
        {
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.MainWindowHandle == IntPtr.Zero) continue;
                    var title = GetWindowTitle(p.MainWindowHandle);
                    if (Regex.IsMatch(title, @"Path of Exile 2", RegexOptions.IgnoreCase))
                    {
                        return p;
                    }
                }
                catch { }
            }
            return null;
        }

        private static string FindPoe2ExecutablePath()
        {
            var p = FindPoe2Process();
            if (p != null)
            {
                try
                {
                    var path = p.MainModule != null ? p.MainModule.FileName : "";
                    if (!string.IsNullOrEmpty(path)) return path;
                }
                catch { }
            }
            foreach (var proc in Process.GetProcesses())
            {
                try
                {
                    if (Regex.IsMatch(proc.ProcessName, @"^PathOfExile", RegexOptions.IgnoreCase))
                    {
                        var path = proc.MainModule != null ? proc.MainModule.FileName : "";
                        if (!string.IsNullOrEmpty(path) && Regex.IsMatch(path, @"Path of Exile 2", RegexOptions.IgnoreCase))
                        {
                            return path;
                        }
                    }
                }
                catch { }
            }
            return "";
        }

        private static Process FindPobProcess()
        {
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.MainWindowHandle == IntPtr.Zero) continue;
                    var name = p.ProcessName ?? "";
                    var title = p.MainWindowTitle ?? "";
                    if (Regex.IsMatch(name, @"Path of Building", RegexOptions.IgnoreCase) ||
                        Regex.IsMatch(title, @"Path of Building \(PoE2\)", RegexOptions.IgnoreCase))
                    {
                        return p;
                    }
                }
                catch { }
            }
            return null;
        }

        private static string ListBrowserWindowHandles()
        {
            var handles = new List<string>();
            Native.EnumWindows((hWnd, lParam) =>
            {
                if (!Native.IsWindowVisible(hWnd)) return true;
                uint pid;
                Native.GetWindowThreadProcessId(hWnd, out pid);
                if (pid == 0) return true;
                try
                {
                    var p = Process.GetProcessById((int)pid);
                    if (BrowserProcessNames.Contains(p.ProcessName))
                    {
                        handles.Add(hWnd.ToInt64().ToString());
                    }
                }
                catch { }
                return true;
            }, IntPtr.Zero);
            return string.Join(",", handles);
        }

        private static string ClosePobByPid(string arg)
        {
            int pid;
            if (!int.TryParse((arg ?? "").Trim(), out pid) || pid <= 0) return "invalid";
            try
            {
                var p = Process.GetProcessById(pid);
                if (p.HasExited) return "already-closed";
                var name = p.ProcessName ?? "";
                var title = p.MainWindowTitle ?? "";
                if (!Regex.IsMatch(name, @"Path of Building", RegexOptions.IgnoreCase) &&
                    !Regex.IsMatch(title, @"Path of Building \(PoE2\)", RegexOptions.IgnoreCase))
                {
                    return "not-pob";
                }
                p.CloseMainWindow();
                // Wait up to 2.5s for graceful exit (never force-Kill so Settings.xml and any save prompt stay 100% safe!)
                if (p.WaitForExit(2500)) return "closed";
                return "prompt-open";
            }
            catch (ArgumentException)
            {
                return "already-closed";
            }
            catch
            {
                return "error";
            }
        }

        private static string CloseBrowserWindowHandle(string arg)
        {
            long raw;
            if (!long.TryParse((arg ?? "").Trim(), out raw) || raw == 0) return "invalid";
            var hWnd = new IntPtr(raw);
            if (!Native.IsWindow(hWnd)) return "already-closed";
            uint pid;
            Native.GetWindowThreadProcessId(hWnd, out pid);
            if (pid == 0) return "not-browser";
            try
            {
                var p = Process.GetProcessById((int)pid);
                if (!BrowserProcessNames.Contains(p.ProcessName)) return "not-browser";
                var title = GetWindowTitle(hWnd);
                if (!Regex.IsMatch(title, @"(Path of Exile|Trade)", RegexOptions.IgnoreCase))
                {
                    return "title-mismatch";
                }
                return Native.PostMessage(hWnd, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero) ? "closed" : "post-failed";
            }
            catch
            {
                return "error";
            }
        }

        private static string EscapeSendKeys(string raw)
        {
            return Regex.Replace(raw ?? "", @"([+^%~(){}\[\]])", "{$1}");
        }

        [STAThread]
        public static void Main(string[] args)
        {
            Console.InputEncoding = Encoding.UTF8;
            Console.OutputEncoding = Encoding.UTF8;

            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                var parts = line.Split(new[] { '|' }, 3);
                var reqId = parts.Length > 0 ? parts[0] : "0";
                var cmd = parts.Length > 1 ? parts[1] : "";
                var arg = parts.Length > 2 ? parts[2] : "";

                try
                {
                    string val;
                    switch (cmd)
                    {
                        case "PING":
                            val = "pong";
                            break;

                        case "TITLE":
                            val = GetWindowTitle(Native.GetForegroundWindow());
                            break;

                        case "POE_RUNNING":
                            val = FindPoe2Process() != null ? "1" : "0";
                            break;

                        case "POE_PATH":
                            val = FindPoe2ExecutablePath();
                            break;

                        case "FOCUS_POE":
                        {
                            var p = FindPoe2Process();
                            if (p != null)
                            {
                                try { Native.SetForegroundWindow(p.MainWindowHandle); } catch { }
                                try { Interaction.AppActivate(p.Id); } catch { }
                                val = "focused";
                            }
                            else
                            {
                                val = "not-found";
                            }
                            break;
                        }

                        case "POB_WINDOW":
                        {
                            var p = FindPobProcess();
                            if (p == null)
                            {
                                val = "not-found";
                            }
                            else
                            {
                                Native.RECT rect;
                                var okRect = Native.GetWindowRect(p.MainWindowHandle, out rect);
                                var isMin = Native.IsIconic(p.MainWindowHandle);
                                var isFg = Native.GetForegroundWindow() == p.MainWindowHandle;
                                if (okRect && !isMin)
                                {
                                    var w = Math.Max(300, rect.Right - rect.Left);
                                    var h = Math.Max(200, rect.Bottom - rect.Top);
                                    val = string.Format("{0},{1},{2},{3},{4}", rect.Left, rect.Top, w, h, isFg ? "1" : "0");
                                }
                                else
                                {
                                    val = "minimized";
                                }
                            }
                            break;
                        }

                        case "FOCUS_POB":
                        {
                            var p = FindPobProcess();
                            if (p != null)
                            {
                                try { Native.SetForegroundWindow(p.MainWindowHandle); } catch { }
                                try { Interaction.AppActivate(p.Id); } catch { }
                                val = "focused";
                            }
                            else
                            {
                                val = "not-found";
                            }
                            break;
                        }

                        case "LIST_BROWSER_HWNDS":
                            val = ListBrowserWindowHandles();
                            break;

                        case "CLOSE_BROWSER_HWND":
                            val = CloseBrowserWindowHandle(arg);
                            break;

                        case "CLOSE_POB_PID":
                            val = ClosePobByPid(arg);
                            break;

                        case "OCR_FILE":
                            val = WinRtOcrHelper.RecognizeFile(arg);
                            break;

                        case "COPY":
                            Thread.Sleep(40);
                            SendKeys.SendWait("^c");
                            Thread.Sleep(60);
                            val = "copied";
                            break;

                        case "PAUSE":
                        {
                            var waited = 0;
                            while (waited < 360 && Control.ModifierKeys != Keys.None)
                            {
                                Thread.Sleep(15);
                                waited += 15;
                            }
                            var title = GetWindowTitle(Native.GetForegroundWindow());
                            if (!Regex.IsMatch(title, @"Path of Exile 2", RegexOptions.IgnoreCase))
                            {
                                val = "not-focused";
                            }
                            else if (Control.ModifierKeys != Keys.None)
                            {
                                val = "modifiers-held";
                            }
                            else
                            {
                                var keySeq = string.Equals(arg, "p", StringComparison.OrdinalIgnoreCase) ? "p" : "{ESC}";
                                SendKeys.SendWait(keySeq);
                                Thread.Sleep(35);
                                val = "paused";
                            }
                            break;
                        }

                        case "CHAT":
                        {
                            var escaped = EscapeSendKeys(arg);
                            SendKeys.SendWait("{ENTER}");
                            Thread.Sleep(35);
                            SendKeys.SendWait(escaped);
                            Thread.Sleep(25);
                            SendKeys.SendWait("{ENTER}");
                            val = "sent";
                            break;
                        }

                        default:
                            Console.Out.WriteLine("ERR|" + reqId + "|unknown");
                            Console.Out.Flush();
                            continue;
                    }

                    Console.Out.WriteLine("OK|" + reqId + "|" + (val ?? ""));
                    Console.Out.Flush();
                }
                catch (Exception ex)
                {
                    var msg = Regex.Replace(ex.Message ?? "error", @"[\r\n]+", " ");
                    Console.Out.WriteLine("ERR|" + reqId + "|" + msg);
                    Console.Out.Flush();
                }
            }
        }
    }
}
