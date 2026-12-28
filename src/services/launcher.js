import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAndValidateAllowedPath } from './security.js';
import { assertOptionalString, createValidationError, LIMITS } from './validator.js';

let inFlightPickerPromise = null;
let activePickerPid = null;

// Windows 现代资源管理器风格文件夹选择对话框（Vista+ IFileOpenDialog FOS_PICKFOLDERS，异常时自动降级 WinForms FolderBrowserDialog）。
// 通过 Win32 SetTimer + SetWindowPos(HWND_TOPMOST) + AttachThreadInput 突破后台无窗口守护进程的前台锁，
// 确保弹窗必定置顶、居中于当前前台显示器并在任务栏可见；动态参数全部经环境变量传入，脚本本体为纯静态常量。
export const WIN_FOLDER_PICKER_PS_SCRIPT = `
$ProgressPreference='SilentlyContinue'
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$cs=@'
using System;
using System.Runtime.InteropServices;
using System.Text;
namespace AllNotaNative{
[ComImport,Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]internal class FileOpenDialogRCW{}
[ComImport,Guid("42f85136-db7e-439c-85f1-e4075d135fc8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IFileOpenDialog{
[PreserveSig]int Show([In]IntPtr p);void a();void b();void c();void d();void e();
void SetOptions([In]uint f);void GetOptions(out uint f);
void SetDefaultFolder([In,MarshalAs(UnmanagedType.Interface)]IShellItem i);
void SetFolder([In,MarshalAs(UnmanagedType.Interface)]IShellItem i);
void GetFolder(out IShellItem i);void GetCurrentSelection(out IShellItem i);
void SetFileName([In,MarshalAs(UnmanagedType.LPWStr)]string s);void GetFileName([MarshalAs(UnmanagedType.LPWStr)]out string s);
void SetTitle([In,MarshalAs(UnmanagedType.LPWStr)]string s);void f();void g();void GetResult(out IShellItem i);
}
[ComImport,Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IShellItem{void a();void b();void GetDisplayName([In]uint n,[MarshalAs(UnmanagedType.LPWStr)]out string s);void c();void d();}
public static class FolderPicker{
const uint FOS=0x868,SIGDN=0x80058000,SWP_NOSIZE=1,SWP_NOMOVE=2,SWP_SHOW=0x40;
const int HR_CANCEL=unchecked((int)0x800704C7);
static readonly IntPtr HWND_TOPMOST=new IntPtr(-1);
delegate bool EnumProc(IntPtr h,IntPtr l);
delegate void TimerProc(IntPtr h,uint m,UIntPtr id,uint t);
[StructLayout(LayoutKind.Sequential)]struct RECT{public int L,T,R,B;}
[StructLayout(LayoutKind.Sequential)]struct MI{public int cb;public RECT mon,work;public uint fl;}
[DllImport("shell32.dll",CharSet=CharSet.Unicode,PreserveSig=true)]static extern int SHCreateItemFromParsingName(string p,IntPtr b,[MarshalAs(UnmanagedType.LPStruct)]Guid g,out IShellItem v);
[DllImport("kernel32.dll")]static extern uint GetCurrentProcessId();
[DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
[DllImport("user32.dll")]static extern bool EnumWindows(EnumProc f,IntPtr l);
[DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
[DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")]static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder s,int n);
[DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr h,out RECT r);
[DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")]static extern IntPtr MonitorFromWindow(IntPtr h,uint f);
[DllImport("user32.dll")]static extern bool GetMonitorInfo(IntPtr m,ref MI i);
[DllImport("user32.dll")]static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int cx,int cy,uint f);
[DllImport("user32.dll")]static extern bool ShowWindow(IntPtr h,int c);
[DllImport("user32.dll")]static extern bool BringWindowToTop(IntPtr h);
[DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")]static extern IntPtr SetActiveWindow(IntPtr h);
[DllImport("user32.dll")]static extern bool AttachThreadInput(uint a,uint b,bool f);
[DllImport("user32.dll")]static extern UIntPtr SetTimer(IntPtr h,UIntPtr id,uint ms,TimerProc f);
[DllImport("user32.dll")]static extern bool KillTimer(IntPtr h,UIntPtr id);
static IntPtr FindDlg(uint targetPid){
IntPtr found=IntPtr.Zero;
EnumWindows((h,l)=>{
if(!IsWindowVisible(h))return true;
uint pid;GetWindowThreadProcessId(h,out pid);
if(pid!=targetPid)return true;
var sb=new StringBuilder(32);GetClassName(h,sb,32);
if(sb.ToString()=="#32770"){found=h;return false;}
return true;
},IntPtr.Zero);
return found;
}
static bool Promote(IntPtr hDlg,IntPtr refWnd,bool center){
if(hDlg==IntPtr.Zero)return false;
ShowWindow(hDlg,IsIconic(hDlg)?9:5);
uint fl=SWP_NOSIZE|SWP_SHOW;int tx=0,ty=0;bool moved=false;
if(center){
RECT r;
if(GetWindowRect(hDlg,out r)&&(r.R-r.L)>120&&(r.B-r.T)>120){
IntPtr mon=MonitorFromWindow(refWnd!=IntPtr.Zero?refWnd:hDlg,2);
var mi=new MI();mi.cb=Marshal.SizeOf(typeof(MI));
if(mon!=IntPtr.Zero&&GetMonitorInfo(mon,ref mi)){
tx=mi.work.L+Math.Max(0,((mi.work.R-mi.work.L)-(r.R-r.L))/2);
ty=mi.work.T+Math.Max(0,((mi.work.B-mi.work.T)-(r.B-r.T))/2);
moved=true;
}}}
if(!moved)fl|=SWP_NOMOVE;
SetWindowPos(hDlg,HWND_TOPMOST,tx,ty,0,0,fl);
IntPtr fg=GetForegroundWindow();uint p1,p2;
uint fgT=fg!=IntPtr.Zero?GetWindowThreadProcessId(fg,out p1):0;
uint curT=GetCurrentThreadId(),dlgT=GetWindowThreadProcessId(hDlg,out p2);
bool a1=false,a2=false;
try{
if(fgT!=0&&fgT!=curT)a1=AttachThreadInput(curT,fgT,true);
if(dlgT!=0&&dlgT!=curT)a2=AttachThreadInput(curT,dlgT,true);
BringWindowToTop(hDlg);SetForegroundWindow(hDlg);SetActiveWindow(hDlg);
}finally{
if(a2)AttachThreadInput(curT,dlgT,false);
if(a1)AttachThreadInput(curT,fgT,false);
}
return true;
}
public static bool FocusExistingDialog(uint pid){var h=FindDlg(pid);return h!=IntPtr.Zero&&Promote(h,IntPtr.Zero,false);}
public static bool VerifyComReady(){var d=(IFileOpenDialog)(new FileOpenDialogRCW());Marshal.ReleaseComObject(d);return true;}
public static T RunWithPromotion<T>(Func<T> fn){
IntPtr prevFg=GetForegroundWindow();uint selfPid=GetCurrentProcessId();
int n=0,ok=0;UIntPtr tid=UIntPtr.Zero;
TimerProc cb=(h,m,id,t)=>{
n++;var d=FindDlg(selfPid);
if(d!=IntPtr.Zero){Promote(d,prevFg,ok==0);ok++;if(ok>=2&&tid!=UIntPtr.Zero){KillTimer(IntPtr.Zero,tid);tid=UIntPtr.Zero;}}
else if(n>=75&&tid!=UIntPtr.Zero){KillTimer(IntPtr.Zero,tid);tid=UIntPtr.Zero;}
};
tid=SetTimer(IntPtr.Zero,UIntPtr.Zero,40,cb);
try{return fn();}finally{if(tid!=UIntPtr.Zero)KillTimer(IntPtr.Zero,tid);GC.KeepAlive(cb);}
}
public static string Show(string title,string initDir){
return RunWithPromotion(()=>{
var d=(IFileOpenDialog)(new FileOpenDialogRCW());
try{
uint o;d.GetOptions(out o);d.SetOptions(o|FOS);
if(!string.IsNullOrWhiteSpace(title))d.SetTitle(title);
if(!string.IsNullOrWhiteSpace(initDir)){
IShellItem it;if(SHCreateItemFromParsingName(initDir,IntPtr.Zero,typeof(IShellItem).GUID,out it)==0&&it!=null){d.SetFolder(it);Marshal.ReleaseComObject(it);}
}
int hr=d.Show(IntPtr.Zero);if(hr==HR_CANCEL)return "";if(hr!=0)Marshal.ThrowExceptionForHR(hr);
IShellItem res;d.GetResult(out res);string s;res.GetDisplayName(SIGDN,out s);Marshal.ReleaseComObject(res);
return s??"";
}finally{Marshal.ReleaseComObject(d);}
});
}}}
'@
Add-Type -TypeDefinition $cs
if($env:ALLNOTA_PICKER_VERIFY_ONLY -eq '1'){Write-Output(ConvertTo-Json -Compress @{ok=[AllNotaNative.FolderPicker]::VerifyComReady();verifyOnly=$true});exit 0}
if($env:ALLNOTA_PICKER_FOCUS_PID -match '^[0-9]+$'){Write-Output(ConvertTo-Json -Compress @{ok=$true;focused=[AllNotaNative.FolderPicker]::FocusExistingDialog([uint32]$env:ALLNOTA_PICKER_FOCUS_PID)});exit 0}
$title=if($env:ALLNOTA_PICKER_TITLE){$env:ALLNOTA_PICKER_TITLE}else{'选择本地文件夹'}
$initDir=if($env:ALLNOTA_PICKER_INIT_DIR){$env:ALLNOTA_PICKER_INIT_DIR}else{''}
$picked=''
try{$picked=[AllNotaNative.FolderPicker]::Show($title,$initDir)}catch{
$fb=New-Object System.Windows.Forms.FolderBrowserDialog
$fb.Description=$title;$fb.ShowNewFolderButton=$true
if($initDir -and (Test-Path -LiteralPath $initDir)){$fb.SelectedPath=$initDir}
try{
$r=[AllNotaNative.FolderPicker]::RunWithPromotion([System.Func[System.Windows.Forms.DialogResult]]{$fb.ShowDialog()})
if($r -eq [System.Windows.Forms.DialogResult]::OK){$picked=$fb.SelectedPath}
}finally{$fb.Dispose()}
}
if([string]::IsNullOrWhiteSpace($picked)){Write-Output(ConvertTo-Json -Compress @{cancelled=$true;path=$null})}
else{Write-Output(ConvertTo-Json -Compress @{cancelled=$false;path=$picked})}
`;

export function resolveNearestExistingDirectory(rawDir) {
  if (typeof rawDir !== 'string') return '';
  const cleaned = rawDir.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!cleaned || !path.isAbsolute(cleaned)) return '';
  let current = path.resolve(cleaned);
  for (let i = 0; i < 12; i += 1) {
    try {
      if (fs.existsSync(current) && fs.statSync(current).isDirectory()) {
        return current;
      }
    } catch {
      // ignore inaccessible intermediate paths
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return '';
}

function defaultFocusExistingPickerImpl(pid, logger) {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) {
    return;
  }
  const encoded = Buffer.from(WIN_FOLDER_PICKER_PS_SCRIPT, 'utf16le').toString('base64');
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      env: {
        ...process.env,
        ALLNOTA_PICKER_FOCUS_PID: String(pid),
      },
    },
    (err) => {
      if (err) {
        logger?.debug('directory_picker_focus_failed', { error: err });
      }
    },
  );
}

function defaultWindowsPickerImpl({ title, initialDir, verifyOnly = false, onSpawn = null }) {
  if (process.platform !== 'win32') {
    const err = new Error('当前系统环境不支持 Windows 原生目录选择对话框，请直接输入路径');
    err.code = 'UNSUPPORTED_PLATFORM';
    throw err;
  }
  const encoded = Buffer.from(WIN_FOLDER_PICKER_PS_SCRIPT, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5 * 60 * 1000,
        env: {
          ...process.env,
          ALLNOTA_PICKER_TITLE: title || '选择本地文件夹',
          ALLNOTA_PICKER_INIT_DIR: initialDir || '',
          ALLNOTA_PICKER_VERIFY_ONLY: verifyOnly ? '1' : '0',
        },
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || '').trim().slice(0, 240);
          const wrapped = new Error(`唤起系统文件夹选择窗口失败: ${detail}`);
          wrapped.code = 'PICKER_FAILED';
          reject(wrapped);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        const lastLine = lines[lines.length - 1] || '';
        try {
          const parsed = JSON.parse(lastLine);
          resolve(parsed);
        } catch {
          const wrapped = new Error('解析目录选择结果失败');
          wrapped.code = 'PICKER_PARSE_ERROR';
          reject(wrapped);
        }
      },
    );
    if (typeof onSpawn === 'function' && child?.pid) {
      onSpawn(child.pid);
    }
  });
}

/**
 * 弹出本地系统原生文件夹选择对话框（返回用户选中的真实绝对路径，取消时返回 cancelled: true）。
 */
export async function pickDirectoryDialog({
  title,
  initialDir,
  logger,
  pickerImpl = defaultWindowsPickerImpl,
  focusExistingImpl = defaultFocusExistingPickerImpl,
} = {}) {
  const cleanTitle = assertOptionalString(title, 'title', 120) || '选择本地文件夹';
  const cleanInitRaw = assertOptionalString(initialDir, 'initialDir', LIMITS.CONFIG_PATH_MAX_LEN) || '';
  const resolvedInitDir = resolveNearestExistingDirectory(cleanInitRaw);

  if (inFlightPickerPromise) {
    if (activePickerPid && typeof focusExistingImpl === 'function') {
      focusExistingImpl(activePickerPid, logger);
    }
    const err = new Error('当前已有一个文件夹选择窗口处于打开状态（已尝试为您置顶到前台），请先在弹窗中完成选择或取消');
    err.code = 'PICKER_BUSY';
    err.status = 409;
    throw err;
  }

  inFlightPickerPromise = (async () => {
    const res = await pickerImpl({
      title: cleanTitle,
      initialDir: resolvedInitDir,
      onSpawn: (pid) => {
        activePickerPid = pid;
      },
    });
    const cancelled = Boolean(res?.cancelled) || !res?.path;
    const pickedPath = !cancelled && typeof res.path === 'string' ? path.resolve(res.path.trim()) : null;
    logger?.info('directory_picker_completed', { cancelled, hasInitialDir: Boolean(resolvedInitDir) });
    return {
      ok: true,
      cancelled,
      path: pickedPath,
    };
  })();

  try {
    return await inFlightPickerPromise;
  } finally {
    inFlightPickerPromise = null;
    activePickerPid = null;
  }
}

function defaultExecExplorer(args) {
  return new Promise((resolve, reject) => {
    execFile('explorer.exe', args, { windowsHide: false }, (err) => {
      // Windows explorer.exe 即使正常打开文件夹也经常返回退出码 1；
      // 仅当出现 ENOENT / EINVAL / EACCES 等字符串系统错误码时才视为启动失败。
      if (err && typeof err.code === 'string') {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

/**
 * 极简安全唤起（Explorer-only）：
 * - 目录：直接打开该文件夹
 * - 文件（或显式传 select=true）：强制使用 /select, 高亮定位该文件，绝不直接运行 .exe/.bat/.lnk！
 */
export async function openInExplorer(targetPath, {
  select = false,
  workspaceRoot,
  academicRoot,
  dataDir,
  extraRoots = [],
  logger,
  execImpl = defaultExecExplorer,
} = {}) {
  const resolved = resolveAndValidateAllowedPath(targetPath, {
    workspaceRoot,
    academicRoot,
    dataDir,
    extraRoots,
    logger,
  });

  if (!fs.existsSync(resolved)) {
    const err = new Error(`目标路径不存在: ${resolved}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const stat = fs.statSync(resolved);
  const shouldSelect = stat.isFile() || select === true;
  const args = shouldSelect ? [`/select,${resolved}`] : [resolved];

  try {
    await execImpl(args);
    logger?.info('explorer_opened', {
      mode: shouldSelect ? 'select' : 'folder',
      isFile: stat.isFile(),
    });
    return {
      opened: true,
      mode: shouldSelect ? 'select' : 'folder',
      path: resolved,
    };
  } catch (err) {
    logger?.error('explorer_open_failed', { error: err });
    throw err;
  }
}
