using System;
using System.Collections.Concurrent;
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
        public const uint PM_REMOVE = 0x0001;
        public static readonly IntPtr HWND_MESSAGE = new IntPtr(-3);
        public const int SW_RESTORE = 9;
        public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        public const uint TOKEN_QUERY = 0x0008;
        public const int TokenElevation = 20;
        public const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
        public const uint WINEVENT_OUTOFCONTEXT = 0x0000;
        public static readonly IntPtr DPI_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MSG
        {
            public IntPtr hwnd;
            public uint message;
            public UIntPtr wParam;
            public IntPtr lParam;
            public uint time;
            public POINT pt;
        }

        public const ushort VK_RETURN = 0x0D;
        public const ushort VK_SHIFT = 0x10;
        public const ushort VK_CONTROL = 0x11;
        public const ushort VK_MENU = 0x12;
        public const ushort VK_ESCAPE = 0x1B;
        public const ushort VK_LSHIFT = 0xA0;
        public const ushort VK_RSHIFT = 0xA1;
        public const ushort VK_LCONTROL = 0xA2;
        public const ushort VK_RCONTROL = 0xA3;
        public const ushort VK_LMENU = 0xA4;
        public const ushort VK_RMENU = 0xA5;
        public const ushort VK_A = 0x41;
        public const ushort VK_C = 0x43;
        public const ushort VK_D = 0x44;
        public const ushort VK_P = 0x50;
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
        public static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool AllowSetForegroundWindow(uint processId);

        [DllImport("user32.dll")]
        public static extern bool AttachThreadInput(uint from, uint to, bool attach);

        [DllImport("kernel32.dll")]
        public static extern uint GetCurrentThreadId();

        [DllImport("user32.dll")]
        public static extern IntPtr GetShellWindow();

        [DllImport("user32.dll")]
        public static extern IntPtr GetDesktopWindow();

        [DllImport("user32.dll")]
        public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

        // Windows 10 1703 and newer
        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr context);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        // Windows 10 1607 and newer
        [DllImport("user32.dll")]
        public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

        public delegate void WinEventProc(IntPtr hook, uint eventType, IntPtr hWnd, int idObject, int idChild, uint threadId, uint time);

        [DllImport("user32.dll")]
        public static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr module, WinEventProc callback, uint processId, uint threadId, uint flags);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);

        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr handle);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool GetTokenInformation(IntPtr token, int infoClass, out int info, int length, out int needed);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint flags);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool DestroyWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        public const uint MONITOR_DEFAULTTONEAREST = 2;
        public const int GWL_STYLE = -16;
        public const int GWL_EXSTYLE = -20;
        public const int WS_CAPTION = 0x00C00000;
        public const int WS_EX_TOPMOST = 0x00000008;
        public const long WS_EX_NOACTIVATE = 0x08000000L;
        public const int DWMWA_CLOAKED = 14;

        [StructLayout(LayoutKind.Sequential)]
        public struct MONITORINFO
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public uint dwFlags;
        }

        [DllImport("user32.dll")]
        public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);

        [DllImport("user32.dll")]
        public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO info);

        [DllImport("user32.dll")]
        public static extern int GetWindowLong(IntPtr hWnd, int index);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")]
        public static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

        public static long GetWindowLongPtrSafe(IntPtr hWnd, int nIndex)
        {
            if (hWnd == IntPtr.Zero) return 0;
            return IntPtr.Size == 8 ? GetWindowLongPtr64(hWnd, nIndex).ToInt64() : GetWindowLong(hWnd, nIndex);
        }

        [DllImport("dwmapi.dll")]
        public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out int value, int size);

        public const long WS_EX_TRANSPARENT = 0x00000020L;
        public const uint GW_HWNDNEXT = 2;
        public const uint SWP_NOSIZE = 0x0001;
        public const uint SWP_NOMOVE = 0x0002;
        public const uint SWP_NOACTIVATE = 0x0010;
        public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);

        [DllImport("user32.dll")]
        public static extern IntPtr GetTopWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr GetWindow(IntPtr hWnd, uint command);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int count);

        [DllImport("user32.dll")]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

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

        [DllImport("user32.dll")]
        public static extern IntPtr GetClipboardOwner();

        [DllImport("user32.dll")]
        public static extern IntPtr GetOpenClipboardWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

        [DllImport("user32.dll")]
        public static extern bool TranslateMessage(ref MSG lpMsg);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr DispatchMessage(ref MSG lpMsg);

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
            _targetVk = vk;
            _targetName = canonical;
            _keyDown = false;
            return EnsureRunning();
        }

        // A menu key pressed during screen recognition invalidates the picture.
        // Include the helper lifetime so a restart cannot validate an old picture.
        private long _menuVersion = DateTime.UtcNow.Ticks;
        public string MenuVersion { get { return Interlocked.Read(ref _menuVersion).ToString(); } }

        public bool EnsureRunning()
        {
            lock (_gate)
            {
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

        private int _inventoryKey = (int)Keys.I;
        private int _ctrlMask;
        internal const int CopyMarker = 0x504F4543;

        internal void WatchInventory(int key)
        {
            if (key > 0 && key < 255 && Interlocked.Exchange(ref _inventoryKey, key) != key)
                Interlocked.Increment(ref _menuVersion);
        }

        internal void ObserveMenuKey(Native.RAWKEYBOARD kb)
        {
            bool released = (kb.Flags & Native.RI_KEY_BREAK) != 0;
            // Follow raw events in order, even if Ctrl was already released when the queue drained.
            if (kb.VKey == Native.VK_CONTROL || kb.VKey == Native.VK_LCONTROL || kb.VKey == Native.VK_RCONTROL)
            {
                int side = kb.VKey == Native.VK_RCONTROL || (kb.Flags & 2) != 0 ? 2 : 1;
                _ctrlMask = released ? _ctrlMask & ~side : _ctrlMask | side;
            }
            if (released || (kb.VKey == Native.VK_C && (_ctrlMask != 0 || kb.ExtraInformation == CopyMarker))) return;
            if (kb.VKey == Native.VK_ESCAPE || kb.VKey == Native.VK_P || kb.VKey == (ushort)Keys.U ||
                kb.VKey == (ushort)Keys.I || kb.VKey == (ushort)Keys.C || kb.VKey == (ushort)Keys.G ||
                kb.VKey == (ushort)Keys.M || kb.VKey == (ushort)Keys.O || kb.VKey == (ushort)Keys.J ||
                kb.VKey == Volatile.Read(ref _inventoryKey))
                Interlocked.Increment(ref _menuVersion);
        }

        private void HandleRawInput(IntPtr lParam)
        {
            var vkWant = _targetVk;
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
                // Async key state may already include a later Ctrl press in the queue.
                ObserveMenuKey(kb);
                if (vkWant == 0 || kb.VKey != vkWant) return;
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

    // Reports every change of the window in front, so the app can give its hotkeys back to other programs at once
    // instead of at its next regular check.
    internal sealed class ForegroundChangeWatcher
    {
        private readonly Action<IntPtr> _onChanged;
        private Native.WinEventProc _callback; // Windows keeps calling this, so it must not be collected.

        public ForegroundChangeWatcher(Action<IntPtr> onChanged)
        {
            _onChanged = onChanged;
        }

        public void Start()
        {
            var thread = new Thread(() =>
            {
                try
                {
                    _callback = (hook, eventType, hWnd, idObject, idChild, threadId, time) =>
                    {
                        try { _onChanged(hWnd); } catch { }
                    };
                    if (Native.SetWinEventHook(Native.EVENT_SYSTEM_FOREGROUND, Native.EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, _callback, 0, 0, Native.WINEVENT_OUTOFCONTEXT) != IntPtr.Zero)
                    {
                        Application.Run();
                    }
                }
                catch { }
            });
            thread.IsBackground = true;
            thread.Start();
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
        private static MethodInfo _asRandomAccessStreamMethod;

        internal sealed class OcrLineEntry
        {
            public string Text;
            public int X;
            public int Y;
            public int Width;
            public int Height;
            public bool HasBounds;
        }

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

                var streamExtType = rtAsm.GetType("System.IO.WindowsRuntimeStreamExtensions");
                if (streamExtType != null)
                {
                    _asRandomAccessStreamMethod = streamExtType.GetMethod(
                        "AsRandomAccessStream",
                        BindingFlags.Public | BindingFlags.Static,
                        null,
                        new[] { typeof(Stream) },
                        null
                    );
                }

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

        public static bool RecognizePngBytes(
            byte[] pngBytes,
            int offsetX,
            int offsetY,
            double scaleX,
            double scaleY,
            int fullWidth,
            int fullHeight,
            out List<OcrLineEntry> entries,
            out string status)
        {
            entries = new List<OcrLineEntry>();
            if (pngBytes == null || pngBytes.Length == 0)
            {
                status = "OCR_ERROR";
                return false;
            }
            if (!EnsureReady() || _asRandomAccessStreamMethod == null)
            {
                status = "OCR_UNAVAILABLE";
                return false;
            }

            MemoryStream ms = null;
            IDisposable streamDisp = null;
            IDisposable sbmpDisp = null;
            try
            {
                ms = new MemoryStream(pngBytes, false);
                var ras = _asRandomAccessStreamMethod.Invoke(null, new object[] { ms });
                streamDisp = ras as IDisposable;
                var seekMethod = ras.GetType().GetMethod("Seek", new[] { typeof(ulong) });
                if (seekMethod != null) seekMethod.Invoke(ras, new object[] { (ulong)0 });

                var createDec = _bitmapDecoderType.GetMethod("CreateAsync", new[] { _randomAccessStreamType });
                var dec = AwaitWinRt(createDec.Invoke(null, new[] { ras }), _bitmapDecoderType);

                var getSbmp = _bitmapDecoderType.GetMethod("GetSoftwareBitmapAsync", Type.EmptyTypes);
                var sbmp = AwaitWinRt(getSbmp.Invoke(dec, null), _softwareBitmapType);
                sbmpDisp = sbmp as IDisposable;

                var recMethod = _ocrEngine.GetType().GetMethod("RecognizeAsync", new[] { _softwareBitmapType });
                var res = AwaitWinRt(recMethod.Invoke(_ocrEngine, new[] { sbmp }), _ocrResultType);
                var linesProp = _ocrResultType.GetProperty("Lines");
                var linesObj = linesProp != null ? linesProp.GetValue(res, null) as System.Collections.IEnumerable : null;
                double safeScaleX = scaleX > 0.01 ? scaleX : 1.0;
                double safeScaleY = scaleY > 0.01 ? scaleY : 1.0;

                if (linesObj != null)
                {
                    foreach (var ln in linesObj)
                    {
                        if (ln == null) continue;
                        var ltProp = ln.GetType().GetProperty("Text");
                        var lt = (ltProp != null ? ltProp.GetValue(ln, null) as string : null) ?? "";
                        lt = Regex.Replace(lt, @"[\r\n\t]+", " ").Trim();
                        if (string.IsNullOrEmpty(lt)) continue;

                        var entry = new OcrLineEntry { Text = lt, HasBounds = false };
                        var wordsProp = ln.GetType().GetProperty("Words");
                        var words = wordsProp != null ? wordsProp.GetValue(ln, null) as System.Collections.IEnumerable : null;
                        if (words != null)
                        {
                            double left = double.PositiveInfinity, top = double.PositiveInfinity, right = -1, bottom = -1;
                            foreach (var word in words)
                            {
                                var rectProp = word.GetType().GetProperty("BoundingRect");
                                var rect = rectProp != null ? rectProp.GetValue(word, null) : null;
                                if (rect == null) continue;
                                var rectType = rect.GetType();
                                var wx = Convert.ToDouble(rectType.GetProperty("X").GetValue(rect, null));
                                var wy = Convert.ToDouble(rectType.GetProperty("Y").GetValue(rect, null));
                                var ww = Convert.ToDouble(rectType.GetProperty("Width").GetValue(rect, null));
                                var wh = Convert.ToDouble(rectType.GetProperty("Height").GetValue(rect, null));
                                if (wx < 0 || wy < 0 || ww <= 0 || wh <= 0) continue;
                                left = Math.Min(left, wx);
                                top = Math.Min(top, wy);
                                right = Math.Max(right, wx + ww);
                                bottom = Math.Max(bottom, wy + wh);
                            }
                            if (!double.IsInfinity(left) && right > left && bottom > top)
                            {
                                int fx = Math.Max(0, Math.Min(fullWidth - 1, offsetX + (int)Math.Floor(left / safeScaleX)));
                                int fy = Math.Max(0, Math.Min(fullHeight - 1, offsetY + (int)Math.Floor(top / safeScaleY)));
                                int fx2 = Math.Max(fx + 1, Math.Min(fullWidth, offsetX + (int)Math.Ceiling(right / safeScaleX)));
                                int fy2 = Math.Max(fy + 1, Math.Min(fullHeight, offsetY + (int)Math.Ceiling(bottom / safeScaleY)));
                                entry.X = fx;
                                entry.Y = fy;
                                entry.Width = fx2 - fx;
                                entry.Height = fy2 - fy;
                                entry.HasBounds = true;
                            }
                        }
                        entries.Add(entry);
                    }
                }
                status = "OK";
                return true;
            }
            catch (TimeoutException)
            {
                status = "OCR_TIMEOUT";
                return false;
            }
            catch
            {
                status = "OCR_ERROR";
                return false;
            }
            finally
            {
                try { if (sbmpDisp != null) sbmpDisp.Dispose(); } catch { }
                try { if (streamDisp != null) streamDisp.Dispose(); } catch { }
                try { if (ms != null) ms.Dispose(); } catch { }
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

        private static string GetWindowClassName(IntPtr hWnd)
        {
            if (hWnd == IntPtr.Zero) return "";
            var name = new StringBuilder(256);
            Native.GetClassName(hWnd, name, name.Capacity);
            return name.ToString();
        }

        // Every taskbar and desktop window of the Windows shell. File Explorer folders (CabinetWClass) belong to the
        // same process, so the exact class decides. A title proves nothing here: any app can be named "Search".
        private static bool IsTransientShellWindow(IntPtr hWnd)
        {
            if (!Regex.IsMatch(GetWindowClassName(hWnd), @"^(?:Shell_(?:Secondary)?TrayWnd|Progman|WorkerW|MSTaskSwWClass|NotifyIconOverflowWindow)$")) return false;
            try
            {
                using (var owner = Process.GetProcessById((int)GetWindowProcessId(hWnd)))
                {
                    return string.Equals(owner.ProcessName, "explorer", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch { return false; }
        }

        // The taskbar and the desktop often have no title. Their class name tells the app that nobody else is in front.
        private static string GetReportedTitle(IntPtr hWnd)
        {
            var title = GetWindowTitle(hWnd);
            return title.Length == 0 && IsTransientShellWindow(hWnd) ? GetWindowClassName(hWnd) : title;
        }

        private static long _focusSession;

        // An empty title says nothing about ownership. Only the desktop, the
        // shell's taskbars and our own browser process are safe handoff points.
        private static string WindowOwner(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || hwnd == Native.GetDesktopWindow() || hwnd == Native.GetShellWindow()) return "shell";
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0) return "unknown";
            if (hwnd == Native.FindWindow("Shell_TrayWnd", null) || hwnd == Native.FindWindow("Shell_SecondaryTrayWnd", null))
            {
                uint shellPid;
                Native.GetWindowThreadProcessId(Native.GetShellWindow(), out shellPid);
                if (shellPid == pid) return "shell";
            }
            if (IsTransientShellWindow(hwnd)) return "shell";
            if (GetVerifiedPoe2ForegroundWindow() == hwnd || (!IsOutOfReach((int)pid) && IsVerifiedPoe2Window(hwnd))) return "game";
            return pid.ToString();
        }

        private static string ForegroundOwner()
        {
            return WindowOwner(Native.GetForegroundWindow());
        }

        private static bool IsFocusHandoffAllowed(string front, long session, uint owner)
        {
            return (front == "shell" || front == "game" || front == owner.ToString())
                && session == Interlocked.Read(ref _focusSession);
        }

        private static bool IsTradeWindowTitle(string title)
        {
            return Regex.IsMatch(title, @"(Trade\s*[-–—]\s*Path of Exile|Path of Exile\s*2?\s*Trade)", RegexOptions.IgnoreCase);
        }

        private static bool CanReturnFocus(long session, uint owner, long popup)
        {
            return (popup == 0 || (Native.GetForegroundWindow().ToInt64() == popup
                    && IsTradeWindowTitle(GetWindowTitle(new IntPtr(popup)))))
                && IsFocusHandoffAllowed(ForegroundOwner(), session, owner)
                && !_inputClosed && !IsCurrentCommandStale(FocusBudgetMs);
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
                        if (IsPoeClientName(p.ProcessName)) return p;
                    }
                }
            }
            catch { }
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.MainWindowHandle == IntPtr.Zero) continue;
                    if (!IsPoeClientName(p.ProcessName)) continue;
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

        // Program file of a process. Unlike Process.MainModule this also works for a game that runs as administrator.
        private static string GetProcessImagePath(int pid)
        {
            var process = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
            if (process == IntPtr.Zero) return "";
            try
            {
                var path = new StringBuilder(1024);
                uint size = (uint)path.Capacity;
                return Native.QueryFullProcessImageName(process, 0, path, ref size) ? path.ToString() : "";
            }
            finally { Native.CloseHandle(process); }
        }

        private static bool RunsAsAdministrator(int pid)
        {
            var process = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
            if (process == IntPtr.Zero) return true;
            var token = IntPtr.Zero;
            try
            {
                int elevated;
                int needed;
                // Windows refuses a normal program this look at one that runs as administrator.
                if (!Native.OpenProcessToken(process, Native.TOKEN_QUERY, out token)) return true;
                return Native.GetTokenInformation(token, Native.TokenElevation, out elevated, sizeof(int), out needed) && elevated != 0;
            }
            finally
            {
                if (token != IntPtr.Zero) Native.CloseHandle(token);
                Native.CloseHandle(process);
            }
        }

        private static bool? _helperRunsAsAdministrator;

        // Windows silently drops the key presses that a normal program sends to one that runs as administrator.
        private static bool IsOutOfReach(int pid)
        {
            if (_helperRunsAsAdministrator == null)
            {
                using (var self = Process.GetCurrentProcess()) _helperRunsAsAdministrator = RunsAsAdministrator(self.Id);
            }
            return _helperRunsAsAdministrator == false && RunsAsAdministrator(pid);
        }

        private static string FindPoe2ExecutablePath()
        {
            var p = FindPoe2Process();
            if (p != null)
            {
                var path = GetProcessImagePath(p.Id);
                if (!string.IsNullOrEmpty(path)) return path;
            }
            foreach (var proc in Process.GetProcesses())
            {
                try
                {
                    if (IsPoeClientName(proc.ProcessName))
                    {
                        var path = GetProcessImagePath(proc.Id);
                        if (Regex.IsMatch(path, @"Path of Exile 2", RegexOptions.IgnoreCase))
                        {
                            return path;
                        }
                    }
                }
                catch { }
            }
            return "";
        }

        // The monitor a window is on, in real pixels ("left,top,width,height"). This process normally sees pixels
        // scaled by the Windows display setting, so it asks this one question without that scaling.
        // Read-only query: an exact game window in physical pixels, never its monitor.
        private static string DescribePoe2Window()
        {
            var hwnd = GetVerifiedPoe2ForegroundWindow();
            if (hwnd == IntPtr.Zero)
            {
                using (var game = FindPoe2Process())
                {
                    if (game == null) return "not-found";
                    hwnd = game.MainWindowHandle;
                }
            }
            if (hwnd == IntPtr.Zero || !Native.IsWindow(hwnd) || !Native.IsWindowVisible(hwnd)) return "not-found";
            if (Native.IsIconic(hwnd)) return "minimized";
            if (!IsWindowOnScreen(hwnd)) return "not-found";
            uint pid;
            if (Native.GetWindowThreadProcessId(hwnd, out pid) == 0 || pid == 0) return "not-found";
            try
            {
                using (var owner = Process.GetProcessById((int)pid))
                {
                    if (!IsPoeClientName(owner.ProcessName) || owner.MainWindowHandle != hwnd ||
                        !string.Equals(GetWindowTitle(hwnd), "Path of Exile 2", StringComparison.OrdinalIgnoreCase) ||
                        IsOutOfReach((int)pid)) return "not-found";
                }
            }
            catch { return "not-found"; }

            IntPtr before;
            try { before = Native.SetThreadDpiAwarenessContext(Native.DPI_PER_MONITOR_AWARE_V2); }
            catch (EntryPointNotFoundException) { return "not-found"; }
            if (before == IntPtr.Zero) return "not-found";
            try
            {
                Native.RECT rect;
                uint checkedPid;
                if (!Native.GetWindowRect(hwnd, out rect) || Native.IsIconic(hwnd) || !IsWindowOnScreen(hwnd) ||
                    Native.GetWindowThreadProcessId(hwnd, out checkedPid) == 0 || checkedPid != pid) return "not-found";
                long width = (long)rect.Right - rect.Left;
                long height = (long)rect.Bottom - rect.Top;
                if (width <= 0 || height <= 0 || width > int.MaxValue || height > int.MaxValue) return "not-found";
                return string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0},{1},{2},{3},{4}",
                    rect.Left, rect.Top, width, height, Native.GetForegroundWindow() == hwnd ? "1" : "0");
            }
            finally
            {
                Native.SetThreadDpiAwarenessContext(before);
            }
        }

        private static string GetMonitorArea(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || Native.IsIconic(hwnd)) return "minimized";
            var before = IntPtr.Zero;
            try { before = Native.SetThreadDpiAwarenessContext(Native.DPI_PER_MONITOR_AWARE_V2); } catch (EntryPointNotFoundException) { }
            try
            {
                var info = new Native.MONITORINFO { cbSize = Marshal.SizeOf(typeof(Native.MONITORINFO)) };
                if (!Native.GetMonitorInfo(Native.MonitorFromWindow(hwnd, Native.MONITOR_DEFAULTTONEAREST), ref info)) return "unknown";
                var area = info.rcMonitor;
                return string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0},{1},{2},{3}", area.Left, area.Top, area.Right - area.Left, area.Bottom - area.Top);
            }
            finally
            {
                if (before != IntPtr.Zero) Native.SetThreadDpiAwarenessContext(before);
            }
        }

        private static uint GetWindowProcessId(IntPtr hwnd)
        {
            uint pid;
            return Native.GetWindowThreadProcessId(hwnd, out pid) == 0 ? 0 : pid;
        }

        // A window list can change while it is read, so every walk through it has an end.
        private const int MaxWindowsInOrder = 10000;

        // The game check of POE_WINDOW, for one given window.
        private static bool IsVerifiedPoe2Window(IntPtr hwnd)
        {
            var pid = GetWindowProcessId(hwnd);
            if (pid == 0 || !string.Equals(GetWindowTitle(hwnd), "Path of Exile 2", StringComparison.OrdinalIgnoreCase)) return false;
            try
            {
                using (var owner = Process.GetProcessById((int)pid))
                {
                    return IsPoeClientName(owner.ProcessName) && owner.MainWindowHandle == hwnd;
                }
            }
            catch { return false; }
        }

        // The desktop is a window too, but it is below everything else.
        private static bool IsDesktopWindow(IntPtr hwnd)
        {
            var name = new StringBuilder(64);
            Native.GetClassName(hwnd, name, name.Capacity);
            return name.ToString() == "Progman" || name.ToString() == "WorkerW";
        }

        private static bool IsWindowBelow(IntPtr hwnd, IntPtr other)
        {
            for (int i = 0; other != IntPtr.Zero && i < MaxWindowsInOrder; i++)
            {
                other = Native.GetWindow(other, Native.GW_HWNDNEXT);
                if (other == hwnd) return true;
            }
            return false;
        }

        private static IntPtr FindNonOverlayWindowUnderPoint(int x, int y, uint overlayPid)
        {
            var hwnd = Native.GetTopWindow(IntPtr.Zero);
            for (int i = 0; hwnd != IntPtr.Zero && i < MaxWindowsInOrder; i++, hwnd = Native.GetWindow(hwnd, Native.GW_HWNDNEXT))
            {
                Native.RECT rect;
                if (!IsWindowOnScreen(hwnd) || GetWindowProcessId(hwnd) == overlayPid ||
                    (Native.GetWindowLongPtrSafe(hwnd, Native.GWL_EXSTYLE) & Native.WS_EX_TRANSPARENT) != 0 ||
                    !Native.GetWindowRect(hwnd, out rect) || rect.Right <= rect.Left || rect.Bottom <= rect.Top ||
                    x < rect.Left || x >= rect.Right || y < rect.Top || y >= rect.Bottom) continue;
                return hwnd;
            }
            return IntPtr.Zero;
        }

        // Read-only query ("x y overlayPid", in physical pixels): is the game the very first window under this point,
        // once the overlay itself is left out? Its rectangle alone does not tell, because another window can cover it.
        private static string DescribeWindowUnderPoint(string arg)
        {
            var fields = (arg ?? "").Split(' ');
            int x, y;
            uint overlayPid;
            if (fields.Length != 3 || !int.TryParse(fields[0], out x) || !int.TryParse(fields[1], out y) ||
                !uint.TryParse(fields[2], out overlayPid) || overlayPid == 0) return "{\"ok\":false,\"error\":\"bad-arguments\"}";
            IntPtr before;
            try { before = Native.SetThreadDpiAwarenessContext(Native.DPI_PER_MONITOR_AWARE_V2); }
            catch (EntryPointNotFoundException) { return "{\"ok\":false,\"error\":\"unsupported\"}"; }
            if (before == IntPtr.Zero) return "{\"ok\":false,\"error\":\"unsupported\"}";
            try
            {
                var hwnd = FindNonOverlayWindowUnderPoint(x, y, overlayPid);
                if (hwnd != IntPtr.Zero && IsVerifiedPoe2Window(hwnd))
                {
                    var pid = GetWindowProcessId(hwnd);
                    return IsOutOfReach((int)pid)
                        ? "{\"ok\":true,\"underPoint\":\"poe2-elevated\",\"hwnd\":" + hwnd.ToInt64() + ",\"pid\":" + pid + "}"
                        : "{\"ok\":true,\"underPoint\":\"poe2\",\"hwnd\":" + hwnd.ToInt64() + ",\"pid\":" + pid + "}";
                }
                return "{\"ok\":true,\"underPoint\":\"other\"}";
            }
            finally
            {
                Native.SetThreadDpiAwarenessContext(before);
            }
        }

        // "overlayHwnd overlayPid [x y]": moves only a window of the overlay itself, to right behind the app in front
        // (or the visible non-game window under the clicked backdrop point if the overlay still owns foreground).
        // That app then gets its clicks, and the overlay stays visible and clickable beside it. Never goes behind PoE 2 or desktop.
        private static string LowerOverlayBehindForeground(string arg)
        {
            var fields = (arg ?? "").Split(' ');
            ulong handle = 0;
            uint overlayPid = 0;
            int px = 0, py = 0;
            bool hasPoint = fields.Length == 4;
            bool isHex = fields[0].StartsWith("0x", StringComparison.OrdinalIgnoreCase);
            if ((fields.Length != 2 && !hasPoint) || !uint.TryParse(fields[1], out overlayPid) ||
                (hasPoint && (!int.TryParse(fields[2], out px) || !int.TryParse(fields[3], out py))) ||
                !ulong.TryParse(isHex ? fields[0].Substring(2) : fields[0],
                    isHex ? System.Globalization.NumberStyles.AllowHexSpecifier : System.Globalization.NumberStyles.None,
                    System.Globalization.CultureInfo.InvariantCulture, out handle)) return "{\"ok\":false,\"error\":\"bad-arguments\"}";
            var overlay = new IntPtr(unchecked((long)handle));
            if (overlay == IntPtr.Zero || overlayPid == 0 || GetWindowProcessId(overlay) != overlayPid) return "{\"ok\":false,\"error\":\"not-owned\"}";

            var before = IntPtr.Zero;
            try { before = Native.SetThreadDpiAwarenessContext(Native.DPI_PER_MONITOR_AWARE_V2); }
            catch (EntryPointNotFoundException) { }
            try
            {
                const uint orderOnly = Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE;
                if (!Native.SetWindowPos(overlay, Native.HWND_NOTOPMOST, 0, 0, 0, 0, orderOnly)) return "{\"ok\":false,\"error\":\"refused\"}";
                var fg = Native.GetForegroundWindow();
                if (hasPoint && (fg == IntPtr.Zero || fg == overlay || GetWindowProcessId(fg) == overlayPid))
                {
                    fg = FindNonOverlayWindowUnderPoint(px, py, overlayPid);
                }
                bool behind = fg != IntPtr.Zero && fg != overlay && GetWindowProcessId(fg) != overlayPid &&
                    !IsVerifiedPoe2Window(fg) && !IsDesktopWindow(fg) &&
                    // Once it is behind, moving it again would lift it over the other apps behind the one in front.
                    (IsWindowBelow(overlay, fg) || Native.SetWindowPos(overlay, fg, 0, 0, 0, 0, orderOnly));
                return "{\"ok\":true,\"lowered\":true,\"behindFg\":" + (behind ? "true" : "false") + "}";
            }
            finally
            {
                if (before != IntPtr.Zero) Native.SetThreadDpiAwarenessContext(before);
            }
        }

        // Path of Building for PoE 1 has nearly the same name and must not be taken for the PoE 2 one.
        private static bool IsPobForPoe2(string processName, string title)
        {
            return Regex.IsMatch(processName ?? "", @"^Path of Building.*PoE\s?2", RegexOptions.IgnoreCase) ||
                Regex.IsMatch(title ?? "", @"Path of Building \(PoE2\)", RegexOptions.IgnoreCase);
        }

        // With two of them open, the player works in the one in front.
        private static Process FindPobProcess()
        {
            Process first = null;
            var inFront = Native.GetForegroundWindow();
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.MainWindowHandle == IntPtr.Zero || !IsPobForPoe2(p.ProcessName, p.MainWindowTitle)) continue;
                    if (p.MainWindowHandle == inFront) return p;
                    first = first ?? p;
                }
                catch { }
            }
            return first;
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

        private static string ListBrowserWindowsDetailed()
        {
            var entries = new List<string>();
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
                        var title = GetWindowTitle(hWnd) ?? "";
                        var titleB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(title));
                        entries.Add(hWnd.ToInt64().ToString() + ":" + pid.ToString() + ":" + titleB64);
                    }
                }
                catch { }
                return true;
            }, IntPtr.Zero);
            return string.Join(",", entries);
        }

        private static string ClosePobByPid(string arg)
        {
            int pid;
            if (!int.TryParse((arg ?? "").Trim(), out pid) || pid <= 0) return "invalid";
            try
            {
                var p = Process.GetProcessById(pid);
                if (p.HasExited) return "already-closed";
                if (!IsPobForPoe2(p.ProcessName, p.MainWindowTitle)) return "not-pob";
                if (IsCurrentCommandStale(ClosePobQueueBudgetMs)) return "stale";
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
                if (!IsTradeWindowTitle(title))
                {
                    return "title-mismatch";
                }
                if (IsCurrentCommandStale(CloseBrowserBudgetMs)) return "stale";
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
                        dwExtraInfo = vk == Native.VK_C ? new IntPtr(Poe2ForegroundKeyWatcher.CopyMarker) : IntPtr.Zero
                    }
                }
            };
            return Native.SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Native.INPUT))) == 1;
        }

        // GGG's own client is PathOfExile.exe. Other stores add an ending, such as PathOfExileSteam.exe.
        // PoE 1 uses the same names, so callers must check the exact window title as well.
        private static bool IsPoeClientName(string processName)
        {
            return Regex.IsMatch(processName ?? "", @"^PathOfExile\w*$", RegexOptions.IgnoreCase);
        }

        // Key presses and window screenshots must only ever go to the actual foreground game: a program with the
        // name of a Path of Exile client, whose main window is in front and has the precise PoE 2 title.
        private static IntPtr GetVerifiedPoe2ForegroundWindow()
        {
            bool outOfReach;
            return GetVerifiedPoe2ForegroundWindow(out outOfReach);
        }

        // outOfReach: it is the game, but it runs as administrator and this helper does not.
        private static IntPtr GetVerifiedPoe2ForegroundWindow(out bool outOfReach)
        {
            outOfReach = false;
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
                    if (!IsPoeClientName(proc.ProcessName)) return IntPtr.Zero;
                    if (proc.MainWindowHandle != hwnd || !string.Equals(GetWindowTitle(hwnd), "Path of Exile 2", StringComparison.OrdinalIgnoreCase))
                        return IntPtr.Zero;
                    outOfReach = IsOutOfReach((int)pid);
                    return outOfReach ? IntPtr.Zero : hwnd;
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

        // The local hub accepts screenshots up to 5 MiB. A very detailed frame is made smaller instead of being rejected later.
        private const int MaxFramePngBytes = 5 * 1024 * 1024;

        private static byte[] EncodePngWithinLimit(System.Drawing.Bitmap bitmap, double scale)
        {
            for (int attempt = 0; attempt < 5; attempt++)
            {
                using (var resized = new System.Drawing.Bitmap(bitmap, Math.Max(1, (int)(bitmap.Width * scale)), Math.Max(1, (int)(bitmap.Height * scale))))
                using (var output = new MemoryStream())
                {
                    resized.Save(output, System.Drawing.Imaging.ImageFormat.Png);
                    if (output.Length <= MaxFramePngBytes) return output.ToArray();
                }
                scale *= 0.8;
            }
            return null;
        }

        private static string CapturePoe2ForegroundFrame(string identity)
        {
            var hwnd = GetVerifiedPoe2ForegroundWindow();
            if (hwnd == IntPtr.Zero || !IsExpectedPoe2Foreground(identity)) return "NOT_POE2_FOREGROUND";
            Native.RECT rect;
            if (!Native.GetWindowRect(hwnd, out rect)) return "CAPTURE_UNAVAILABLE";
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            if (width < 64 || height < 64 || width > 7680 || height > 4320) return "CAPTURE_UNAVAILABLE";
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

                var png = EncodePngWithinLimit(bitmap, Math.Min(1.0, Math.Min(1920.0 / width, 1080.0 / height)));
                if (GetVerifiedPoe2ForegroundWindow() != hwnd || !IsExpectedPoe2Foreground(identity)) return "NOT_POE2_FOREGROUND";
                return png == null ? "CAPTURE_UNAVAILABLE" : Convert.ToBase64String(png);
            }
        }

        internal struct CropRegion
        {
            public int X;
            public int Y;
            public int Width;
            public int Height;
        }

        // Mirrors computeAutoPauseCropRects in overlay/pause-guard.js so pause-banner,
        // left Stash/Vendor/Passive header, and right Inventory header stay resolution-independent
        // across 16:9 (1080p/1440p/4K), 21:9 (3440x1440), and 32:9 (5120x1440) ultrawide displays.
        internal static CropRegion[] ComputeAutoPauseCropRects(int width, int height)
        {
            if (width < 64 || height < 64) return new CropRegion[0];
            int refW = Math.Min(width, (int)Math.Round(height * 16.0 / 9.0, MidpointRounding.AwayFromZero));

            int pauseW = Math.Min(width, Math.Max(120, (int)Math.Round(refW * 0.68, MidpointRounding.AwayFromZero)));
            int pauseX = Math.Max(0, Math.Min(width - pauseW, (int)Math.Round((width - pauseW) / 2.0, MidpointRounding.AwayFromZero)));
            int pauseY = Math.Max(0, (int)Math.Round(height * 0.04, MidpointRounding.AwayFromZero));
            int pauseH = Math.Min(height - pauseY, Math.Max(120, (int)Math.Round(height * 0.72, MidpointRounding.AwayFromZero)));

            int leftW = Math.Min(width, Math.Max(100, (int)Math.Round(Math.Min(width * 0.42, Math.Max(width * 0.24, refW * 0.45)), MidpointRounding.AwayFromZero)));
            int leftH = Math.Min(height, Math.Max(80, (int)Math.Round(height * 0.34, MidpointRounding.AwayFromZero)));

            int rightW = Math.Min(width, Math.Max(80, (int)Math.Round(Math.Min(width * 0.30, Math.Max(width * 0.20, refW * 0.32)), MidpointRounding.AwayFromZero)));
            int rightX = Math.Max(0, width - rightW);
            int rightH = Math.Min(height, Math.Max(64, (int)Math.Round(height * 0.22, MidpointRounding.AwayFromZero)));

            return new CropRegion[]
            {
                new CropRegion { X = pauseX, Y = pauseY, Width = pauseW, Height = pauseH },
                new CropRegion { X = 0, Y = 0, Width = leftW, Height = leftH },
                new CropRegion { X = rightX, Y = 0, Width = rightW, Height = rightH }
            };
        }

        private static string GetFocusHandoffState(string overlayHwndArg)
        {
            IntPtr fg = Native.GetForegroundWindow();
            uint fgPid = 0;
            if (fg != IntPtr.Zero) Native.GetWindowThreadProcessId(fg, out fgPid);
            string noAct = "-";
            long rawHwnd;
            if (!string.IsNullOrEmpty(overlayHwndArg) && long.TryParse(overlayHwndArg.Trim(), out rawHwnd) && rawHwnd != 0)
            {
                IntPtr oh = new IntPtr(rawHwnd);
                if (Native.IsWindow(oh))
                {
                    long exStyle = Native.GetWindowLongPtrSafe(oh, Native.GWL_EXSTYLE);
                    noAct = (exStyle & Native.WS_EX_NOACTIVATE) != 0 ? "1" : "0";
                }
            }
            return string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:x}:{1}|{2}", fg.ToInt64(), fgPid, noAct);
        }

        private static string CaptureAndOcrPauseScreen(string expectedIdentity)
        {
            IntPtr previousDpi = IntPtr.Zero;
            try { previousDpi = Native.SetThreadDpiAwarenessContext(Native.DPI_PER_MONITOR_AWARE_V2); }
            catch (EntryPointNotFoundException) { }
            try
            {
                IntPtr hwnd = GetVerifiedPoe2ForegroundWindow();
                if (hwnd == IntPtr.Zero || Native.GetForegroundWindow() != hwnd) return "NOT_POE2_FOREGROUND";
                string identity = GetVerifiedPoe2ForegroundIdentity();
                if (string.IsNullOrEmpty(identity)) return "NOT_POE2_FOREGROUND";
                if (!string.IsNullOrEmpty(expectedIdentity) && !string.Equals(expectedIdentity.Trim(), identity, StringComparison.Ordinal))
                    return "NOT_POE2_FOREGROUND";

                Native.RECT bounds;
                if (!Native.GetWindowRect(hwnd, out bounds)) return "CAPTURE_UNAVAILABLE";
                int width = bounds.Right - bounds.Left;
                int height = bounds.Bottom - bounds.Top;
                if (width < 64 || height < 64 || width > 7680 || height > 4320 || (long)width * height > 16777216L)
                    return "CAPTURE_UNAVAILABLE";

                var image = new System.Drawing.Bitmap(width, height, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
                int bitmapRefs = 2;
                Action releaseBitmap = () =>
                {
                    if (Interlocked.Decrement(ref bitmapRefs) == 0)
                    {
                        try { image.Dispose(); } catch { }
                    }
                };
                bool handedToWorker = false;
                try
                {
                    if (Native.GetForegroundWindow() != hwnd || GetVerifiedPoe2ForegroundWindow() != hwnd || !IsExpectedPoe2Foreground(identity))
                        return "NOT_POE2_FOREGROUND";

                    bool captured = false;
                    var capThread = new Thread(() =>
                    {
                        try
                        {
                            using (var graphics = System.Drawing.Graphics.FromImage(image))
                            {
                                IntPtr hdc = graphics.GetHdc();
                                try { captured = Native.PrintWindow(hwnd, hdc, 2); }
                                finally { graphics.ReleaseHdc(hdc); }
                            }
                        }
                        catch
                        {
                            captured = false;
                        }
                        finally
                        {
                            releaseBitmap();
                        }
                    });
                    capThread.IsBackground = true;
                    handedToWorker = true;
                    capThread.Start();
                    if (!capThread.Join(900))
                        return "CAPTURE_UNAVAILABLE";
                    if (!captured || Native.GetForegroundWindow() != hwnd || !IsExpectedPoe2Foreground(identity))
                        return "NOT_POE2_FOREGROUND";

                    int first = image.GetPixel(0, 0).ToArgb();
                    bool varied = false;
                    for (int y = 1; y < 8 && !varied; y++)
                        for (int x = 1; x < 8 && !varied; x++)
                            varied = image.GetPixel(x * (width - 1) / 8, y * (height - 1) / 8).ToArgb() != first;
                    if (!varied) return "CAPTURE_UNAVAILABLE";
                    if (Native.GetForegroundWindow() != hwnd || !IsExpectedPoe2Foreground(identity)) return "NOT_POE2_FOREGROUND";

                    CropRegion[] crops = ComputeAutoPauseCropRects(width, height);
                    var merged = new List<WinRtOcrHelper.OcrLineEntry>();
                    bool pauseBannerOk = false;
                    bool leftPanelOk = false;
                    bool rightPanelOk = false;
                    int attemptedCrops = 0;
                    int succeededCrops = 0;
                    string lastErr = "OCR_UNAVAILABLE";

                    for (int ci = 0; ci < crops.Length; ci++)
                    {
                        CropRegion c = crops[ci];
                        if (c.Width < 16 || c.Height < 16) continue;
                        attemptedCrops++;
                        var rect = new System.Drawing.Rectangle(c.X, c.Y, c.Width, c.Height);
                        double scale = Math.Min(1.0, Math.Min(1280.0 / c.Width, 960.0 / c.Height));
                        int dstW = Math.Max(1, (int)Math.Round(c.Width * scale));
                        int dstH = Math.Max(1, (int)Math.Round(c.Height * scale));
                        double scaleX = (double)dstW / c.Width;
                        double scaleY = (double)dstH / c.Height;

                        byte[] pngBytes;
                        using (var cropped = image.Clone(rect, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
                        {
                            if (dstW != c.Width || dstH != c.Height)
                            {
                                using (var resized = new System.Drawing.Bitmap(cropped, dstW, dstH))
                                using (var ms = new MemoryStream())
                                {
                                    resized.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                                    pngBytes = ms.ToArray();
                                }
                            }
                            else
                            {
                                using (var ms = new MemoryStream())
                                {
                                    cropped.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                                    pngBytes = ms.ToArray();
                                }
                            }
                        }

                        List<WinRtOcrHelper.OcrLineEntry> regionLines;
                        string status;
                        if (WinRtOcrHelper.RecognizePngBytes(pngBytes, c.X, c.Y, scaleX, scaleY, width, height, out regionLines, out status))
                        {
                            succeededCrops++;
                            if (ci == 0) pauseBannerOk = true;
                            if (ci == 1) leftPanelOk = true;
                            if (ci == 2) rightPanelOk = true;
                            for (int li = 0; li < regionLines.Count; li++)
                            {
                                WinRtOcrHelper.OcrLineEntry cand = regionLines[li];
                                bool dup = false;
                                if (cand.HasBounds)
                                {
                                    for (int mi = 0; mi < merged.Count; mi++)
                                    {
                                        WinRtOcrHelper.OcrLineEntry ex = merged[mi];
                                        if (ex.HasBounds &&
                                            Math.Abs(ex.Y - cand.Y) <= 12 &&
                                            Math.Abs(ex.X - cand.X) <= 40 &&
                                            string.Equals(ex.Text, cand.Text, StringComparison.OrdinalIgnoreCase))
                                        {
                                            dup = true;
                                            break;
                                        }
                                    }
                                }
                                if (!dup && merged.Count < 160) merged.Add(cand);
                            }
                        }
                        else
                        {
                            lastErr = status;
                        }
                    }

                    if (Native.GetForegroundWindow() != hwnd || !IsExpectedPoe2Foreground(identity)) return "NOT_POE2_FOREGROUND";
                    // Require ALL three crops (pauseBanner, leftPanel, and rightPanel) to succeed so a partial
                    // OCR failure never treats an open Inventory/panel or pause banner as unpaused combat.
                    bool allCropsOk = pauseBannerOk && leftPanelOk && rightPanelOk && attemptedCrops == crops.Length && succeededCrops == attemptedCrops;
                    if (!allCropsOk) return lastErr;
                    if (merged.Count == 0)
                    {
                        return string.Format(System.Globalization.CultureInfo.InvariantCulture, "CAPTURE_OCR_EMPTY|{0}|{1}x{2}", identity, width, height);
                    }

                    var sb = new StringBuilder();
                    for (int i = 0; i < merged.Count; i++)
                    {
                        WinRtOcrHelper.OcrLineEntry e = merged[i];
                        if (i > 0) sb.Append('\n');
                        if (e.HasBounds)
                        {
                            sb.AppendFormat(System.Globalization.CultureInfo.InvariantCulture, "{0},{1},{2},{3}\t{4}", e.X, e.Y, e.Width, e.Height, e.Text);
                        }
                        else
                        {
                            sb.Append("-\t");
                            sb.Append(e.Text);
                        }
                    }
                    string b64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
                    return string.Format(System.Globalization.CultureInfo.InvariantCulture, "CAPTURE_OCR_OK|{0}|{1}x{2}|{3}", identity, width, height, b64);
                }
                finally
                {
                    if (!handedToWorker) releaseBitmap();
                    releaseBitmap();
                }
            }
            catch
            {
                return "CAPTURE_UNAVAILABLE";
            }
            finally
            {
                if (previousDpi != IntPtr.Zero)
                {
                    try { Native.SetThreadDpiAwarenessContext(previousDpi); } catch { }
                }
            }
        }

        private static bool DispatchCopyChord(bool includeAlt, string identity)
        {
            if (!IsExpectedPoe2Foreground(identity)) return false;
            // Refuse to dispatch if non-allowed modifiers are physically held (never release user-held keys!)
            if (!includeAlt && (IsKeyPhysicallyDown(Native.VK_LMENU) || IsKeyPhysicallyDown(Native.VK_RMENU))) return false;
            if (IsKeyPhysicallyDown(Native.VK_LSHIFT) || IsKeyPhysicallyDown(Native.VK_RSHIFT)) return false;

            // Never inject synthetic LCtrl while physical Ctrl is already down, AND re-verify immediately before VK_C
            // so a millisecond Ctrl-release race can never send a bare 'C' keypress!
            bool ctrlHeldBefore = IsKeyPhysicallyDown(Native.VK_LCONTROL) || IsKeyPhysicallyDown(Native.VK_RCONTROL);
            bool lAltHeldBefore = IsKeyPhysicallyDown(Native.VK_LMENU);
            bool rAltHeldBefore = IsKeyPhysicallyDown(Native.VK_RMENU);
            bool pressedLCtrl = false;
            bool pressedLAlt = false;
            try
            {
                if (!ctrlHeldBefore)
                {
                    if (!IsExpectedPoe2Foreground(identity) || !SendKeyEvent(Native.VK_LCONTROL, false)) return false;
                    pressedLCtrl = true;
                    SleepWithMessagePump(14);
                }

                if (includeAlt && !lAltHeldBefore && !rAltHeldBefore)
                {
                    if (!IsExpectedPoe2Foreground(identity) || !SendKeyEvent(Native.VK_LMENU, false)) return false;
                    pressedLAlt = true;
                    SleepWithMessagePump(12);
                }

                // Final race guard: if physical Ctrl was released in the millisecond before C, press synthetic LCtrl now
                // (and unconditionally release it in finally!).
                if (!pressedLCtrl && !IsKeyPhysicallyDown(Native.VK_LCONTROL) && !IsKeyPhysicallyDown(Native.VK_RCONTROL))
                {
                    if (!IsExpectedPoe2Foreground(identity) || !SendKeyEvent(Native.VK_LCONTROL, false)) return false;
                    pressedLCtrl = true;
                    SleepWithMessagePump(12);
                }

                if (!IsExpectedPoe2Foreground(identity)) return false;
                if (!SendKeyEvent(Native.VK_C, false)) return false;
                SleepWithMessagePump(20);
                SendKeyEvent(Native.VK_C, true);
                SleepWithMessagePump(12);
                return IsExpectedPoe2Foreground(identity);
            }
            finally
            {
                // UNCONDITIONALLY release every synthetic key WE injected!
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
        private static ClipboardSnapshotResult _pendingRecoverySnapshot = null;
        private static uint _pendingRecoveryExpectedSeq = 0;
        private static bool _pendingRecoveryVerifyByOwner = false;
        // Clipboard sequence number right after this helper itself last changed the clipboard (0 = never).
        private static uint _ownClipboardSequence = 0;
        private static long _currentCommandEnqueuedTimestamp = 0;
        // Set as soon as the app closes our input, which means it is quitting.
        private static volatile bool _inputClosed = false;

        // Commands that press keys or change windows. They are never started once the app is quitting.
        private static readonly HashSet<string> ActionCommands = new HashSet<string>(StringComparer.Ordinal)
        {
            "WATCH_POE2_KEY", "FOCUS_POE", "FOCUS_POB", "CLOSE_BROWSER_HWND", "CLOSE_POB_PID", "COPY_ITEM", "COPY", "PAUSE", "CHAT",
            "LOWER_OVERLAY_BEHIND_FG"
        };

        private sealed class QueuedCommand
        {
            public string Line;
            public long EnqueuedTimestamp;
        }

        private static long ElapsedMsSince(long startTimestamp)
        {
            if (startTimestamp <= 0) return 0;
            long delta = Stopwatch.GetTimestamp() - startTimestamp;
            if (delta <= 0) return 0;
            return (long)(delta * 1000.0 / Stopwatch.Frequency);
        }

        // The app stops waiting for an answer after a fixed time. Each budget below ends before that, so
        // a command that waited too long in the queue is dropped instead of acting on its own later.
        private const int FocusBudgetMs = 600;
        private const int WindowOrderBudgetMs = 600;
        private const int CloseBrowserBudgetMs = 800;
        private const int ClosePobQueueBudgetMs = 700;
        private const int CopyBudgetMs = 900;

        private static bool IsCurrentCommandStale(int budgetMs)
        {
            return _currentCommandEnqueuedTimestamp > 0 && ElapsedMsSince(_currentCommandEnqueuedTimestamp) >= budgetMs;
        }

        // When this process started, on the Stopwatch clock.
        private static long GetProcessStartTimestamp()
        {
            var now = Stopwatch.GetTimestamp();
            try
            {
                using (var self = Process.GetCurrentProcess())
                {
                    var ageMs = (DateTime.Now - self.StartTime).TotalMilliseconds;
                    if (ageMs > 0 && ageMs < 60000) return Math.Max(1, now - (long)(ageMs * Stopwatch.Frequency / 1000.0));
                }
            }
            catch { }
            return now;
        }

        internal enum ClipboardRestoreOutcome
        {
            Restored = 0,
            ExternallyChanged = 1,
            RetryableFailure = 2
        }

        private static void PumpClipboardMessages()
        {
            try
            {
                Native.MSG msg;
                int guard = 0;
                while (guard < 64 && Native.PeekMessage(out msg, IntPtr.Zero, 0, 0, Native.PM_REMOVE))
                {
                    Native.TranslateMessage(ref msg);
                    Native.DispatchMessage(ref msg);
                    guard++;
                }
            }
            catch { }
        }

        private static void SleepWithMessagePump(int totalMs)
        {
            if (totalMs <= 0)
            {
                PumpClipboardMessages();
                return;
            }
            var sw = Stopwatch.StartNew();
            PumpClipboardMessages();
            while (sw.ElapsedMilliseconds < totalMs)
            {
                int rem = totalMs - (int)sw.ElapsedMilliseconds;
                if (rem <= 0) break;
                Thread.Sleep(Math.Min(8, rem));
                PumpClipboardMessages();
            }
        }

        private static void ReleaseClipboardOwnerHwnd()
        {
            if (_clipboardOwnerHwnd != IntPtr.Zero)
            {
                try { PumpClipboardMessages(); } catch { }
                try { Native.DestroyWindow(_clipboardOwnerHwnd); } catch { }
                _clipboardOwnerHwnd = IntPtr.Zero;
            }
        }

        private static bool TryFlushPendingClipboardRecovery()
        {
            if (_pendingRecoverySnapshot == null) return true;
            var outcome = RestoreClipboardFormatsIfUnchanged(_pendingRecoverySnapshot, _pendingRecoveryExpectedSeq, _pendingRecoveryVerifyByOwner);
            if (outcome == ClipboardRestoreOutcome.Restored || outcome == ClipboardRestoreOutcome.ExternallyChanged)
            {
                _pendingRecoverySnapshot = null;
                _pendingRecoveryExpectedSeq = 0;
                _pendingRecoveryVerifyByOwner = false;
                return true;
            }
            return false;
        }

        // "<sequence number>,<1 when this helper put the present content there>,<1 while the player's own content still has to be put back>"
        private static string DescribeClipboard()
        {
            var sequence = Native.GetClipboardSequenceNumber();
            return sequence.ToString() + "," +
                (sequence != 0 && sequence == _ownClipboardSequence ? "1" : "0") + "," +
                (_pendingRecoverySnapshot != null ? "1" : "0");
        }

        private static void RememberOwnClipboardWrite(IntPtr owner)
        {
            uint sequence;
            bool ownedByHelper;
            if (CapturePostCloseClipboardSequence(owner, out sequence, out ownedByHelper))
            {
                if (ownedByHelper) _ownClipboardSequence = sequence;
            }
            else if (Native.GetClipboardOwner() == owner)
            {
                _ownClipboardSequence = Native.GetClipboardSequenceNumber();
            }
        }

        private static bool CapturePostCloseClipboardSequence(IntPtr owner, out uint seqAfterClose, out bool ownedByHelper)
        {
            seqAfterClose = 0;
            ownedByHelper = false;
            PumpClipboardMessages();
            // Re-open clipboard AFTER CloseClipboard() finishes so Windows completes any post-close
            // sequence increment and delayed format synthesis, then read sequence + ownership atomically!
            for (int attempt = 0; attempt < 8; attempt++)
            {
                if (Native.OpenClipboard(owner))
                {
                    try
                    {
                        ownedByHelper = Native.GetClipboardOwner() == owner;
                        seqAfterClose = Native.GetClipboardSequenceNumber();
                        return true;
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                SleepWithMessagePump(10);
            }
            ownedByHelper = false;
            seqAfterClose = 0;
            return false;
        }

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
            const ulong MaxTotalBytes = 80UL * 1024UL * 1024UL; // 80 MiB safety cap (fits full 4K screenshots even with both DIB + DIBV5 preserved independently)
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
                        bool sawBitmap = false;
                        bool sawDib = false;
                        uint seqInsideLock = Native.GetClipboardSequenceNumber();
                        uint fmt = Native.EnumClipboardFormats(0);
                        while (fmt != 0)
                        {
                            totalFormatCount++;
                            if (fmt == CF_PALETTE)
                            {
                                // HPALETTE GDI handles cannot be backed up via GlobalLock -> fail closed!
                                complete = false;
                            }
                            else if (fmt == CF_BITMAP)
                            {
                                sawBitmap = true;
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
                        if (sawBitmap && !sawDib)
                        {
                            // A DIB-less bitmap cannot be faithfully reconstructed from HGLOBAL formats alone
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
                SleepWithMessagePump(10);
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

        private static bool WriteClipboardTextWithRetry(string text, uint expectedPreSeq, out uint seqAfterWrite, out string failReason, out bool clipboardModified, out bool verifyInconclusive)
        {
            seqAfterWrite = 0;
            failReason = "clipboard-busy";
            clipboardModified = false;
            verifyInconclusive = false;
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
                    SleepWithMessagePump(10);
                    continue;
                }
                IntPtr hExcl = _cfExcludeMonitor != 0 ? AllocHGlobalFromBytes(zeroDword) : IntPtr.Zero;
                IntPtr hHist = _cfCanIncludeHistory != 0 ? AllocHGlobalFromBytes(zeroDword) : IntPtr.Zero;
                IntPtr hCloud = _cfCanUploadCloud != 0 ? AllocHGlobalFromBytes(zeroDword) : IntPtr.Zero;
                bool textTransferred = false, exclTransferred = false, histTransferred = false, cloudTransferred = false;

                if (Native.OpenClipboard(owner))
                {
                    bool writeSucceeded = false;
                    bool abortImmediately = false;
                    try
                    {
                        // Validate original clipboard sequence atomically INSIDE the clipboard lock before emptying!
                        if (Native.GetClipboardSequenceNumber() != expectedPreSeq)
                        {
                            failReason = "clipboard-changed";
                            abortImmediately = true;
                        }
                        else if (Native.EmptyClipboard())
                        {
                            clipboardModified = true;
                            if (Native.SetClipboardData(Native.CF_UNICODETEXT, hText) != IntPtr.Zero)
                            {
                                textTransferred = true;
                                if (hExcl != IntPtr.Zero && Native.SetClipboardData(_cfExcludeMonitor, hExcl) != IntPtr.Zero) exclTransferred = true;
                                if (hHist != IntPtr.Zero && Native.SetClipboardData(_cfCanIncludeHistory, hHist) != IntPtr.Zero) histTransferred = true;
                                if (hCloud != IntPtr.Zero && Native.SetClipboardData(_cfCanUploadCloud, hCloud) != IntPtr.Zero) cloudTransferred = true;
                                writeSucceeded = true;
                            }
                            else
                            {
                                failReason = "clipboard-write-failed";
                                abortImmediately = true;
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
                    if (writeSucceeded)
                    {
                        bool stillOwned;
                        bool seqVerified = CapturePostCloseClipboardSequence(owner, out seqAfterWrite, out stillOwned);
                        if (!seqVerified)
                        {
                            verifyInconclusive = true;
                            failReason = "clipboard-busy";
                            return false;
                        }
                        if (!stillOwned)
                        {
                            failReason = "clipboard-changed";
                            ReleaseClipboardOwnerHwnd();
                            return false;
                        }
                        _ownClipboardSequence = seqAfterWrite;
                        failReason = "";
                        return true;
                    }
                    if (abortImmediately)
                    {
                        if (clipboardModified)
                        {
                            bool stillOwned;
                            bool seqVerified = CapturePostCloseClipboardSequence(owner, out seqAfterWrite, out stillOwned);
                            if (!seqVerified)
                            {
                                verifyInconclusive = true;
                            }
                            else if (!stillOwned)
                            {
                                failReason = "clipboard-changed";
                                ReleaseClipboardOwnerHwnd();
                            }
                        }
                        return false;
                    }
                }
                else
                {
                    if (hText != IntPtr.Zero) try { Native.GlobalFree(hText); } catch { }
                    if (hExcl != IntPtr.Zero) try { Native.GlobalFree(hExcl); } catch { }
                    if (hHist != IntPtr.Zero) try { Native.GlobalFree(hHist); } catch { }
                    if (hCloud != IntPtr.Zero) try { Native.GlobalFree(hCloud); } catch { }
                }
                SleepWithMessagePump(10);
            }
            return false;
        }

        private static ClipboardRestoreOutcome RestoreClipboardFormatsIfUnchanged(ClipboardSnapshotResult snapshot, uint expectedSeq, bool verifyByOwner = false)
        {
            if (snapshot == null || !snapshot.Complete) return ClipboardRestoreOutcome.RetryableFailure;
            var owner = GetClipboardOwnerHwnd();
            if (owner == IntPtr.Zero)
            {
                KeepForClipboardRecovery(snapshot, expectedSeq, verifyByOwner);
                return ClipboardRestoreOutcome.RetryableFailure;
            }
            var formats = (snapshot.WasEmpty || snapshot.Formats == null)
                ? new List<KeyValuePair<uint, byte[]>>()
                : snapshot.Formats;

            for (int attempt = 0; attempt < 20; attempt++)
            {
                PumpClipboardMessages();
                // Pre-allocate ALL format buffers BEFORE acquiring/emptying clipboard so allocation failure never silently drops formats!
                var prepared = new List<KeyValuePair<uint, IntPtr>>(formats.Count);
                bool allocOk = true;
                for (int i = 0; i < formats.Count; i++)
                {
                    IntPtr hMem = AllocHGlobalFromBytes(formats[i].Value);
                    if (hMem == IntPtr.Zero)
                    {
                        allocOk = false;
                        break;
                    }
                    prepared.Add(new KeyValuePair<uint, IntPtr>(formats[i].Key, hMem));
                }
                if (!allocOk)
                {
                    for (int i = 0; i < prepared.Count; i++)
                    {
                        try { Native.GlobalFree(prepared[i].Value); } catch { }
                    }
                    SleepWithMessagePump(12);
                    continue;
                }

                var transferred = new bool[prepared.Count];
                bool allWritten = false;
                bool sequenceMismatch = false;
                bool emptiedInAttempt = false;
                if (Native.OpenClipboard(owner))
                {
                    try
                    {
                        // Check post-close sequence number (or owner when post-write check hit contention) atomically INSIDE the clipboard lock!
                        bool externallyModified = verifyByOwner
                            ? (Native.GetClipboardOwner() != owner)
                            : (Native.GetClipboardSequenceNumber() != expectedSeq);
                        if (externallyModified)
                        {
                            sequenceMismatch = true;
                        }
                        else if (Native.EmptyClipboard())
                        {
                            emptiedInAttempt = true;
                            allWritten = true;
                            for (int i = 0; i < prepared.Count; i++)
                            {
                                if (Native.SetClipboardData(prepared[i].Key, prepared[i].Value) != IntPtr.Zero)
                                {
                                    transferred[i] = true;
                                }
                                else
                                {
                                    allWritten = false;
                                }
                            }
                        }
                    }
                    finally
                    {
                        Native.CloseClipboard();
                        for (int i = 0; i < prepared.Count; i++)
                        {
                            if (!transferred[i] && prepared[i].Value != IntPtr.Zero)
                            {
                                try { Native.GlobalFree(prepared[i].Value); } catch { }
                            }
                        }
                    }
                    if (sequenceMismatch)
                    {
                        ReleaseClipboardOwnerHwnd();
                        return ClipboardRestoreOutcome.ExternallyChanged;
                    }
                    if (allWritten)
                    {
                        RememberOwnClipboardWrite(owner);
                        ReleaseClipboardOwnerHwnd();
                        return ClipboardRestoreOutcome.Restored;
                    }
                    if (emptiedInAttempt)
                    {
                        bool stillOwned;
                        uint postSeq;
                        bool seqVerified = CapturePostCloseClipboardSequence(owner, out postSeq, out stillOwned);
                        if (seqVerified && !stillOwned)
                        {
                            ReleaseClipboardOwnerHwnd();
                            return ClipboardRestoreOutcome.ExternallyChanged;
                        }
                        if (seqVerified)
                        {
                            expectedSeq = postSeq;
                            verifyByOwner = false;
                        }
                        else
                        {
                            expectedSeq = 0;
                            verifyByOwner = true;
                        }
                    }
                }
                else
                {
                    for (int i = 0; i < prepared.Count; i++)
                    {
                        try { Native.GlobalFree(prepared[i].Value); } catch { }
                    }
                }
                SleepWithMessagePump(12);
            }
            KeepForClipboardRecovery(snapshot, expectedSeq, verifyByOwner);
            return ClipboardRestoreOutcome.RetryableFailure;
        }

        // The main loop keeps retrying this snapshot until it is back on the clipboard or something newer replaced it.
        private static void KeepForClipboardRecovery(ClipboardSnapshotResult snapshot, uint expectedSeq, bool verifyByOwner)
        {
            _pendingRecoverySnapshot = snapshot;
            _pendingRecoveryExpectedSeq = expectedSeq;
            _pendingRecoveryVerifyByOwner = verifyByOwner;
        }

        // Windows 10 draws the region picker in ScreenClippingHost, which has no other window. Windows 11
        // draws it in SnippingTool (older builds: ScreenSketch), which can also have an editor window open.
        private static readonly string[] SnipProcessNames = { "ScreenClippingHost", "SnippingTool", "ScreenSketch" };

        // True only while the region picker is open, not for the Snipping Tool editor window.
        private static bool IsSnipToolProcessActive()
        {
            var snipPids = new Dictionary<uint, bool>();
            foreach (var name in SnipProcessNames)
            {
                try
                {
                    foreach (var p in Process.GetProcessesByName(name))
                    {
                        using (p) { snipPids[(uint)p.Id] = name == "ScreenClippingHost"; }
                    }
                }
                catch { }
            }
            if (snipPids.Count == 0) return false;
            bool found = false;
            Native.EnumWindows((hWnd, lParam) =>
            {
                uint pid;
                bool pickerOnly;
                Native.GetWindowThreadProcessId(hWnd, out pid);
                if (snipPids.TryGetValue(pid, out pickerOnly) && IsWindowOnScreen(hWnd) && (pickerOnly || IsSnipOverlayWindow(hWnd))) found = true;
                return !found;
            }, IntPtr.Zero);
            return found;
        }

        private static bool IsWindowOnScreen(IntPtr hWnd)
        {
            if (!Native.IsWindowVisible(hWnd) || Native.IsIconic(hWnd)) return false;
            // A suspended Store app keeps "visible" windows that Windows does not draw.
            int cloaked;
            return Native.DwmGetWindowAttribute(hWnd, Native.DWMWA_CLOAKED, out cloaked, sizeof(int)) != 0 || cloaked == 0;
        }

        private static bool IsSnipOverlayWindow(IntPtr hWnd)
        {
            if (Regex.IsMatch(GetWindowTitle(hWnd), @"^(?:Snipping Tool Overlay|Screen Snipping|Screen Clipping)$", RegexOptions.IgnoreCase)) return true;

            // Window titles are translated, so other languages are recognized by shape: a topmost or
            // borderless window that covers a whole monitor (give or take a pixel of display scaling).
            const int Slack = 2;
            Native.RECT rect;
            var info = new Native.MONITORINFO { cbSize = Marshal.SizeOf(typeof(Native.MONITORINFO)) };
            if (!Native.GetWindowRect(hWnd, out rect) ||
                !Native.GetMonitorInfo(Native.MonitorFromWindow(hWnd, Native.MONITOR_DEFAULTTONEAREST), ref info)) return false;
            bool coversMonitor = rect.Left <= info.rcMonitor.Left + Slack && rect.Top <= info.rcMonitor.Top + Slack &&
                rect.Right >= info.rcMonitor.Right - Slack && rect.Bottom >= info.rcMonitor.Bottom - Slack;
            bool topmost = (Native.GetWindowLong(hWnd, Native.GWL_EXSTYLE) & Native.WS_EX_TOPMOST) != 0;
            bool hasCaption = (Native.GetWindowLong(hWnd, Native.GWL_STYLE) & Native.WS_CAPTION) == Native.WS_CAPTION;
            return coversMonitor && (topmost || !hasCaption);
        }

        private static string SendInstantChatCommand(string payload)
        {
            if (!TryFlushPendingClipboardRecovery())
            {
                return "clipboard-recovery-pending";
            }
            var enqueuedTs = _currentCommandEnqueuedTimestamp;
            const int MaxChatBudgetMs = 1200;
            Func<bool> isChatExpired = () => enqueuedTs > 0 && ElapsedMsSince(enqueuedTs) >= MaxChatBudgetMs;
            if (isChatExpired()) return "stale";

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
                if (isChatExpired()) return "stale";
                SleepWithMessagePump(12);
                waited += 12;
            }
            if (isChatExpired()) return "stale";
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
            var helperOwner = GetClipboardOwnerHwnd();
            uint seqAfterWrite;
            string writeFailReason;
            bool clipboardModified;
            bool verifyInconclusive;
            if (!WriteClipboardTextWithRetry(cmd, prevSnapshot.Sequence, out seqAfterWrite, out writeFailReason, out clipboardModified, out verifyInconclusive))
            {
                if (clipboardModified && !string.Equals(writeFailReason, "clipboard-changed", StringComparison.Ordinal))
                {
                    var failRestore = RestoreClipboardFormatsIfUnchanged(prevSnapshot, seqAfterWrite, verifyInconclusive);
                    if (failRestore == ClipboardRestoreOutcome.RetryableFailure) return "clipboard-restore-failed";
                    if (failRestore == ClipboardRestoreOutcome.ExternallyChanged) return "clipboard-changed";
                    return verifyInconclusive ? "clipboard-busy" : "clipboard-write-failed";
                }
                return string.IsNullOrEmpty(writeFailReason) ? "clipboard-busy" : writeFailReason;
            }

            bool ctrlDown = false;
            bool dispatched = false;
            bool shouldRestore = true;
            string resultStatus = "sent";
            Func<bool> isStagedClipboardIntact = () =>
                Native.GetClipboardSequenceNumber() == seqAfterWrite &&
                Native.GetClipboardOwner() == helperOwner;
            try
            {
                do
                {
                    if (!IsExpectedPoe2Foreground(identity)) { resultStatus = "focus-lost-after-copy"; break; }
                    if (isChatExpired()) { resultStatus = "stale"; break; }
                    if (!isStagedClipboardIntact()) { shouldRestore = false; resultStatus = "clipboard-changed"; break; }
                    if (!SendKeyEvent(Native.VK_RETURN, false)) { resultStatus = "input-blocked"; break; }
                    SleepWithMessagePump(8);
                    SendKeyEvent(Native.VK_RETURN, true);
                    SleepWithMessagePump(20);

                    if (!IsExpectedPoe2Foreground(identity)) { resultStatus = "focus-lost-after-copy"; break; }
                    if (isChatExpired()) { resultStatus = "stale"; break; }
                    if (!isStagedClipboardIntact()) { shouldRestore = false; resultStatus = "clipboard-changed"; break; }
                    if (!SendKeyEvent(Native.VK_LCONTROL, false)) { resultStatus = "input-blocked"; break; }
                    ctrlDown = true;
                    SleepWithMessagePump(8);
                    if (!IsExpectedPoe2Foreground(identity)) { resultStatus = "focus-lost-after-copy"; break; }
                    if (!SendKeyEvent(Native.VK_A, false)) { resultStatus = "input-blocked"; break; }
                    SendKeyEvent(Native.VK_A, true);
                    SleepWithMessagePump(6);
                    if (!IsExpectedPoe2Foreground(identity)) { resultStatus = "focus-lost-after-copy"; break; }
                    if (isChatExpired()) { resultStatus = "stale"; break; }
                    // Verify staged clipboard sequence AND owner immediately before Ctrl+V so unrelated text is NEVER pasted!
                    if (!isStagedClipboardIntact()) { shouldRestore = false; resultStatus = "clipboard-changed"; break; }
                    if (!SendKeyEvent(Native.VK_V, false)) { resultStatus = "input-blocked"; break; }
                    SendKeyEvent(Native.VK_V, true);
                    SleepWithMessagePump(8);
                    SendKeyEvent(Native.VK_LCONTROL, true);
                    ctrlDown = false;

                    SleepWithMessagePump(18);
                    if (!IsExpectedPoe2Foreground(identity)) { resultStatus = "focus-lost-after-copy"; break; }
                    if (isChatExpired()) { resultStatus = "stale"; break; }
                    if (!isStagedClipboardIntact()) { shouldRestore = false; resultStatus = "clipboard-changed"; break; }
                    if (!SendKeyEvent(Native.VK_RETURN, false)) { resultStatus = "input-blocked"; break; }
                    SleepWithMessagePump(8);
                    SendKeyEvent(Native.VK_RETURN, true);
                    dispatched = true;
                    resultStatus = "sent";
                } while (false);
            }
            finally
            {
                if (ctrlDown) SendKeyEvent(Native.VK_LCONTROL, true);
                // Wait 450ms after final Enter (pumping messages!) so PoE 2 finishes reading Ctrl+V even during a frame hitch before restoring!
                if (shouldRestore)
                {
                    if (dispatched) SleepWithMessagePump(450);
                    var restoreOutcome = RestoreClipboardFormatsIfUnchanged(prevSnapshot, seqAfterWrite);
                    if (restoreOutcome == ClipboardRestoreOutcome.RetryableFailure)
                    {
                        resultStatus = dispatched ? "sent-clipboard-restore-failed" : "clipboard-restore-failed";
                    }
                }
            }
            return resultStatus;
        }

        private static bool WaitForClipboardSequenceChange(uint seqBefore, int maxMs)
        {
            var sw = Stopwatch.StartNew();
            PumpClipboardMessages();
            while (sw.ElapsedMilliseconds < maxMs)
            {
                PumpClipboardMessages();
                if (Native.GetClipboardSequenceNumber() != seqBefore)
                {
                    while (sw.ElapsedMilliseconds < maxMs && Native.GetOpenClipboardWindow() != IntPtr.Zero)
                    {
                        SleepWithMessagePump(8);
                    }
                    PumpClipboardMessages();
                    return true;
                }
                SleepWithMessagePump(12);
            }
            PumpClipboardMessages();
            return Native.GetClipboardSequenceNumber() != seqBefore;
        }

        private static string CopyHoveredPoe2Item(string rawArg)
        {
            if (!TryFlushPendingClipboardRecovery())
            {
                return "CLIPBOARD_RECOVERY_PENDING";
            }
            var enqueuedTs = _currentCommandEnqueuedTimestamp;
            const int MaxCopyBudgetMs = 1200;
            Func<bool> isCopyExpired = () => enqueuedTs > 0 && ElapsedMsSince(enqueuedTs) >= MaxCopyBudgetMs;
            if (isCopyExpired()) return "STALE";

            var argParts = (rawArg ?? "").Split(new[] { ';' }, 3);
            string identity = argParts[0];
            string triggerKey = argParts.Length > 1 ? (argParts[1] ?? "").Trim().ToUpperInvariant() : "";
            bool includeAlt = argParts.Length > 2 && string.Equals((argParts[2] ?? "").Trim(), "craft", StringComparison.OrdinalIgnoreCase);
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
                if (isCopyExpired()) return "STALE";
                SleepWithMessagePump(12);
                waited += 12;
            }
            if (isCopyExpired()) return "STALE";
            if (triggerKeysHeld())
            {
                return "KEYS_HELD";
            }

            // Wait cleanly for physical Ctrl to release (up to 240ms; 0ms on non-Ctrl hotkeys like F2!)
            // so Ctrl-based shortcuts never race physical Ctrl-up against synthetic C.
            int ctrlWait = 0;
            while (ctrlWait < 240 && (IsKeyPhysicallyDown(Native.VK_LCONTROL) || IsKeyPhysicallyDown(Native.VK_RCONTROL)))
            {
                if (isCopyExpired()) return "STALE";
                SleepWithMessagePump(12);
                ctrlWait += 12;
            }
            if (isCopyExpired()) return "STALE";

            // 2. Strictly verify Path of Exile 2 process + HWND is foreground before dispatching SendInput
            if (!IsExpectedPoe2Foreground(identity))
            {
                return "NOT_FOCUSED";
            }

            // 3. Snapshot Win32 clipboard sequence counter — increments on EVERY PoE2 copy even if text is identical!
            // Strictly ONE Ctrl+C (or Ctrl+Alt+C for craft advanced copy) per user press (no hidden 2nd retry!).
            uint seqBefore = Native.GetClipboardSequenceNumber();
            if (!DispatchCopyChord(includeAlt, identity)) return "DISPATCH_FAILED";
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
                // Windows gives a program that does not know about display scaling a smaller window size, which cuts off
                // the right and bottom of the picture.
                try { if (!Native.SetProcessDpiAwarenessContext(Native.DPI_PER_MONITOR_AWARE_V2)) Native.SetProcessDPIAware(); }
                catch (EntryPointNotFoundException) { Native.SetProcessDPIAware(); }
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
                (keyName, id) => { if (!_inputClosed) writeStdout("EVENT|POE2_KEY|" + keyName + "|" + id); }
            );

            new ForegroundChangeWatcher((hwnd) => { if (!_inputClosed) writeStdout("EVENT|FOREGROUND|" + WindowOwner(hwnd)); }).Start();

            var stdinQueue = new ConcurrentQueue<QueuedCommand>();
            var stdinSignal = new AutoResetEvent(false);
            var readerThread = new Thread(() =>
            {
                try
                {
                    // Commands already waiting when we start reading were sent while this process was still
                    // starting, so they count as being as old as the process.
                    long processStart = GetProcessStartTimestamp();
                    long readerStart = Stopwatch.GetTimestamp();
                    string ln;
                    while ((ln = Console.In.ReadLine()) != null)
                    {
                        // Invalidate focus work on the reader thread, even while the
                        // command loop is busy with an earlier clipboard operation.
                        var fields = ln.Split(new[] { '|' }, 3);
                        long generation;
                        if (fields.Length == 3 && fields[1] == "INTERACTIVE_SESSION" && long.TryParse(fields[2], out generation)
                            && generation > Interlocked.Read(ref _focusSession))
                            Interlocked.Exchange(ref _focusSession, generation);
                        stdinQueue.Enqueue(new QueuedCommand
                        {
                            Line = ln,
                            EnqueuedTimestamp = ElapsedMsSince(readerStart) < 30 ? processStart : Stopwatch.GetTimestamp()
                        });
                        stdinSignal.Set();
                    }
                }
                catch { }
                finally
                {
                    _inputClosed = true;
                    keyWatcher.SetKey("OFF");
                    stdinSignal.Set();
                }
            });
            readerThread.IsBackground = true;
            readerThread.Start();

            while (true)
            {
                QueuedCommand queuedCmd;
                if (!stdinQueue.TryDequeue(out queuedCmd))
                {
                    if (_inputClosed && stdinQueue.IsEmpty)
                    {
                        if (_pendingRecoverySnapshot != null)
                        {
                            // The app waits up to 9 seconds for this process to exit (CLIPBOARD_RECOVERY_WAIT_MS in win-input.js).
                            var eofSw = Stopwatch.StartNew();
                            while (_pendingRecoverySnapshot != null && eofSw.ElapsedMilliseconds < 4000)
                            {
                                if (TryFlushPendingClipboardRecovery()) break;
                                SleepWithMessagePump(25);
                            }
                            if (_pendingRecoverySnapshot != null)
                            {
                                writeStdout("EVENT|CLIPBOARD_RECOVERY_FAILED|eof");
                                Environment.ExitCode = 3;
                            }
                        }
                        ReleaseClipboardOwnerHwnd();
                        break;
                    }
                    PumpClipboardMessages();
                    if (_pendingRecoverySnapshot != null)
                    {
                        TryFlushPendingClipboardRecovery();
                        stdinSignal.WaitOne(50);
                    }
                    else if (_clipboardOwnerHwnd != IntPtr.Zero)
                    {
                        stdinSignal.WaitOne(50);
                    }
                    else
                    {
                        stdinSignal.WaitOne(250);
                    }
                    continue;
                }
                var line = queuedCmd.Line ?? "";
                _currentCommandEnqueuedTimestamp = queuedCmd.EnqueuedTimestamp;
                var parts = line.Split(new[] { '|' }, 3);
                var reqId = parts.Length > 0 ? parts[0] : "0";
                var cmd = parts.Length > 1 ? parts[1] : "";
                var arg = parts.Length > 2 ? parts[2] : "";

                if (_inputClosed && ActionCommands.Contains(cmd))
                {
                    writeStdout("ERR|" + reqId + "|shutting-down");
                    continue;
                }

                try
                {
                    string val;
                    switch (cmd)
                    {
                        case "MENU_VERSION":
                            int inventoryKey;
                            if (Int32.TryParse(arg, out inventoryKey)) keyWatcher.WatchInventory(inventoryKey);
                            val = keyWatcher.EnsureRunning() ? keyWatcher.MenuVersion : "";
                            break;
                        case "SHORTCUT_HELD":
                        {
                            Keys key;
                            val = Enum.TryParse<Keys>(arg, true, out key) && (Native.GetAsyncKeyState((int)key) & 0x8000) != 0 ? "1" : "0";
                            break;
                        }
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
                            val = GetReportedTitle(Native.GetForegroundWindow());
                            break;

                        case "POE_FOREGROUND_ID":
                            val = GetVerifiedPoe2ForegroundIdentity();
                            if (val.Length == 0)
                            {
                                bool outOfReach;
                                GetVerifiedPoe2ForegroundWindow(out outOfReach);
                                if (outOfReach) val = "runs-as-admin";
                            }
                            break;

                        case "POE_WINDOW":
                            val = DescribePoe2Window();
                            break;

                        case "POE_UNDER_POINT":
                            val = DescribeWindowUnderPoint(arg);
                            break;

                        case "LOWER_OVERLAY_BEHIND_FG":
                            val = IsCurrentCommandStale(WindowOrderBudgetMs) ? "{\"ok\":false,\"error\":\"stale\"}" : LowerOverlayBehindForeground(arg);
                            break;

                        case "POE_MONITOR":
                        {
                            var p = FindPoe2Process();
                            val = p == null ? "not-found" : GetMonitorArea(p.MainWindowHandle);
                            break;
                        }

                        case "POE_RUNNING":
                            val = FindPoe2Process() != null ? "1" : "0";
                            break;

                        case "POE_PATH":
                            val = FindPoe2ExecutablePath();
                            break;

                        case "INTERACTIVE_SESSION":
                            val = "updated-popup";
                            break;

                        case "FOREGROUND_OWNER":
                            val = ForegroundOwner();
                            break;

                        case "FOCUS_POE":
                        {
                            var ticket = arg.Split('|');
                            long session;
                            uint owner;
                            val = "stale";
                            long popup = 0;
                            long targetHwndVal = 0;
                            if ((ticket.Length != 3 && ticket.Length != 4 && ticket.Length != 5)
                                || (ticket.Length >= 4 && (!long.TryParse(ticket[3], out popup) || (ticket.Length == 4 && popup <= 0) || popup < 0))
                                || (ticket.Length == 5 && (!long.TryParse(ticket[4], out targetHwndVal) || targetHwndVal <= 0))
                                || !long.TryParse(ticket[1], out session) || !uint.TryParse(ticket[2], out owner)
                                || IsCurrentCommandStale(FocusBudgetMs)) break;
                            IntPtr target = IntPtr.Zero;
                            uint targetPid = 0;
                            Process foundPoe = null;
                            try
                            {
                                if (targetHwndVal > 0)
                                {
                                    var explicitTarget = new IntPtr(targetHwndVal);
                                    if (!Native.IsWindow(explicitTarget) || !IsVerifiedPoe2Window(explicitTarget))
                                    {
                                        val = "not-found";
                                        break;
                                    }
                                    target = explicitTarget;
                                    targetPid = GetWindowProcessId(explicitTarget);
                                }
                                else
                                {
                                    foundPoe = FindPoe2Process();
                                    if (foundPoe == null) { val = "not-found"; break; }
                                    target = foundPoe.MainWindowHandle;
                                    targetPid = (uint)foundPoe.Id;
                                }
                                if (target == IntPtr.Zero || Native.IsIconic(target) || !CanReturnFocus(session, owner, popup)) break;
                                Native.AllowSetForegroundWindow(targetPid);
                                if (CanReturnFocus(session, owner, popup)) Native.SetForegroundWindow(target);
                                if (Native.GetForegroundWindow() != target && CanReturnFocus(session, owner, popup))
                                {
                                    uint pid;
                                    var fg = Native.GetForegroundWindow();
                                    uint fgTid = Native.GetWindowThreadProcessId(fg, out pid);
                                    uint targetTid = Native.GetWindowThreadProcessId(target, out pid);
                                    // Windows ignores the request unless this very thread shares its input state with the thread in front.
                                    uint myTid = Native.GetCurrentThreadId();
                                    bool attachedFg = false, attachedTarget = false;
                                    try
                                    {
                                        attachedFg = myTid != 0 && fgTid != 0 && myTid != fgTid && Native.AttachThreadInput(myTid, fgTid, true);
                                        attachedTarget = myTid != 0 && targetTid != 0 && myTid != targetTid && targetTid != fgTid &&
                                            Native.AttachThreadInput(myTid, targetTid, true);
                                        if (Native.GetForegroundWindow() == fg && !Native.IsIconic(target) && CanReturnFocus(session, owner, popup))
                                        {
                                            Native.AllowSetForegroundWindow(targetPid);
                                            Native.SetForegroundWindow(target);
                                            Native.BringWindowToTop(target);
                                        }
                                    }
                                    finally
                                    {
                                        if (attachedTarget) Native.AttachThreadInput(myTid, targetTid, false);
                                        if (attachedFg) Native.AttachThreadInput(myTid, fgTid, false);
                                    }
                                }
                                val = Native.GetForegroundWindow() == target ? "focused" : "denied";
                            }
                            finally
                            {
                                if (foundPoe != null) foundPoe.Dispose();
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
                            var p = IsCurrentCommandStale(FocusBudgetMs) ? null : FindPobProcess();
                            if (IsCurrentCommandStale(FocusBudgetMs))
                            {
                                val = "stale";
                            }
                            else if (p != null)
                            {
                                if (Native.IsIconic(p.MainWindowHandle)) Native.ShowWindowAsync(p.MainWindowHandle, Native.SW_RESTORE);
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

                        case "LIST_BROWSER_WINDOWS_DETAILED":
                            val = ListBrowserWindowsDetailed();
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

                        case "CAPTURE_PAUSE_OCR":
                            val = CaptureAndOcrPauseScreen(arg);
                            break;

                        case "FOCUS_HANDOFF_STATE":
                            val = GetFocusHandoffState(arg);
                            break;

                        case "CLIP_SEQ":
                            val = Native.GetClipboardSequenceNumber().ToString();
                            break;

                        case "CLIP_STATE":
                            val = DescribeClipboard();
                            break;

                        case "IS_SNIP_ACTIVE":
                            val = IsSnipToolProcessActive() ? "1" : "0";
                            break;

                        case "COPY_ITEM":
                            val = CopyHoveredPoe2Item(arg);
                            break;

                        case "COPY":
                            Thread.Sleep(40);
                            if (IsCurrentCommandStale(CopyBudgetMs))
                            {
                                val = "stale";
                                break;
                            }
                            val = DispatchCopyChord(false, arg) ? "copied" : "not-focused";
                            Thread.Sleep(60);
                            break;

                        case "PAUSE":
                        {
                            const int MaxPauseBudgetMs = 900;
                            var enqueuedTs = _currentCommandEnqueuedTimestamp;
                            if (enqueuedTs > 0 && ElapsedMsSince(enqueuedTs) >= MaxPauseBudgetMs)
                            {
                                val = "stale";
                                break;
                            }
                            var separator = arg.IndexOf('|');
                            var identity = separator > 0 ? arg.Substring(0, separator) : "";
                            var pauseParts = arg.Split('|');
                            var pauseKey = pauseParts.Length >= 2 ? pauseParts[1] : "";
                            var waited = 0;
                            while (waited < 280 && Control.ModifierKeys != Keys.None)
                            {
                                if (enqueuedTs > 0 && ElapsedMsSince(enqueuedTs) >= MaxPauseBudgetMs) break;
                                SleepWithMessagePump(12);
                                waited += 12;
                            }
                            if (enqueuedTs > 0 && ElapsedMsSince(enqueuedTs) >= MaxPauseBudgetMs)
                            {
                                val = "stale";
                            }
                            else if (!IsExpectedPoe2Foreground(identity))
                            {
                                val = "not-focused";
                            }
                            else if (Control.ModifierKeys != Keys.None)
                            {
                                val = "modifiers-held";
                            }
                            else
                            {
                                var vkPause = string.Equals(pauseKey, "p", StringComparison.OrdinalIgnoreCase) ? Native.VK_P : Native.VK_ESCAPE;
                                if (pauseParts.Length != 3 || pauseParts[2] != keyWatcher.MenuVersion)
                                {
                                    val = "screen-changed";
                                    break;
                                }
                                if (SendKeyEvent(vkPause, false))
                                {
                                    SleepWithMessagePump(14);
                                    SendKeyEvent(vkPause, true);
                                    SleepWithMessagePump(25);
                                    val = "dispatched";
                                }
                                else
                                {
                                    val = "input-blocked";
                                }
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
