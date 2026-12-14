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
        public const uint INPUT_KEYBOARD = 1;
        public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint MAPVK_VK_TO_VSC = 0;
        public const uint CF_UNICODETEXT = 13;

        public const ushort VK_SHIFT = 0x10;
        public const ushort VK_CONTROL = 0x11;
        public const ushort VK_MENU = 0x12;
        public const ushort VK_LSHIFT = 0xA0;
        public const ushort VK_RSHIFT = 0xA1;
        public const ushort VK_LCONTROL = 0xA2;
        public const ushort VK_RCONTROL = 0xA3;
        public const ushort VK_LMENU = 0xA4;
        public const ushort VK_RMENU = 0xA5;
        public const ushort VK_A = 0x41;
        public const ushort VK_C = 0x43;
        public const ushort VK_D = 0x44;
        public const ushort VK_Q = 0x51;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT
        {
            public uint type;
            public InputUnion U;
        }

        [StructLayout(LayoutKind.Explicit)]
        public struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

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

        [DllImport("user32.dll")]
        public static extern short GetAsyncKeyState(int vKey);

        [DllImport("user32.dll")]
        public static extern uint MapVirtualKey(uint uCode, uint uMapType);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        public static extern uint GetClipboardSequenceNumber();

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool OpenClipboard(IntPtr hWndNewOwner);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool CloseClipboard();

        [DllImport("user32.dll")]
        public static extern bool IsClipboardFormatAvailable(uint format);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr GetClipboardData(uint uFormat);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool GlobalUnlock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern UIntPtr GlobalSize(IntPtr hMem);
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

        private static object AwaitWinRt(object asyncOp, Type resultType, int timeoutMs = 900)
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
                var linesProp = _ocrResultType.GetProperty("Lines");
                var linesObj = linesProp != null ? linesProp.GetValue(res, null) as System.Collections.IEnumerable : null;
                var lineList = new List<string>();
                if (linesObj != null)
                {
                    foreach (var ln in linesObj)
                    {
                        if (ln == null) continue;
                        var ltProp = ln.GetType().GetProperty("Text");
                        var lt = (ltProp != null ? ltProp.GetValue(ln, null) as string : null) ?? "";
                        lt = Regex.Replace(lt, @"[\r\n]+", " ").Trim();
                        if (!string.IsNullOrEmpty(lt)) lineList.Add(lt);
                    }
                }
                string fullText;
                if (lineList.Count > 0)
                {
                    fullText = string.Join("\n", lineList);
                }
                else
                {
                    var textProp = _ocrResultType.GetProperty("Text");
                    fullText = ((textProp != null ? textProp.GetValue(res, null) as string : null) ?? "").Trim();
                }
                if (string.IsNullOrEmpty(fullText)) return "";
                return "B64:" + Convert.ToBase64String(Encoding.UTF8.GetBytes(fullText));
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
            // Ultra-fast 0.05ms path via Win32 FindWindow, strictly verifying the owning executable is PathOfExile*
            try
            {
                var hWnd = Native.FindWindow(null, "Path of Exile 2");
                if (hWnd != IntPtr.Zero)
                {
                    uint pid;
                    Native.GetWindowThreadProcessId(hWnd, out pid);
                    if (pid != 0)
                    {
                        var p = Process.GetProcessById((int)pid);
                        if (Regex.IsMatch(p.ProcessName ?? "", @"^PathOfExile", RegexOptions.IgnoreCase))
                        {
                            return p;
                        }
                    }
                }
            }
            catch { }
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.MainWindowHandle == IntPtr.Zero) continue;
                    if (!Regex.IsMatch(p.ProcessName ?? "", @"^PathOfExile", RegexOptions.IgnoreCase)) continue;
                    var title = GetWindowTitle(p.MainWindowHandle);
                    if (Regex.IsMatch(title, @"^Path of Exile 2$", RegexOptions.IgnoreCase))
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

        private static bool IsKeyPhysicallyDown(ushort vk)
        {
            return (Native.GetAsyncKeyState(vk) & 0x8000) != 0;
        }

        private static bool SendKeyEvent(ushort vk, bool keyUp)
        {
            var scan = (ushort)Native.MapVirtualKey(vk, Native.MAPVK_VK_TO_VSC);
            var input = new Native.INPUT
            {
                type = Native.INPUT_KEYBOARD,
                U = new Native.InputUnion
                {
                    ki = new Native.KEYBDINPUT
                    {
                        wVk = vk,
                        wScan = scan,
                        dwFlags = keyUp ? Native.KEYEVENTF_KEYUP : 0,
                        time = 0,
                        dwExtraInfo = IntPtr.Zero
                    }
                }
            };
            return Native.SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Native.INPUT))) == 1;
        }

        private static bool IsPoe2ForegroundWindow()
        {
            IntPtr fg = Native.GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;
            uint pid;
            Native.GetWindowThreadProcessId(fg, out pid);
            if (pid == 0) return false;
            try
            {
                var proc = Process.GetProcessById((int)pid);
                if (Regex.IsMatch(proc.ProcessName ?? "", @"^PathOfExile", RegexOptions.IgnoreCase))
                {
                    var title = GetWindowTitle(fg);
                    if (Regex.IsMatch(title, @"Path of Exile 2", RegexOptions.IgnoreCase)) return true;
                }
            }
            catch { }
            return false;
        }

        private static bool DispatchCopyChord(bool includeAlt)
        {
            // Refuse to dispatch if non-allowed modifiers are physically held (never release user-held keys!)
            if (!includeAlt && (IsKeyPhysicallyDown(Native.VK_LMENU) || IsKeyPhysicallyDown(Native.VK_RMENU))) return false;
            if (IsKeyPhysicallyDown(Native.VK_LSHIFT) || IsKeyPhysicallyDown(Native.VK_RSHIFT)) return false;

            bool ctrlHeldBefore = IsKeyPhysicallyDown(Native.VK_LCONTROL) || IsKeyPhysicallyDown(Native.VK_RCONTROL);
            bool altHeldBefore = IsKeyPhysicallyDown(Native.VK_LMENU) || IsKeyPhysicallyDown(Native.VK_RMENU);
            bool pressedCtrl = false;
            bool pressedAlt = false;
            try
            {
                // Always inject LCtrl-down so releasing physical Ctrl mid-chord can NEVER leak a bare 'C' press to PoE 2!
                if (!SendKeyEvent(Native.VK_LCONTROL, false)) return false;
                pressedCtrl = true;
                Thread.Sleep(12);

                if (includeAlt && !altHeldBefore)
                {
                    if (!SendKeyEvent(Native.VK_LMENU, false)) return false;
                    pressedAlt = true;
                    Thread.Sleep(12);
                }

                if (!SendKeyEvent(Native.VK_C, false)) return false;
                Thread.Sleep(18);
                SendKeyEvent(Native.VK_C, true);
                Thread.Sleep(10);
                return true;
            }
            finally
            {
                if (pressedAlt) SendKeyEvent(Native.VK_LMENU, true);
                // Only send LCtrl-up if the user isn't STILL physically holding Ctrl right now (or wasn't holding it before)
                if (pressedCtrl && (!ctrlHeldBefore || (!IsKeyPhysicallyDown(Native.VK_LCONTROL) && !IsKeyPhysicallyDown(Native.VK_RCONTROL))))
                {
                    SendKeyEvent(Native.VK_LCONTROL, true);
                }
            }
        }

        private static string ReadClipboardTextWithRetry()
        {
            const int MaxChars = 16384; // 32 KB cap — PoE 2 item tooltips are < 4 KB
            for (int attempt = 0; attempt < 8; attempt++)
            {
                if (Native.OpenClipboard(IntPtr.Zero))
                {
                    try
                    {
                        if (!Native.IsClipboardFormatAvailable(Native.CF_UNICODETEXT)) return "";
                        IntPtr handle = Native.GetClipboardData(Native.CF_UNICODETEXT);
                        if (handle == IntPtr.Zero) return "";
                        ulong byteSize = Native.GlobalSize(handle).ToUInt64();
                        if (byteSize < 2) return "";
                        int maxLen = (int)Math.Min((ulong)MaxChars, byteSize / 2);
                        IntPtr ptr = Native.GlobalLock(handle);
                        if (ptr == IntPtr.Zero) return "";
                        try
                        {
                            string raw = Marshal.PtrToStringUni(ptr, maxLen) ?? "";
                            int nul = raw.IndexOf('\0');
                            return nul >= 0 ? raw.Substring(0, nul) : raw;
                        }
                        finally
                        {
                            Native.GlobalUnlock(handle);
                        }
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                Thread.Sleep(12);
            }
            return "";
        }

        private static bool WaitForClipboardSequenceChange(uint seqBefore, int maxMs)
        {
            var waited = 0;
            while (waited < maxMs)
            {
                if (Native.GetClipboardSequenceNumber() != seqBefore) return true;
                Thread.Sleep(15);
                waited += 15;
            }
            return Native.GetClipboardSequenceNumber() != seqBefore;
        }

        private static string CopyHoveredPoe2Item(string mode)
        {
            // 1. Wait cleanly for trigger keys (D/Q/A + Alt/Shift) to release; abort cleanly if still physically held
            int waited = 0;
            while (waited < 240 && (
                IsKeyPhysicallyDown(Native.VK_D) ||
                IsKeyPhysicallyDown(Native.VK_Q) ||
                IsKeyPhysicallyDown(Native.VK_A) ||
                IsKeyPhysicallyDown(Native.VK_LMENU) ||
                IsKeyPhysicallyDown(Native.VK_RMENU) ||
                IsKeyPhysicallyDown(Native.VK_LSHIFT) ||
                IsKeyPhysicallyDown(Native.VK_RSHIFT)))
            {
                Thread.Sleep(12);
                waited += 12;
            }
            if (IsKeyPhysicallyDown(Native.VK_D) || IsKeyPhysicallyDown(Native.VK_Q) || IsKeyPhysicallyDown(Native.VK_A) ||
                IsKeyPhysicallyDown(Native.VK_LMENU) || IsKeyPhysicallyDown(Native.VK_RMENU) ||
                IsKeyPhysicallyDown(Native.VK_LSHIFT) || IsKeyPhysicallyDown(Native.VK_RSHIFT))
            {
                return "KEYS_HELD";
            }

            // Brief wait for Ctrl release too (DispatchCopyChord safely handles Ctrl whether held or released)
            int ctrlWait = 0;
            while (ctrlWait < 60 && (IsKeyPhysicallyDown(Native.VK_LCONTROL) || IsKeyPhysicallyDown(Native.VK_RCONTROL)))
            {
                Thread.Sleep(12);
                ctrlWait += 12;
            }

            // 2. Strictly verify Path of Exile 2 process + HWND is foreground before dispatching SendInput
            if (!IsPoe2ForegroundWindow())
            {
                return "NOT_FOCUSED";
            }

            // 3. Snapshot Win32 clipboard sequence counter — increments on EVERY PoE2 copy even if text is identical!
            uint seqBefore = Native.GetClipboardSequenceNumber();
            if (!DispatchCopyChord(false)) return "DISPATCH_FAILED";
            bool changed = WaitForClipboardSequenceChange(seqBefore, 260);

            // 4. Optional single Ctrl+Alt+C fallback ONLY if Ctrl+C didn't update clipboard
            if (!changed && !string.Equals(mode, "basic", StringComparison.OrdinalIgnoreCase) && IsPoe2ForegroundWindow())
            {
                uint seqBeforeAdv = Native.GetClipboardSequenceNumber();
                if (DispatchCopyChord(true))
                {
                    changed = WaitForClipboardSequenceChange(seqBeforeAdv, 180);
                }
            }

            if (!changed) return "EMPTY";
            var copiedText = ReadClipboardTextWithRetry();
            if (string.IsNullOrEmpty(copiedText)) return "EMPTY";
            return "ITEM:" + Convert.ToBase64String(Encoding.UTF8.GetBytes(copiedText));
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

                        case "CLIP_SEQ":
                            val = Native.GetClipboardSequenceNumber().ToString();
                            break;

                        case "COPY_ITEM":
                            val = CopyHoveredPoe2Item(arg);
                            break;

                        case "COPY":
                            Thread.Sleep(40);
                            DispatchCopyChord(false);
                            Thread.Sleep(60);
                            val = "copied";
                            break;

                        case "PAUSE":
                        {
                            var waited = 0;
                            while (waited < 280 && Control.ModifierKeys != Keys.None)
                            {
                                Thread.Sleep(12);
                                waited += 12;
                            }
                            if (!IsPoe2ForegroundWindow())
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
