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
        public const uint WM_INPUT = 0x00FF;
        public const uint RID_INPUT = 0x10000003;
        public const uint RIM_TYPEKEYBOARD = 1;
        public const uint RIDEV_INPUTSINK = 0x00000100;
        public const uint RIDEV_REMOVE = 0x00000001;
        public const ushort RI_KEY_BREAK = 0x0001;
        public const uint INPUT_KEYBOARD = 1;
        public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint MAPVK_VK_TO_VSC = 0;
        public const uint CF_UNICODETEXT = 13;
        public const uint CF_TEXT = 1;
        public const uint CF_OEMTEXT = 7;
        public const uint CF_DIB = 8;
        public const uint CF_HDROP = 15;
        public const uint CF_DIBV5 = 17;
        public const uint GMEM_MOVEABLE = 0x0002;
        public static readonly IntPtr HWND_MESSAGE = new IntPtr(-3);

        public const ushort VK_RETURN = 0x0D;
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
        public const ushort VK_V = 0x56;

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
        public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint flags);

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

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool EmptyClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint EnumClipboardFormats(uint format);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern uint RegisterClipboardFormat(string lpszFormat);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateWindowEx(
            uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle,
            int x, int y, int nWidth, int nHeight, IntPtr hWndParent,
            IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalFree(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool GlobalUnlock(IntPtr hMem);

        [StructLayout(LayoutKind.Sequential)]
        public struct RAWINPUTDEVICE
        {
            public ushort usUsagePage;
            public ushort usUsage;
            public uint dwFlags;
            public IntPtr hwndTarget;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RAWINPUTHEADER
        {
            public uint dwType;
            public uint dwSize;
            public IntPtr hDevice;
            public IntPtr wParam;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RAWKEYBOARD
        {
            public ushort MakeCode;
            public ushort Flags;
            public ushort Reserved;
            public ushort VKey;
            public uint Message;
            public uint ExtraInformation;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RAWINPUT_KEYBOARD
        {
            public RAWINPUTHEADER header;
            public RAWKEYBOARD keyboard;
        }

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] pRawInputDevices, uint uiNumDevices, uint cbSize);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint GetRawInputData(IntPtr hRawInput, uint uiCommand, IntPtr pData, ref uint pcbSize, uint cbSizeHeader);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern UIntPtr GlobalSize(IntPtr hMem);
    }

    internal sealed class Poe2ForegroundKeyWatcher
    {
        private readonly object _gate = new object();
        private readonly Func<string> _getPoe2Identity;
        private readonly Action<string, string> _onTriggered;
        private Thread _thread;
        private WatcherWindow _window;
        private volatile ushort _targetVk;
        private volatile string _targetName = "";
        private volatile bool _keyDown;
        private volatile bool _running;

        private sealed class WatcherWindow : NativeWindow
        {
            private readonly Poe2ForegroundKeyWatcher _owner;
            public WatcherWindow(Poe2ForegroundKeyWatcher owner)
            {
                _owner = owner;
                var cp = new CreateParams();
                cp.Caption = "Poe2KeyWatch";
                cp.Parent = Native.HWND_MESSAGE;
                CreateHandle(cp);
            }
            protected override void WndProc(ref Message m)
            {
                if (m.Msg == (int)Native.WM_INPUT)
                {
                    _owner.HandleRawInput(m.LParam);
                }
                base.WndProc(ref m);
            }
        }

        public Poe2ForegroundKeyWatcher(Func<string> getPoe2Identity, Action<string, string> onTriggered)
        {
            _getPoe2Identity = getPoe2Identity;
            _onTriggered = onTriggered;
        }

        public static bool TryParseFunctionKey(string keyName, out ushort vk, out string canonical)
        {
            vk = 0;
            canonical = "";
            if (string.IsNullOrWhiteSpace(keyName)) return false;
            var clean = keyName.Trim().ToUpperInvariant();
            if (clean.Length >= 2 && clean[0] == 'F')
            {
                int n;
                if (int.TryParse(clean.Substring(1), out n) && n >= 1 && n <= 12)
                {
                    vk = (ushort)(0x70 + (n - 1));
                    canonical = "F" + n.ToString();
                    return true;
                }
            }
            return false;
        }

        public bool SetKey(string keyName)
        {
            if (string.IsNullOrWhiteSpace(keyName) || string.Equals(keyName.Trim(), "OFF", StringComparison.OrdinalIgnoreCase))
            {
                _targetVk = 0;
                _targetName = "";
                _keyDown = false;
                return true;
            }
            ushort vk;
            string canonical;
            if (!TryParseFunctionKey(keyName, out vk, out canonical)) return false;
            lock (_gate)
            {
                _targetVk = vk;
                _targetName = canonical;
                _keyDown = false;
                if (!_running)
                {
                    var readyEvt = new ManualResetEventSlim(false);
                    var registeredOk = false;
                    _thread = new Thread(() =>
                    {
                        try
                        {
                            _window = new WatcherWindow(this);
                            var rid = new[]
                            {
                                new Native.RAWINPUTDEVICE
                                {
                                    usUsagePage = 0x01,
                                    usUsage = 0x06,
                                    dwFlags = Native.RIDEV_INPUTSINK,
                                    hwndTarget = _window.Handle
                                }
                            };
                            registeredOk = Native.RegisterRawInputDevices(rid, 1, (uint)Marshal.SizeOf(typeof(Native.RAWINPUTDEVICE)));
                            _running = registeredOk;
                            readyEvt.Set();
                            if (registeredOk)
                            {
                                Application.Run();
                            }
                        }
                        catch
                        {
                            _running = false;
                            readyEvt.Set();
                        }
                    });
                    _thread.IsBackground = true;
                    _thread.SetApartmentState(ApartmentState.STA);
                    _thread.Start();
                    readyEvt.Wait(1500);
                    return registeredOk;
                }
                return true;
            }
        }

        private void HandleRawInput(IntPtr lParam)
        {
            var vkWant = _targetVk;
            if (vkWant == 0) return;
            uint size = 0;
            uint hdrSize = (uint)Marshal.SizeOf(typeof(Native.RAWINPUTHEADER));
            if (Native.GetRawInputData(lParam, Native.RID_INPUT, IntPtr.Zero, ref size, hdrSize) != 0 || size == 0 || size > 4096)
            {
                return;
            }
            IntPtr buf = Marshal.AllocHGlobal((int)size);
            try
            {
                if (Native.GetRawInputData(lParam, Native.RID_INPUT, buf, ref size, hdrSize) != size) return;
                var hdr = (Native.RAWINPUTHEADER)Marshal.PtrToStructure(buf, typeof(Native.RAWINPUTHEADER));
                if (hdr.dwType != Native.RIM_TYPEKEYBOARD) return;
                var kb = (Native.RAWKEYBOARD)Marshal.PtrToStructure(IntPtr.Add(buf, (int)hdrSize), typeof(Native.RAWKEYBOARD));
                if (kb.VKey != vkWant) return;
                bool isUp = (kb.Flags & Native.RI_KEY_BREAK) != 0;
                if (isUp)
                {
                    _keyDown = false;
                    return;
                }
                if (_keyDown) return;
                _keyDown = true;
                if (Control.ModifierKeys != Keys.None) return;
                // Strictly synchronous foreground check: never triggers when File Explorer or any non-PoE2 app is focused,
                // and because Raw Input is observational (RIDEV_INPUTSINK), non-PoE2 apps always receive the keystroke untouched!
                var id = _getPoe2Identity();
                if (!string.IsNullOrEmpty(id))
                {
                    _onTriggered(_targetName, id);
                }
            }
            catch { }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }
        }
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
            if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath)) return "OCR_ERROR";
            if (!EnsureReady()) return "OCR_UNAVAILABLE";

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
                if (string.IsNullOrEmpty(fullText)) return "OCR_EMPTY";
                return "B64:" + Convert.ToBase64String(Encoding.UTF8.GetBytes(fullText));
            }
            catch (TimeoutException)
            {
                return "OCR_TIMEOUT";
            }
            catch
            {
                return "OCR_ERROR";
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
            var parts = (arg ?? "").Trim().Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
            long raw;
            if (parts.Length == 0 || !long.TryParse(parts[0].Trim(), out raw) || raw == 0) return "invalid";
            int expectedPid = 0;
            if (parts.Length >= 2)
            {
                if (!int.TryParse(parts[1].Trim(), out expectedPid) || expectedPid <= 0) return "invalid";
            }
            var hWnd = new IntPtr(raw);
            if (!Native.IsWindow(hWnd)) return "already-closed";
            uint pid;
            Native.GetWindowThreadProcessId(hWnd, out pid);
            if (pid == 0) return "not-browser";
            if (expectedPid > 0 && (int)pid != expectedPid) return "pid-mismatch";
            try
            {
                var p = Process.GetProcessById((int)pid);
                if (!BrowserProcessNames.Contains(p.ProcessName)) return "not-browser";
                var title = GetWindowTitle(hWnd);
                // Require an explicit Path of Exile Trade window title (never match unrelated "Trade" or PoE wiki tabs!)
                if (!Regex.IsMatch(title, @"(Trade\s*[-–—]\s*Path of Exile|Path of Exile\s*2?\s*Trade)", RegexOptions.IgnoreCase))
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

        private static bool IsPoe2SteamInstall(string exePath)
        {
            // Verify the Steam app ID and install directory adjacent to this
            // executable. PoE 1 and PoE 2 can have the same executable names.
            try
            {
                var gameDir = new DirectoryInfo(Path.GetDirectoryName(exePath));
                var common = gameDir.Parent;
                var steamapps = common == null ? null : common.Parent;
                if (steamapps == null || !string.Equals(common.Name, "common", StringComparison.OrdinalIgnoreCase) ||
                    !string.Equals(steamapps.Name, "steamapps", StringComparison.OrdinalIgnoreCase))
                    return false;
                var manifest = new FileInfo(Path.Combine(steamapps.FullName, "appmanifest_2694490.acf"));
                if (!manifest.Exists || manifest.Length > 128 * 1024) return false;
                var content = File.ReadAllText(manifest.FullName);
                var appId = Regex.Match(content, "\"appid\"\\s+\"([^\"]+)\"", RegexOptions.IgnoreCase);
                var installDir = Regex.Match(content, "\"installdir\"\\s+\"([^\"]+)\"", RegexOptions.IgnoreCase);
                return appId.Success && appId.Groups[1].Value == "2694490" && installDir.Success &&
                    string.Equals(installDir.Groups[1].Value, gameDir.Name, StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }

        // Window screenshots must use the actual foreground game process and its
        // main HWND. The Steam executable names are shared with other clients, so
        // also require the precise PoE 2 title and the owning executable image.
        private static IntPtr GetVerifiedPoe2ForegroundWindow()
        {
            var hwnd = Native.GetForegroundWindow();
            if (hwnd == IntPtr.Zero || Native.IsIconic(hwnd) || !Native.IsWindowVisible(hwnd))
                return IntPtr.Zero;
            try
            {
                uint pid;
                Native.GetWindowThreadProcessId(hwnd, out pid);
                if (pid == 0) return IntPtr.Zero;
                using (var proc = Process.GetProcessById((int)pid))
                {
                    var exePath = proc.MainModule.FileName;
                    var exeName = Path.GetFileName(exePath);
                    if (!Regex.IsMatch(exeName, @"^(PathOfExile2|PathOfExileSteam|PathOfExile_x64Steam)\.exe$", RegexOptions.IgnoreCase))
                        return IntPtr.Zero;
                    if (!string.Equals(exeName, "PathOfExile2.exe", StringComparison.OrdinalIgnoreCase) &&
                        !IsPoe2SteamInstall(exePath)) return IntPtr.Zero;
                    if (proc.MainWindowHandle != hwnd || !string.Equals(GetWindowTitle(hwnd), "Path of Exile 2", StringComparison.OrdinalIgnoreCase))
                        return IntPtr.Zero;
                    return hwnd;
                }
            }
            catch { return IntPtr.Zero; }
        }

        private static string GetVerifiedPoe2ForegroundIdentity()
        {
            var hwnd = GetVerifiedPoe2ForegroundWindow();
            if (hwnd == IntPtr.Zero) return "";
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0 || GetVerifiedPoe2ForegroundWindow() != hwnd) return "";
            return hwnd.ToInt64().ToString() + ":" + pid.ToString();
        }

        private static bool IsExpectedPoe2Foreground(string identity)
        {
            return !string.IsNullOrEmpty(identity) && identity == GetVerifiedPoe2ForegroundIdentity();
        }

        private static string CapturePoe2ForegroundFrame(string identity)
        {
            var hwnd = GetVerifiedPoe2ForegroundWindow();
            if (hwnd == IntPtr.Zero || !IsExpectedPoe2Foreground(identity)) return "NOT_POE2_FOREGROUND";
            Native.RECT rect;
            if (!Native.GetWindowRect(hwnd, out rect)) return "CAPTURE_UNAVAILABLE";
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            if (width < 64 || height < 64 || width > 7680 || height > 4320 ||
                (long)width * height > 16777216L)
                return "CAPTURE_UNAVAILABLE";
            using (var bitmap = new System.Drawing.Bitmap(width, height, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
            using (var graphics = System.Drawing.Graphics.FromImage(bitmap))
            {
                if (GetVerifiedPoe2ForegroundWindow() != hwnd || !IsExpectedPoe2Foreground(identity)) return "NOT_POE2_FOREGROUND";
                bool captured;
                var hdc = graphics.GetHdc();
                try { captured = Native.PrintWindow(hwnd, hdc, 2); }
                finally { graphics.ReleaseHdc(hdc); }
                if (!captured || GetVerifiedPoe2ForegroundWindow() != hwnd || !IsExpectedPoe2Foreground(identity)) return "CAPTURE_UNAVAILABLE";

                // Some accelerated drivers report success but draw a uniformly
                // blank frame. Fail closed instead of capturing the desktop.
                var first = bitmap.GetPixel(0, 0).ToArgb();
                bool hasContent = false;
                for (int y = 1; y < 8 && !hasContent; y++)
                    for (int x = 1; x < 8 && !hasContent; x++)
                        hasContent = bitmap.GetPixel(x * (width - 1) / 8, y * (height - 1) / 8).ToArgb() != first;
                if (!hasContent) return "CAPTURE_UNAVAILABLE";

                double scale = Math.Min(1.0, Math.Min(1920.0 / width, 1080.0 / height));
                using (var resized = new System.Drawing.Bitmap(bitmap, Math.Max(1, (int)(width * scale)), Math.Max(1, (int)(height * scale))))
                using (var output = new MemoryStream())
                {
                    resized.Save(output, System.Drawing.Imaging.ImageFormat.Png);
                    if (GetVerifiedPoe2ForegroundWindow() != hwnd || !IsExpectedPoe2Foreground(identity)) return "NOT_POE2_FOREGROUND";
                    if (output.Length > 8 * 1024 * 1024) return "CAPTURE_UNAVAILABLE";
                    return Convert.ToBase64String(output.ToArray());
                }
            }
        }

        private static bool DispatchCopyChord(bool includeAlt, string identity)
        {
            if (!IsExpectedPoe2Foreground(identity)) return false;
            // Refuse to dispatch if non-allowed modifiers are physically held (never release user-held keys!)
            if (!includeAlt && (IsKeyPhysicallyDown(Native.VK_LMENU) || IsKeyPhysicallyDown(Native.VK_RMENU))) return false;
            if (IsKeyPhysicallyDown(Native.VK_LSHIFT) || IsKeyPhysicallyDown(Native.VK_RSHIFT)) return false;

            // Track LEFT and RIGHT modifiers independently so holding RCtrl never leaves injected LCtrl logically stuck!
            bool lCtrlHeldBefore = IsKeyPhysicallyDown(Native.VK_LCONTROL);
            bool rCtrlHeldBefore = IsKeyPhysicallyDown(Native.VK_RCONTROL);
            bool lAltHeldBefore = IsKeyPhysicallyDown(Native.VK_LMENU);
            bool rAltHeldBefore = IsKeyPhysicallyDown(Native.VK_RMENU);
            bool pressedLCtrl = false;
            bool pressedLAlt = false;
            try
            {
                if (!lCtrlHeldBefore)
                {
                    if (!SendKeyEvent(Native.VK_LCONTROL, false)) return false;
                    pressedLCtrl = true;
                    Thread.Sleep(12);
                }

                if (includeAlt && !lAltHeldBefore && !rAltHeldBefore)
                {
                    if (!SendKeyEvent(Native.VK_LMENU, false)) return false;
                    pressedLAlt = true;
                    Thread.Sleep(12);
                }

                if (!IsExpectedPoe2Foreground(identity)) return false;
                if (!SendKeyEvent(Native.VK_C, false)) return false;
                Thread.Sleep(18);
                SendKeyEvent(Native.VK_C, true);
                Thread.Sleep(10);
                return true;
            }
            finally
            {
                // Always release every key WE injected (tracked strictly per-key, independent of RCtrl/RAlt!).
                if (pressedLAlt) SendKeyEvent(Native.VK_LMENU, true);
                if (pressedLCtrl) SendKeyEvent(Native.VK_LCONTROL, true);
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

        private static IntPtr _clipboardOwnerHwnd = IntPtr.Zero;
        private static uint _cfExcludeMonitor = 0;
        private static uint _cfCanIncludeHistory = 0;
        private static uint _cfCanUploadCloud = 0;

        private static IntPtr GetClipboardOwnerHwnd()
        {
            if (_clipboardOwnerHwnd != IntPtr.Zero && Native.IsWindow(_clipboardOwnerHwnd))
            {
                return _clipboardOwnerHwnd;
            }
            _clipboardOwnerHwnd = Native.CreateWindowEx(
                0, "STATIC", "PoE2CompanionClipboardOwner", 0,
                0, 0, 0, 0, Native.HWND_MESSAGE, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero
            );
            return _clipboardOwnerHwnd;
        }

        private const uint CF_BITMAP = 2;
        private const uint CF_PALETTE = 9;
        private const uint CF_LOCALE = 16;

        private sealed class ClipboardSnapshotResult
        {
            public List<KeyValuePair<uint, byte[]>> Formats;
            public uint Sequence;
            public bool Complete;
            public bool WasEmpty;
        }

        private static bool IsSafeHGlobalClipboardFormat(uint fmt)
        {
            if (fmt == Native.CF_UNICODETEXT || fmt == Native.CF_TEXT || fmt == Native.CF_OEMTEXT ||
                fmt == CF_LOCALE || fmt == Native.CF_DIB || fmt == Native.CF_DIBV5 || fmt == Native.CF_HDROP)
            {
                return true;
            }
            // Registered formats (0xC000..0xFFFF) such as HTML Format, Rich Text Format, PNG are HGLOBAL-backed
            if (fmt >= 0xC000 && fmt <= 0xFFFF) return true;
            return false;
        }

        private static ClipboardSnapshotResult SnapshotClipboardFormatsWithRetry()
        {
            const ulong MaxTotalBytes = 48UL * 1024UL * 1024UL; // 48 MB safety cap (covers full 4K screenshots)
            var owner = GetClipboardOwnerHwnd();
            if (owner == IntPtr.Zero) return null;
            for (int attempt = 0; attempt < 8; attempt++)
            {
                if (Native.OpenClipboard(owner))
                {
                    try
                    {
                        var snapshot = new List<KeyValuePair<uint, byte[]>>();
                        ulong totalBytes = 0;
                        bool complete = true;
                        int totalFormatCount = 0;
                        bool sawBitmapOrPalette = false;
                        bool sawDib = false;
                        bool hasDibV5 = Native.IsClipboardFormatAvailable(Native.CF_DIBV5);
                        uint seqInsideLock = Native.GetClipboardSequenceNumber();
                        uint fmt = Native.EnumClipboardFormats(0);
                        while (fmt != 0)
                        {
                            totalFormatCount++;
                            if (fmt == CF_BITMAP || fmt == CF_PALETTE)
                            {
                                sawBitmapOrPalette = true;
                            }
                            else if (fmt == Native.CF_DIB && hasDibV5)
                            {
                                // Skip synthesized CF_DIB duplicate when CF_DIBV5 is already present so 4K screenshots don't double-count against the cap!
                                sawDib = true;
                            }
                            else if (IsSafeHGlobalClipboardFormat(fmt))
                            {
                                if (fmt == Native.CF_DIB || fmt == Native.CF_DIBV5) sawDib = true;
                                IntPtr handle = Native.GetClipboardData(fmt);
                                if (handle == IntPtr.Zero)
                                {
                                    complete = false;
                                }
                                else
                                {
                                    ulong size = Native.GlobalSize(handle).ToUInt64();
                                    if (size == 0 || size > MaxTotalBytes || totalBytes + size > MaxTotalBytes)
                                    {
                                        complete = false;
                                    }
                                    else
                                    {
                                        IntPtr ptr = Native.GlobalLock(handle);
                                        if (ptr == IntPtr.Zero)
                                        {
                                            complete = false;
                                        }
                                        else
                                        {
                                            try
                                            {
                                                var buf = new byte[(int)size];
                                                Marshal.Copy(ptr, buf, 0, buf.Length);
                                                snapshot.Add(new KeyValuePair<uint, byte[]>(fmt, buf));
                                                totalBytes += size;
                                            }
                                            finally
                                            {
                                                Native.GlobalUnlock(handle);
                                            }
                                        }
                                    }
                                }
                            }
                            else
                            {
                                // Unsupported non-HGLOBAL or unknown format — fail closed rather than silently dropping user data!
                                complete = false;
                            }
                            fmt = Native.EnumClipboardFormats(fmt);
                        }
                        if (sawBitmapOrPalette && !sawDib)
                        {
                            // A DIB-less bitmap or palette cannot be faithfully reconstructed from HGLOBAL formats alone
                            complete = false;
                        }
                        return new ClipboardSnapshotResult
                        {
                            Formats = snapshot,
                            Sequence = seqInsideLock,
                            Complete = complete,
                            WasEmpty = totalFormatCount == 0,
                        };
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                Thread.Sleep(10);
            }
            return null;
        }

        private static IntPtr AllocHGlobalFromBytes(byte[] data)
        {
            if (data == null || data.Length == 0) return IntPtr.Zero;
            IntPtr hGlobal = Native.GlobalAlloc(Native.GMEM_MOVEABLE, (UIntPtr)data.Length);
            if (hGlobal == IntPtr.Zero) return IntPtr.Zero;
            IntPtr ptr = Native.GlobalLock(hGlobal);
            if (ptr == IntPtr.Zero)
            {
                Native.GlobalFree(hGlobal);
                return IntPtr.Zero;
            }
            try
            {
                Marshal.Copy(data, 0, ptr, data.Length);
            }
            finally
            {
                Native.GlobalUnlock(hGlobal);
            }
            return hGlobal;
        }

        private static bool WriteClipboardTextWithRetry(string text, uint expectedPreSeq, out uint seqAfterWrite, out string failReason)
        {
            seqAfterWrite = 0;
            failReason = "clipboard-busy";
            var owner = GetClipboardOwnerHwnd();
            if (owner == IntPtr.Zero) return false;
            var value = text ?? "";
            var bytes = Encoding.Unicode.GetBytes(value + "\0");
            if (_cfExcludeMonitor == 0) _cfExcludeMonitor = Native.RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
            if (_cfCanIncludeHistory == 0) _cfCanIncludeHistory = Native.RegisterClipboardFormat("CanIncludeInClipboardHistory");
            if (_cfCanUploadCloud == 0) _cfCanUploadCloud = Native.RegisterClipboardFormat("CanUploadToCloudClipboard");
            var zeroDword = new byte[4];

            for (int attempt = 0; attempt < 8; attempt++)
            {
                // Prepare HGLOBAL buffers BEFORE acquiring or emptying the clipboard so failure never wipes user clipboard
                IntPtr hText = AllocHGlobalFromBytes(bytes);
                if (hText == IntPtr.Zero)
                {
                    Thread.Sleep(10);
                    continue;
                }
                IntPtr hExcl = _cfExcludeMonitor != 0 ? AllocHGlobalFromBytes(zeroDword) : IntPtr.Zero;
                IntPtr hHist = _cfCanIncludeHistory != 0 ? AllocHGlobalFromBytes(zeroDword) : IntPtr.Zero;
                IntPtr hCloud = _cfCanUploadCloud != 0 ? AllocHGlobalFromBytes(zeroDword) : IntPtr.Zero;
                bool textTransferred = false, exclTransferred = false, histTransferred = false, cloudTransferred = false;

                if (Native.OpenClipboard(owner))
                {
                    try
                    {
                        // Validate original clipboard sequence atomically INSIDE the clipboard lock before emptying!
                        if (Native.GetClipboardSequenceNumber() != expectedPreSeq)
                        {
                            failReason = "clipboard-changed";
                            return false;
                        }
                        if (Native.EmptyClipboard())
                        {
                            if (Native.SetClipboardData(Native.CF_UNICODETEXT, hText) != IntPtr.Zero)
                            {
                                textTransferred = true;
                                if (hExcl != IntPtr.Zero && Native.SetClipboardData(_cfExcludeMonitor, hExcl) != IntPtr.Zero) exclTransferred = true;
                                if (hHist != IntPtr.Zero && Native.SetClipboardData(_cfCanIncludeHistory, hHist) != IntPtr.Zero) histTransferred = true;
                                if (hCloud != IntPtr.Zero && Native.SetClipboardData(_cfCanUploadCloud, hCloud) != IntPtr.Zero) cloudTransferred = true;
                                seqAfterWrite = Native.GetClipboardSequenceNumber();
                                failReason = "";
                                return true;
                            }
                        }
                    }
                    finally
                    {
                        Native.CloseClipboard();
                        if (!textTransferred && hText != IntPtr.Zero) try { Native.GlobalFree(hText); } catch { }
                        if (!exclTransferred && hExcl != IntPtr.Zero) try { Native.GlobalFree(hExcl); } catch { }
                        if (!histTransferred && hHist != IntPtr.Zero) try { Native.GlobalFree(hHist); } catch { }
                        if (!cloudTransferred && hCloud != IntPtr.Zero) try { Native.GlobalFree(hCloud); } catch { }
                    }
                }
                else
                {
                    if (hText != IntPtr.Zero) try { Native.GlobalFree(hText); } catch { }
                    if (hExcl != IntPtr.Zero) try { Native.GlobalFree(hExcl); } catch { }
                    if (hHist != IntPtr.Zero) try { Native.GlobalFree(hHist); } catch { }
                    if (hCloud != IntPtr.Zero) try { Native.GlobalFree(hCloud); } catch { }
                }
                Thread.Sleep(10);
            }
            return false;
        }

        private static bool RestoreClipboardFormatsIfUnchanged(ClipboardSnapshotResult snapshot, uint expectedSeq)
        {
            if (snapshot == null || !snapshot.Complete) return false;
            var owner = GetClipboardOwnerHwnd();
            if (owner == IntPtr.Zero) return false;
            for (int attempt = 0; attempt < 8; attempt++)
            {
                if (Native.OpenClipboard(owner))
                {
                    try
                    {
                        // Check sequence number atomically INSIDE the clipboard lock
                        if (Native.GetClipboardSequenceNumber() != expectedSeq) return true;
                        if (!Native.EmptyClipboard()) return false;
                        if (snapshot.WasEmpty || snapshot.Formats == null || snapshot.Formats.Count == 0)
                        {
                            // Originally empty clipboard faithfully restored to empty!
                            return true;
                        }
                        foreach (var item in snapshot.Formats)
                        {
                            IntPtr hMem = AllocHGlobalFromBytes(item.Value);
                            if (hMem == IntPtr.Zero) continue;
                            if (Native.SetClipboardData(item.Key, hMem) == IntPtr.Zero)
                            {
                                try { Native.GlobalFree(hMem); } catch { }
                            }
                        }
                        return true;
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                Thread.Sleep(12);
            }
            return false;
        }

        private static bool IsSnipToolProcessActive()
        {
            // Check ONLY ScreenClippingHost (the active overlay region-snip host), NOT SnippingTool editor windows!
            try
            {
                var procs = Process.GetProcessesByName("ScreenClippingHost");
                foreach (var p in procs)
                {
                    try
                    {
                        if (p.MainWindowHandle != IntPtr.Zero && Native.IsWindowVisible(p.MainWindowHandle))
                        {
                            return true;
                        }
                    }
                    catch { }
                }
            }
            catch { }
            return false;
        }

        private static string SendInstantChatCommand(string payload)
        {
            var separator = payload.IndexOf('|');
            if (separator <= 0) return "not-focused";
            var identity = payload.Substring(0, separator);
            var rawCommand = payload.Substring(separator + 1);
            var cmd = Regex.Replace(rawCommand ?? "", @"[\r\n]+", " ").Trim();
            if (string.IsNullOrEmpty(cmd)) return "empty";
            if (cmd.Length > 256) cmd = cmd.Substring(0, 256);

            // Wait cleanly for any held modifiers so Ctrl+V / Enter never collide with user keys
            int waited = 0;
            while (waited < 220 && (
                IsKeyPhysicallyDown(Native.VK_LCONTROL) || IsKeyPhysicallyDown(Native.VK_RCONTROL) ||
                IsKeyPhysicallyDown(Native.VK_LMENU) || IsKeyPhysicallyDown(Native.VK_RMENU) ||
                IsKeyPhysicallyDown(Native.VK_LSHIFT) || IsKeyPhysicallyDown(Native.VK_RSHIFT)))
            {
                Thread.Sleep(12);
                waited += 12;
            }
            if (IsKeyPhysicallyDown(Native.VK_LCONTROL) || IsKeyPhysicallyDown(Native.VK_RCONTROL) ||
                IsKeyPhysicallyDown(Native.VK_LMENU) || IsKeyPhysicallyDown(Native.VK_RMENU) ||
                IsKeyPhysicallyDown(Native.VK_LSHIFT) || IsKeyPhysicallyDown(Native.VK_RSHIFT))
            {
                return "modifiers-held";
            }

            if (!IsExpectedPoe2Foreground(identity)) return "not-focused";

            // Same GGG-compliant 1-server-action method used by Awakened PoE Trade / Exiled Exchange 2:
            // instant Enter -> Ctrl+A -> Ctrl+V -> Enter via native SendInput (fail-closed clipboard preservation!)
            var prevSnapshot = SnapshotClipboardFormatsWithRetry();
            if (prevSnapshot == null || !prevSnapshot.Complete)
            {
                return "clipboard-preserve-unsafe";
            }
            uint seqAfterWrite;
            string writeFailReason;
            if (!WriteClipboardTextWithRetry(cmd, prevSnapshot.Sequence, out seqAfterWrite, out writeFailReason))
            {
                return string.IsNullOrEmpty(writeFailReason) ? "clipboard-busy" : writeFailReason;
            }

            bool ctrlDown = false;
            bool dispatched = false;
            try
            {
                if (!IsExpectedPoe2Foreground(identity)) return "not-focused";
                if (!SendKeyEvent(Native.VK_RETURN, false)) return "input-blocked";
                Thread.Sleep(8);
                SendKeyEvent(Native.VK_RETURN, true);
                Thread.Sleep(20);

                if (!IsExpectedPoe2Foreground(identity)) return "not-focused";
                if (!SendKeyEvent(Native.VK_LCONTROL, false)) return "input-blocked";
                ctrlDown = true;
                Thread.Sleep(8);
                if (!IsExpectedPoe2Foreground(identity)) return "not-focused";
                if (!SendKeyEvent(Native.VK_A, false)) return "input-blocked";
                SendKeyEvent(Native.VK_A, true);
                Thread.Sleep(6);
                if (!IsExpectedPoe2Foreground(identity)) return "not-focused";
                if (!SendKeyEvent(Native.VK_V, false)) return "input-blocked";
                SendKeyEvent(Native.VK_V, true);
                Thread.Sleep(8);
                SendKeyEvent(Native.VK_LCONTROL, true);
                ctrlDown = false;

                Thread.Sleep(18);
                if (!IsExpectedPoe2Foreground(identity)) return "not-focused";
                if (!SendKeyEvent(Native.VK_RETURN, false)) return "input-blocked";
                Thread.Sleep(8);
                SendKeyEvent(Native.VK_RETURN, true);
                dispatched = true;
            }
            finally
            {
                if (ctrlDown) SendKeyEvent(Native.VK_LCONTROL, true);
                // Wait 450ms after final Enter so PoE 2 finishes reading Ctrl+V even during a frame hitch before restoring!
                if (dispatched) Thread.Sleep(450);
                RestoreClipboardFormatsIfUnchanged(prevSnapshot, seqAfterWrite);
            }
            return "sent";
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

        private static string CopyHoveredPoe2Item(string rawArg)
        {
            var argParts = (rawArg ?? "").Split(new[] { ';' }, 2);
            string identity = argParts[0];
            string triggerKey = argParts.Length > 1 ? (argParts[1] ?? "").Trim().ToUpperInvariant() : "";
            string[] triggerParts = triggerKey.Split(new[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
            string baseKey = triggerParts.Length > 0 ? triggerParts[triggerParts.Length - 1].Trim() : "";
            ushort specificTriggerVk = 0;
            if (baseKey.Length == 1 && baseKey[0] >= 'A' && baseKey[0] <= 'Z')
            {
                specificTriggerVk = (ushort)baseKey[0];
            }
            else if (baseKey.Length == 1 && baseKey[0] >= '0' && baseKey[0] <= '9')
            {
                specificTriggerVk = (ushort)baseKey[0];
            }
            bool isFunctionKeyTrigger = baseKey.StartsWith("F", StringComparison.Ordinal) && baseKey.Length >= 2 && baseKey.Length <= 3;

            // 1. Wait cleanly for trigger keys to release (bound strictly to the active shortcut's non-modifier key so
            //    custom shortcuts like F2 or Ctrl+G never stall on unrelated WASD movement keys A/D!)
            Func<bool> triggerKeysHeld = () =>
                IsKeyPhysicallyDown(Native.VK_LMENU) ||
                IsKeyPhysicallyDown(Native.VK_RMENU) ||
                IsKeyPhysicallyDown(Native.VK_LSHIFT) ||
                IsKeyPhysicallyDown(Native.VK_RSHIFT) ||
                (specificTriggerVk > 0
                    ? IsKeyPhysicallyDown(specificTriggerVk)
                    : (!isFunctionKeyTrigger && string.IsNullOrEmpty(baseKey) && (
                        IsKeyPhysicallyDown(Native.VK_D) ||
                        IsKeyPhysicallyDown(Native.VK_Q) ||
                        IsKeyPhysicallyDown(Native.VK_A))));

            int waited = 0;
            while (waited < 240 && triggerKeysHeld())
            {
                Thread.Sleep(12);
                waited += 12;
            }
            if (triggerKeysHeld())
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
            if (!IsExpectedPoe2Foreground(identity))
            {
                return "NOT_FOCUSED";
            }

            // 3. Snapshot Win32 clipboard sequence counter — increments on EVERY PoE2 copy even if text is identical!
            // Strictly ONE Ctrl+C copy per user press (no hidden 2nd retry!).
            uint seqBefore = Native.GetClipboardSequenceNumber();
            if (!DispatchCopyChord(false, identity)) return "DISPATCH_FAILED";
            bool changed = WaitForClipboardSequenceChange(seqBefore, 280);

            if (!changed || !IsExpectedPoe2Foreground(identity)) return "EMPTY";
            var copiedText = ReadClipboardTextWithRetry();
            if (string.IsNullOrEmpty(copiedText)) return "EMPTY";
            return "ITEM:" + Convert.ToBase64String(Encoding.UTF8.GetBytes(copiedText));
        }

        [STAThread]
        public static void Main(string[] args)
        {
            Console.InputEncoding = Encoding.UTF8;
            Console.OutputEncoding = Encoding.UTF8;

            // Dedicated one-shot process: a stuck GPU window cannot stall the
            // persistent focus/helper bridge, and no caller supplies a target HWND.
            if (args.Length == 2 && args[0] == "--capture-poe2-frame-once")
            {
                try { Console.Out.WriteLine(CapturePoe2ForegroundFrame(args[1])); }
                catch { Console.Out.WriteLine("CAPTURE_UNAVAILABLE"); }
                return;
            }

            var stdoutLock = new object();
            Action<string> writeStdout = (text) =>
            {
                lock (stdoutLock)
                {
                    Console.Out.WriteLine(text);
                    Console.Out.Flush();
                }
            };
            var keyWatcher = new Poe2ForegroundKeyWatcher(
                () => GetVerifiedPoe2ForegroundIdentity(),
                (keyName, id) => writeStdout("EVENT|POE2_KEY|" + keyName + "|" + id)
            );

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
                        case "WATCH_POE2_KEY":
                        {
                            var trimmedKey = (arg ?? "").Trim();
                            if (string.IsNullOrEmpty(trimmedKey) || string.Equals(trimmedKey, "OFF", StringComparison.OrdinalIgnoreCase))
                            {
                                keyWatcher.SetKey("OFF");
                                val = "off";
                            }
                            else if (keyWatcher.SetKey(trimmedKey))
                            {
                                val = "watching";
                            }
                            else
                            {
                                throw new InvalidOperationException("watch-key-failed");
                            }
                            break;
                        }

                        case "PING":
                            val = "pong";
                            break;

                        case "TITLE":
                            val = GetWindowTitle(Native.GetForegroundWindow());
                            break;

                        case "POE_FOREGROUND_ID":
                            val = GetVerifiedPoe2ForegroundIdentity();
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

                        case "IS_SNIP_ACTIVE":
                            val = IsSnipToolProcessActive() ? "1" : "0";
                            break;

                        case "COPY_ITEM":
                            val = CopyHoveredPoe2Item(arg);
                            break;

                        case "COPY":
                            Thread.Sleep(40);
                            val = DispatchCopyChord(false, arg) ? "copied" : "not-focused";
                            Thread.Sleep(60);
                            break;

                        case "PAUSE":
                        {
                            var separator = arg.IndexOf('|');
                            var identity = separator > 0 ? arg.Substring(0, separator) : "";
                            var pauseKey = separator > 0 ? arg.Substring(separator + 1) : "";
                            var waited = 0;
                            while (waited < 280 && Control.ModifierKeys != Keys.None)
                            {
                                Thread.Sleep(12);
                                waited += 12;
                            }
                            if (!IsExpectedPoe2Foreground(identity))
                            {
                                val = "not-focused";
                            }
                            else if (Control.ModifierKeys != Keys.None)
                            {
                                val = "modifiers-held";
                            }
                            else
                            {
                                var keySeq = string.Equals(pauseKey, "p", StringComparison.OrdinalIgnoreCase) ? "p" : "{ESC}";
                                SendKeys.SendWait(keySeq);
                                Thread.Sleep(35);
                                val = "dispatched";
                            }
                            break;
                        }

                        case "CHAT":
                            val = SendInstantChatCommand(arg);
                            break;

                        default:
                            writeStdout("ERR|" + reqId + "|unknown");
                            continue;
                    }

                    writeStdout("OK|" + reqId + "|" + (val ?? ""));
                }
                catch (Exception ex)
                {
                    var msg = Regex.Replace(ex.Message ?? "error", @"[\r\n]+", " ");
                    writeStdout("ERR|" + reqId + "|" + msg);
                }
            }
        }
    }
}
